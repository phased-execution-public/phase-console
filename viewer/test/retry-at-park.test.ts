/**
 * #531 — a phase a person retried while the run was told not to carry on is
 * boarded at the boundary where the run would otherwise park (steady-console
 * phase 5).
 *
 * Measured on the hub, run e336e5bca960, 2026-11-02: phases 4 and 9 lost
 * their sessions to the laptop's outage — the watchdog checkpointed both
 * lanes, which settle `carryOn: false`, so the loop stopped admitting — while
 * phase 3's lane went on running. At 16:55Z a person retried 4 and 9 (seq
 * 990–996: `phase.retry-requested`, `phase.rung reboard-fresh` in the person
 * slot). Phase 3's session then ended `waiting-external` (seq 1047), the
 * drain finished, and the run parked — `run.parked {reason: 'a phase settled
 * and this run was not told to carry on.'}` (seq 1050) — with neither retried
 * phase admitted. The supervisor boarded them by hand half an hour later.
 *
 * A person's press outranks "do not carry on" for the phases it names: at that
 * boundary a `pending` phase with a person-slot boarding hint that the board
 * reads boardable is admitted, journalled `run.carry-on {phases, why}`. Only
 * those phases — the stop still stands for everything else, and an automatic
 * hint never overrides it.
 *
 * Reproduction (the base, 18f2309d): `run.parked` with that reason, neither 4
 * nor 9 admitted after the retries. "Admitted" is the journal's `phase.start`
 * (a session, a lock, an attempt) — the runner journals no `phase.admitted`.
 */

import './state-sandbox.ts';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

import { setEngineRetryBackoff } from '../server/engine.ts';
import { Runner } from '../server/runner/runner.ts';
import type { SpawnFn, SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';
import { stubRepo, VALIDATE_OK_SH, FREE_LOCK_SH, type StubRepo } from './fixtures/repo.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PERSON_SLOT_BY } from '../shared/ladder-model.js';

let restoreRetry = 0;
before(() => { restoreRetry = setEngineRetryBackoff(1); });
after(() => { setEngineRetryBackoff(restoreRetry); });

const PHASES = [3, 4, 9];

/** Three independent phases, each ready until its handoff lands — or `waiting` while `<state>/waiting` lists it. */
function stubbedPlan(): StubRepo {
  return stubRepo({
    prefix: 'pc-retry-at-park-',
    scripts: ({ state: stub }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${stub}"; mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    d=""; r=""; w=""
    for p in ${PHASES.join(' ')}; do
      if grep -qx "$p" "$S/done" 2>/dev/null; then d="$d$p,"
      elif grep -qx "$p" "$S/waiting" 2>/dev/null; then w="$w$p,"
      else r="$r$p,"; fi
    done
    echo "done: \${d%,}"; echo "in-progress: "; echo "stuck: "; echo "ready: \${r%,}"; echo "waiting: \${w%,}" ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --qa-mode) echo "off" ;;
  --qa-result) echo "none" ;;
  --qa-history) exit 0 ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
}

function ok(sessionId: string): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId, costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 10, argv: [], injected: 0,
  };
}

