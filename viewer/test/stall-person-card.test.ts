/**
 * A lane held on a person's card is not stalled (steady-console phase 15,
 * N-37).
 *
 * A session that raised a card — a tool approval, a relayed question in its
 * window, a verification card — is held on the card's answer, so it produces
 * nothing. The watchdog read that as a silence: a `silent` stall, a nudge into
 * a session that could not act on it, a `session-silent` needs-you row beside
 * the card that already asked the person. Now the open card is
 * `LaneSignals.awaitingPerson`, the stall detector stands down, the lane's
 * silence reads `awaiting-person` with the card's expiry, and the silence clock
 * restarts when the last card comes down.
 *
 * PC-0  the control: the same silence with no card raises `silent`
 * PC-1  with a card up past the silent threshold: no `phase.stall`, no nudge,
 *       no recycle, the silence reads `awaiting-person` up to the card's
 *       expiry; the card down, the silence clock starts at its fall
 * PC-2  an open `silent` episode clears when a card goes up, with
 *       `phase.liveness {reason: 'awaiting-person'}`
 * PC-3  the inbox raises no `session-silent` row for a lane whose silence is
 *       `awaiting-person`, and does for the same lane without it
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Runner } from '../server/runner/runner.ts';
import { buildInbox, type InboxFacts } from '../server/inbox.ts';
import type { SpawnFn, SpawnOutcome, SpawnRequest, StreamEvent } from '../server/runner/spawn.ts';
import { stubRepo, FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-10T10:00:00.000Z');

function stubbedPlan() {
  const made = stubRepo({
    prefix: 'pc-person-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done" 2>/dev/null; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg of $slug" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
  return { ...made, markDone: () => made.markDone(1) };
}

/** One session held open; what was sent into it is kept. */
function heldRun(r: ReturnType<typeof stubbedPlan>) {
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const inSession = new Promise<void>((resolve) => { entered = resolve; });
  const sent: string[] = [];
  let spawns = 0;
  const spawn: SpawnFn = async (request: SpawnRequest) => {
    spawns += 1;
    request.onHandle?.({ pid: undefined, open: () => true, send: (text: string) => { sent.push(text); return true; }, setFrozen: () => {} });
    request.onEvent?.({ kind: 'init', sessionId: 'sess-card', model: 'stub-1', tools: 0 } as StreamEvent);
    entered();
    await held;
    r.markDone();
    return {
      signal: { subtype: 'success', code: 0, text: '' }, sessionId: 'sess-card', costUsd: 0.02, turns: 3, resultText: 'done',
      durationMs: 10, argv: ['-p', '<prompt>'],
    } as SpawnOutcome;
  };
  const at = { now: T0 };
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const instance = new Runner({
    scriptsDir: r.scripts, spawn, now: () => new Date(at.now),
    verificationText: () => '`true`',
    onEvent: (event, data) => events.push({ event, data }),
  });
  const journalled = (name: string) => events.filter((e) => e.event === 'run:journal' && e.data.event === name)
    .map((e) => (e.data.data ?? {}) as Record<string, unknown>);
  return {
    instance, inSession, sent, journalled,
    spawns: () => spawns,
    wind: (ms: number) => { at.now += ms; },
    now: () => at.now,
    release: () => release(),
  };
}

const card = (id: string, until: number) => ({ id, until: new Date(until).toISOString(), on: 'tool approval: Bash', tool: true });

test('PC-0: the control — the same silence with no card up raises a `silent` stall', async () => {
  const r = stubbedPlan();
  const h = heldRun(r);
  try {
    await h.instance.start({ slug: 'demo', root: r.root, onlyPhases: [1] } as never);
    await h.inSession;
    h.wind(25 * MINUTE);
    await h.instance.tickLiveness();
    assert.equal(h.instance.current()!.phases['1']!.stall?.signal, 'silent');
    assert.equal(h.journalled('phase.stall').length, 1);
    h.release();
    await h.instance.wait();
  } finally { r.cleanup(); }
});

