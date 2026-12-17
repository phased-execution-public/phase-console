/**
 * An account limit met after the phase was done closes the phase; met before,
 * it waits or switches per `onLimit` and charges no failure (steady-console
 * phase 10, #490).
 *
 * deal-stage-v2 run 20f31af84e4f, phase 7 attempt 4: the session wrote its
 * handoff `complete`, committed, released its lock, and its next call came back
 * with the CLI's 5-hour sentence, `terminal_reason: api_error`. The console
 * filed `phase-failed` ("an error the console does not recognise") and
 * re-boarded the done phase as attempt 5. This plan's own phase 1 met the same
 * relaunch through the other shape, a `limits` event `rejected`. Phase 8 of
 * this plan met it through a third: a turn cap right after `complete`, and the
 * runner resumed the session.
 *
 * LAC-1  a complete handoff, then the 5-hour sentence → `phase.disposition
 *        {next: 'closeout'}`, §Verification runs (`phase.verify`), the phase is
 *        done, no second session, the wall still filed against the account
 * LAC-2  the same sentence on unfinished work, `onLimit: wait` → it waits out
 *        the window and resumes; `consecutiveFailures` unchanged
 * LAC-3  `onLimit: pause` → the run pauses on the reset; nothing charged
 * LAC-4  a `limits` event `rejected` as the session ended, after a complete
 *        handoff → its closeout, the same
 * LAC-5  a turn cap after a complete handoff → its closeout, never a resume
 *
 * ⚠️ The sentence is assembled: this file's text reaches the classifier when a
 * session reads it.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Runner } from '../server/runner/runner.ts';
import type { SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';
import type { LeaveReason } from '../server/accounts/index.ts';
import { FREE_LOCK_SH, VALIDATE_OK_SH, stubRepo, type StubRepo } from './fixtures/repo.ts';
import { dateClock } from './fixtures/clock.ts';

const HIT = `You've hit your 5-h${'our'} limit · resets 12:40pm (Europe/Istanbul)`;
/** 08:38 in Istanbul: the reset is four hours out. */
const ENDED_AT = '2026-10-31T05:38:13Z';

/** One phase, ready until the stub's `done` file names it — what a complete handoff does to the board. */
function plan(): StubRepo {
  return stubRepo({
    prefix: 'pc-limit-done-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${state}"
mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done" 2>/dev/null; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: "
    ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-mode) echo off ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg of demo" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
}

function ok(partial: Partial<SpawnOutcome> = {}): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId: 'sess-limit', costUsd: 4, turns: 40, resultText: 'done',
    durationMs: 10, argv: ['-p', '<prompt>'], injected: 0, ...partial,
  };
}

/** The session ended on the account's limit: the CLI's result, `is_error`, `api_error`. */
function limited(partial: Partial<SpawnOutcome['signal']> = {}): SpawnOutcome {
  return ok({
    signal: {
      subtype: 'success', isError: true, terminalReason: 'api_error', code: 1, text: HIT, turns: 40, costUsd: 4, ...partial,
    },
    resultText: HIT,
  });
}

type Events = { event: string; data: Record<string, unknown> }[];

const journalled = (events: Events, name: string) => events
  .filter((e) => e.event === 'run:journal' && e.data.event === name)
  .map((e) => (e.data.data ?? {}) as Record<string, unknown>);

function runnerFor(
  r: StubRepo, spawn: (request: SpawnRequest, n: number) => Promise<SpawnOutcome>,
  opts: { slept?: number[] } = {},
) {
  const events: Events = [];
  const requests: SpawnRequest[] = [];
  const left: LeaveReason[] = [];
  const clock = dateClock(ENDED_AT);
  const instance = new Runner({
    scriptsDir: r.scripts,
    spawn: async (request: SpawnRequest) => { requests.push(request); return spawn(request, requests.length); },
    verificationText: () => '`true`',
    onEvent: (event: string, data: Record<string, unknown>) => events.push({ event, data }),
    now: clock.now,
    // The wall is the account's: filed through the one door, whatever the phase does next.
    leaveAccount: (_id: string | undefined, leaving: LeaveReason) => { left.push(leaving); return null; },
    // No other account to move to: `wait` waits on the window.
    autoAccountSwitch: () => false,
  } as never);
  // The Runner's waits are real time; the harness's own resolves at once and
  // says how long it was asked to sleep (`runner.test.ts`' `sleep` option).
  if (opts.slept) {
    const slept = opts.slept;
    Object.assign(instance, { sleep: async (ms: number) => { slept.push(ms); } });
  }
  return { instance, events, requests, left };
}