function fileOutcome(request: SpawnRequest, body: Record<string, unknown>): void {
  const path = request.env?.PE_OUTCOME_FILE;
  assert.ok(typeof path === 'string' && path, 'the runner must inject PE_OUTCOME_FILE');
  writeFileSync(path as string, JSON.stringify({
    version: 1, slug: 'demo', written_at: new Date().toISOString(), watch: [], ...body,
  }));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Line = { event: string; phase?: number; data: Record<string, unknown> };

/**
 * The 2026-11-02 shape: 3, 4 and 9 board together; 4 and 9's first sessions
 * die (their lanes settle without carrying on — the loop stops admitting);
 * a person retries both while 3 still runs; then 3 ends `waiting-external`.
 */
async function retriedWhileStopped(opts: { press: boolean; beforeRelease?: (r: StubRepo) => void }) {
  const r = stubbedPlan();
  const journal: Line[] = [];
  const boarded: number[] = [];
  let releaseThree!: () => void;
  const threeHeld = new Promise<void>((resolve) => { releaseThree = resolve; });
  const firstTry = new Set<number>([4, 9]);
  const spawn: SpawnFn = async (request) => {
    const phase = Number(/BOOT phase (\d+)/.exec(request.prompt)?.[1]);
    boarded.push(phase);
    if (phase === 3) {
      await threeHeld;
      fileOutcome(request, {
        phase: 3, status: 'waiting-external', reason: 'website #157 CI', session_id: 'sess-3',
        resume_after: new Date(Date.now() + 30 * 60_000).toISOString(),
      });
      return ok('sess-3');
    }
    if (firstTry.delete(phase)) throw new Error('this machine could not reach the API');
    r.markDone(phase);
    return ok(`sess-${phase}-again`);
  };
  const instance = new Runner({
    scriptsDir: r.scripts, spawn, verificationText: () => '`true`',
    maxParallel: 3,
    phaseScope: async (_slug: string, phase: number) => [`repo-${phase}`],
    onEvent: (event: string, data: unknown) => {
      const line = data as { event?: string; phase?: number; data?: Record<string, unknown> };
      if (event === 'run:journal' && line.event) journal.push({ event: line.event, phase: line.phase, data: line.data ?? {} });
    },
  } as never);
  await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', maxParallel: 3 } as never);

  // 4 and 9 settle first, telling the loop not to carry on; 3 is still running.
  // A lane that threw settles `carryOn: false` with a `phase-crashed` halt on
  // its record (`laneOf`) — the same "do not carry on" the watchdog's
  // checkpoint of a retry storm gave run e336e5bca960's two lanes.
  const settled = (p: number) => {
    const rec = instance.current()?.phases[String(p)];
    return Boolean(rec?.endedAt || rec?.halt);
  };
  for (let i = 0; i < 300 && !(settled(4) && settled(9) && boarded.includes(3)); i++) await sleep(10);
  assert.ok(settled(4) && settled(9), 'the fixture: 4 and 9 settled while 3 runs');
  assert.ok(!settled(3), 'the fixture: 3 is still running');

  // The person's Retry (or, with `press: false`, the console's own re-board).
  const before = journal.length;
  instance.retry(4, undefined, { press: opts.press });
  instance.retry(9, undefined, { press: opts.press });
  await sleep(50);
  opts.beforeRelease?.(r);
  releaseThree();
  await instance.wait();
  return { r, instance, journal, boarded, afterRetry: () => journal.slice(before) };
}

test('#531: phases a person retried while the run was told not to carry on are admitted at the boundary, before any park', async () => {
  const h = await retriedWhileStopped({ press: true });
  try {
    const after = h.afterRetry();
    const parkedAt = after.findIndex((l) => l.event === 'run.parked');
    // `phase.start` is the journal's boarding: a session, a lock, an attempt.
    const admittedAt = (p: number) => after.findIndex((l) => l.event === 'phase.start' && l.phase === p);
    // The base commit's behaviour, kept as the first thing said when it recurs.
    assert.ok(admittedAt(4) >= 0 && admittedAt(9) >= 0,
      `neither retried phase may be left behind a park: ${JSON.stringify(after.filter((l) => l.event === 'run.parked').map((l) => l.data))}`);
    if (parkedAt >= 0) {
      assert.ok(admittedAt(4) < parkedAt && admittedAt(9) < parkedAt, 'admitted BEFORE any park');
    }
    const carry = after.filter((l) => l.event === 'run.carry-on');
    assert.equal(carry.length, 1, 'one carry-on, at the one boundary');
    assert.deepEqual(carry[0].data.phases, [4, 9]);
    assert.match(String(carry[0].data.why), /person/);
    assert.ok(after.indexOf(carry[0]) < admittedAt(4), 'said before it boards');
    assert.deepEqual(h.boarded.filter((p) => p !== 3).slice(-2).sort((a, b) => a - b), [4, 9], 'both boarded again');
    const state = h.instance.current()!;
    assert.equal(state.phases['4'].status, 'done');
    assert.equal(state.phases['9'].status, 'done');
    assert.equal(state.phases['3'].status, 'waiting', 'and 3 still waits on its CI');
  } finally { h.r.cleanup(); }
});

test('#531: an automatic re-board never overrides the stop — the run parks with it pending', async () => {
  const h = await retriedWhileStopped({ press: false });
  try {
    const after = h.afterRetry();
    assert.deepEqual(after.filter((l) => l.event === 'run.carry-on'), [], 'a console hint is not a person\'s word');
    assert.equal(after.filter((l) => l.event === 'phase.start' && (l.phase === 4 || l.phase === 9)).length, 0);
    assert.equal(after.filter((l) => l.event === 'run.parked').length, 1, 'the boundary parked, as it always did');
    assert.deepEqual(h.boarded.filter((p) => p === 4 || p === 9).sort((a, b) => a - b), [4, 9], 'only their first, failed sessions ran');
  } finally { h.r.cleanup(); }
});

test('#531: a press the board cannot board at the boundary parks once — the carry-on is never a loop', async () => {
  const h = await retriedWhileStopped({
    press: true,
    // Between the press and the boundary the board stops offering 4 and 9 (a
    // dependency re-opened, say): the carry-on has nothing it may board.
    beforeRelease: (r) => writeFileSync(join(r.state, 'waiting'), '4\n9\n'),
  });
  try {
    const after = h.afterRetry();
    assert.deepEqual(after.filter((l) => l.event === 'run.carry-on'), [], 'nothing boarded, so nothing is said to carry on');
    assert.equal(after.filter((l) => l.event === 'run.parked').length, 1, 'one park: a press is carried once, never round again');
    assert.equal(after.filter((l) => l.event === 'phase.start' && (l.phase === 4 || l.phase === 9)).length, 0);
    const four = h.instance.current()!.phases['4'];
    assert.equal(four.status, 'pending', 'still the person\'s to board, at the next start');
    assert.equal(four.boardingHint?.by, PERSON_SLOT_BY);
  } finally { h.r.cleanup(); }
});