test('PC-1 (N-37): a card up past the silent threshold — no stall, no nudge, no recycle, the silence reads `awaiting-person` to the card\'s expiry; the card down, the clock starts at its fall', async () => {
  const r = stubbedPlan();
  const h = heldRun(r);
  try {
    await h.instance.start({ slug: 'demo', root: r.root, onlyPhases: [1] } as never);
    await h.inSession;
    h.wind(2 * MINUTE);
    const raisedAt = h.now();
    h.instance.enterPersonWait(1, card('card-1', raisedAt + 30 * MINUTE));
    for (const step of [12, 12]) {
      h.wind(step * MINUTE);
      await h.instance.tickLiveness();
    }
    let record = h.instance.current()!.phases['1']!;
    assert.equal(record.stall, undefined, 'no stall while the card stands');
    assert.equal(h.journalled('phase.stall').length, 0);
    assert.equal(h.journalled('phase.auto-nudged').length, 0);
    assert.deepEqual(h.sent, [], 'nothing was sent into a session held on a card');
    assert.equal(record.status, 'running', 'no recycle');
    assert.equal(h.spawns(), 1);
    assert.equal(record.liveness?.silence?.kind, 'awaiting-person');
    assert.equal(record.liveness?.silence?.sinceMs, raisedAt);
    assert.equal((record.liveness?.silence?.sinceMs ?? 0) + (record.liveness?.silence?.thresholdMs ?? 0), raisedAt + 30 * MINUTE,
      'its threshold is the card\'s expiry');

    // The card comes down: the silence clock starts at its fall, not at the
    // session's last output 24 minutes ago.
    const fellAt = h.now();
    h.instance.leavePersonWait('card-1');
    h.wind(MINUTE);
    await h.instance.tickLiveness();
    record = h.instance.current()!.phases['1']!;
    assert.equal(record.stall, undefined, 'a minute after the card fell is not silence');
    assert.notEqual(record.liveness?.silence?.kind, 'awaiting-person');
    assert.equal(record.liveness?.silence?.sinceMs, fellAt, 'the silence is counted from the card\'s fall');
    h.release();
    await h.instance.wait();
  } finally { r.cleanup(); }
});

test('PC-2 (N-37): an open `silent` episode clears when a card goes up, saying why', async () => {
  const r = stubbedPlan();
  const h = heldRun(r);
  try {
    await h.instance.start({ slug: 'demo', root: r.root, onlyPhases: [1] } as never);
    await h.inSession;
    h.wind(25 * MINUTE);
    await h.instance.tickLiveness();
    assert.equal(h.instance.current()!.phases['1']!.stall?.signal, 'silent', 'the episode is open');
    h.instance.enterPersonWait(1, card('card-2', h.now() + 30 * MINUTE));
    h.wind(MINUTE);
    await h.instance.tickLiveness();
    assert.equal(h.instance.current()!.phases['1']!.stall, undefined);
    const cleared = h.journalled('phase.liveness').filter((row) => row.cleared === 'silent');
    assert.equal(cleared.length, 1);
    assert.equal(cleared[0]!.reason, 'awaiting-person');
    h.instance.leavePersonWait('card-2');
    h.release();
    await h.instance.wait();
  } finally { r.cleanup(); }
});

test('PC-3 (N-37): the inbox raises no `session-silent` row for a lane awaiting a person — and does for the same lane without the card', () => {
  const NOW = Date.parse('2026-12-10T12:00:00.000Z');
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const facts = (silence?: Record<string, unknown>): InboxFacts => ({
    runs: [{
      id: 'run-p', slug: 'demo', status: 'running',
      phases: {
        1: {
          phase: 1, status: 'running',
          liveness: {
            lastOutputAt: ago(40 * MINUTE), turnsSinceLastTool: 0,
            ...(silence ? { silence } : {}),
          },
        },
      },
    }],
  } as never);
  const silentRows = (f: InboxFacts) => buildInbox(f, NOW).items
    .filter((item) => item.kind === 'stall' && item.id.endsWith('session-silent'));
  assert.equal(silentRows(facts()).length, 1, 'the control: 40 minutes of silence is a row');
  assert.equal(
    silentRows(facts({ kind: 'awaiting-person', sinceMs: NOW - 40 * MINUTE, thresholdMs: 60 * MINUTE })).length, 0,
    'the card is the ask — no second row says the session is silent',
  );
});