test('LAC-1 (#490): a session that wrote a complete handoff and then met the 5-hour limit goes to its closeout — verified, done, never re-boarded', async () => {
  const r = plan();
  try {
    const { instance, events, requests, left } = runnerFor(r, async () => { r.markDone(1); return limited(); });
    await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await instance.wait();
    const disposition = journalled(events, 'phase.disposition');
    assert.equal(disposition.length, 1);
    assert.equal(disposition[0].kind, 'wait-until', 'classified as the account limit it is');
    assert.equal(disposition[0].next, 'closeout', 'and the board read first: the phase is done');
    assert.equal(journalled(events, 'phase.verify').length, 1, 'its §Verification ran, as a clean ending\'s does');
    assert.equal(requests.length, 1, 'no second session for finished work');
    const run = instance.current()!;
    assert.equal(run.phases['1'].status, 'done');
    assert.equal(run.consecutiveFailures ?? 0, 0, 'nothing charged');
    assert.deepEqual(left.map((l) => [l.kind, l.bucket]), [['usage', 'five_hour']],
      'the wall is still the account\'s, filed so the next boarding knows');
  } finally { r.cleanup(); }
});

test('LAC-2 (#490): the 5-hour limit on unfinished work waits out the window under onLimit wait and resumes — no failure charged', async () => {
  const r = plan();
  try {
    const slept: number[] = [];
    const { instance, events, requests } = runnerFor(r, async (_request, n) => {
      if (n === 1) return limited();
      r.markDone(1);
      return ok();
    }, { slept });
    await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1], onLimit: 'wait' } as never);
    await instance.wait();
    const disposition = journalled(events, 'phase.disposition');
    assert.equal(disposition[0].kind, 'wait-until');
    assert.equal(disposition[0].next, undefined, 'the board does not read done');
    assert.ok(slept.some((ms) => Math.abs(ms - (Date.parse('2026-10-31T09:40:00Z') + 90_000 - Date.parse(ENDED_AT))) < 1_000),
      `it slept until 12:40 in Istanbul and the margin: ${slept.join(', ')}`);
    assert.equal(requests.length, 2, 'then carried on');
    const run = instance.current()!;
    assert.equal(run.phases['1'].status, 'done');
    assert.equal(run.consecutiveFailures ?? 0, 0, 'an account\'s limit is no failure of the phase');
    assert.equal(journalled(events, 'phase.failed').length, 0);
  } finally { r.cleanup(); }
});

test('LAC-3 (#490): under onLimit pause the run pauses on the reset, the phase keeps its session, nothing is charged', async () => {
  const r = plan();
  try {
    const { instance, events, requests } = runnerFor(r, async () => limited());
    await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1], onLimit: 'pause' } as never);
    await instance.wait();
    const run = instance.current()!;
    assert.equal(requests.length, 1);
    assert.equal(run.status, 'paused');
    assert.equal(run.waitReason, 'usage-limit');
    assert.equal(run.waitUntil, new Date(Date.parse('2026-10-31T09:40:00Z') + 90_000).toISOString());
    assert.equal(run.phases['1'].status, 'pending');
    assert.equal(run.phases['1'].resumeSessionId, 'sess-limit');
    assert.equal(run.consecutiveFailures ?? 0, 0);
    assert.equal(journalled(events, 'run.limit-paused').length, 1);
  } finally { r.cleanup(); }
});

test('LAC-4 (#490): a limits event rejected as the session ended, after a complete handoff, goes to the closeout too', async () => {
  const r = plan();
  try {
    const resetsAt = Math.floor(Date.parse('2026-10-31T07:00:00Z') / 1000);
    const { instance, events, requests } = runnerFor(r, async () => {
      r.markDone(1);
      return limited({ text: 'unexpected end of stream', limits: { status: 'rejected', window: 'seven_day', resetsAt } });
    });
    await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await instance.wait();
    assert.equal(journalled(events, 'phase.disposition')[0].next, 'closeout');
    assert.equal(journalled(events, 'phase.verify').length, 1);
    assert.equal(requests.length, 1);
    assert.equal(instance.current()!.phases['1'].status, 'done');
  } finally { r.cleanup(); }
});

test('LAC-5 (#490, phase 8\'s note): a turn cap met after a complete handoff goes to the closeout — never a resume of finished work', async () => {
  const r = plan();
  try {
    const { instance, events, requests } = runnerFor(r, async () => {
      r.markDone(1);
      return ok({
        signal: { subtype: 'error_max_turns', terminalReason: 'max_turns', isError: true, code: 1, text: '' },
        resultText: 'Reached the maximum number of turns',
      });
    });
    await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await instance.wait();
    const disposition = journalled(events, 'phase.disposition');
    assert.equal(disposition[0].kind, 'resume');
    assert.equal(disposition[0].next, 'closeout');
    assert.equal(requests.length, 1, 'no resume of a phase that is done');
    assert.equal(journalled(events, 'phase.resume').length, 0);
    assert.equal(instance.current()!.phases['1'].status, 'done');
  } finally { r.cleanup(); }
});
