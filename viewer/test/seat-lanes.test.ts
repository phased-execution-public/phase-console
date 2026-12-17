/**
 * A lane only for a live session (steady-console phase 47, #674, #677).
 *
 * `maxSessions` counts the lanes a session is live or boarding in. A phase
 * whose session ended and that only waits for, or runs, the console's own
 * §Verification or baseline keeps its PLACE — its scope, its order — and gives
 * its SEAT back, so a ready phase of another run boards while the verdict is
 * still owed; a session spawned on that lane again takes a seat back first,
 * ahead of every queued entry; and a red verdict re-boards the phase reserved,
 * ahead of the others, with nothing taking its scope in between.
 *
 *   SL-1  the scheduler: `holdPlace` frees the seat and keeps the scope; `seat`
 *         is served before the queue; `keepPlace` holds the scope and the seat
 *         across a red until the phase's own admission, and dies with the run.
 *   SL-2  a real run: with the heavy budget full, a phase in `verify-queued`
 *         whose session ended frees its lane, another run boards into it,
 *         `GET /api/queue`'s view lists the phase `verifying, no session`, and
 *         on a red the phase resumes its own session ahead of the queue.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import { AdmissionAborted, PLACE_KEEPER, Scheduler, type ScopeGrant } from '../server/runner/scheduler.ts';
import { MachineJobs } from '../server/load-reading.ts';
import { queueView } from '../server/queue-view.ts';
import { PLACE_WORDS } from '../shared/queue-model.js';
import type { SpawnFn, SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';
import { stubRepo, FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';
import { STATE_SANDBOX } from './state-sandbox.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function until(what: string, ready: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function within<T>(what: string, promise: Promise<T>, ms = 10_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new assert.AssertionError({ message: `${what}: still waiting after ${ms} ms` })), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Admit and remember the grant once it lands — `admitted()` reads it, `null` while it waits. */
function admitting(scheduler: Scheduler, request: Parameters<Scheduler['admit']>[0]) {
  let grant: ScopeGrant | null = null;
  const pending = scheduler.admit(request).then((granted) => { grant = granted; return granted; });
  pending.catch(() => {});
  return { pending, admitted: () => grant };
}

/* ------------------------------------------------------------------ *
 * SL-1 — the scheduler
 * ------------------------------------------------------------------ */

test('SL-1 (#674, #677): a held place frees its seat and keeps its scope; its seat back goes first; a red keeps its place until its own admission', async () => {
  const scheduler = new Scheduler({ max: 1, locks: () => [] });
  try {
    const a = await scheduler.admit({ slug: 'demo', phase: 1, runId: 'run-a', scope: ['demo-repo'] });
    const b = admitting(scheduler, { slug: 'other', phase: 1, runId: 'run-b', scope: ['elsewhere'] });
    const onA = admitting(scheduler, { slug: 'third', phase: 1, runId: 'run-c', scope: ['demo-repo'] });
    await tick();
    assert.equal(b.admitted(), null, 'one session at a time: the second run waits on the cap');

    assert.equal(scheduler.holdPlace(a, 'verification'), true);
    await within('the other run boarding into the freed seat', b.pending);
    assert.equal(onA.admitted(), null, 'the held place keeps its scope: a phase on the same repository still waits');
    let snap = scheduler.snapshot();
    assert.equal(snap.live, 1, 'live counts sessions only');
    assert.equal(snap.held, 1, 'the held place is counted apart');
    assert.equal(snap.grants.length, 2, 'both grants stand');
    assert.equal(scheduler.holdPlace(a, 'verification'), false, 'a place is held once');

    // The lane needs a session again: it waits for a seat, ahead of every queued entry.
    const late = admitting(scheduler, { slug: 'fourth', phase: 1, runId: 'run-d', scope: ['far'] });
    let seated: number | null = null;
    const seat = scheduler.seat(a).then((waited) => { seated = waited; return waited; });
    await tick();
    assert.equal(seated, null, 'every seat is taken: the lane waits');
    scheduler.release(b.admitted());
    await within('the held place seated again', seat);
    assert.equal(late.admitted(), null, 'the seat went to the lane holding its place, not to the queue');
    snap = scheduler.snapshot();
    assert.equal(snap.live, 1);
    assert.equal(snap.held, 0);
    assert.equal(a.place, undefined, 'seated: the place is a seat again');

    // The verdict goes red: the place is kept across the lane's end for the phase's own admission.
    assert.equal(scheduler.holdPlace(a, 'verification'), true);
    await within('the fourth run boarding while the place is held', late.pending);
    assert.equal(scheduler.keepPlace(a), true, 'a red keeps the place');
    assert.equal(scheduler.snapshot().reservations[0]?.by, PLACE_KEEPER);
    scheduler.release(a);
    await tick();
    assert.equal(onA.admitted(), null, 'between the red and the re-admission nothing takes its scope');
    const again = admitting(scheduler, { slug: 'demo', phase: 1, runId: 'run-a', scope: ['demo-repo'] });
    scheduler.release(late.admitted());
    await within('the phase\'s own re-admission', again.pending);
    assert.equal(onA.admitted(), null, 'its own session first: the waiting phase on its scope is still behind it');
    assert.equal(scheduler.snapshot().reservations.length, 0, 'the kept place is spent at its admission');
    scheduler.release(again.admitted());
    await within('the waiting phase, once the place is gone', onA.pending);
    scheduler.release(onA.admitted());

    // A kept place nobody re-boards dies with its run; a seat wait is cut when the lane goes.
    const z = await scheduler.admit({ slug: 'zed', phase: 2, runId: 'run-z', scope: ['z'] });
    scheduler.holdPlace(z, 'baseline');
    scheduler.keepPlace(z);
    scheduler.releaseRun('run-z');
    assert.equal(scheduler.snapshot().reservations.length, 0, 'the run ended: its kept place with it');
    const y = await scheduler.admit({ slug: 'why', phase: 3, runId: 'run-y', scope: ['y'] });
    const blocker = admitting(scheduler, { slug: 'other', phase: 2, runId: 'run-b', scope: ['b'] });
    scheduler.holdPlace(y, 'verification');
    await within('a run boarding beside the held place', blocker.pending);
    const cut = scheduler.seat(y);
    scheduler.release(y);
    await assert.rejects(cut, AdmissionAborted, 'the lane went: its seat wait is cut');
    scheduler.release(blocker.admitted());
  } finally {
    scheduler.close();
  }
});

test('SL-3 (#674): two callers waiting for one held lane\'s seat are seated together on ONE seat, and a lane released while they wait seats neither', async () => {
  const scheduler = new Scheduler({ max: 1, locks: () => [] });
  try {
    const a = await scheduler.admit({ slug: 'demo', phase: 1, runId: 'run-a', scope: ['demo-repo'] });
    scheduler.holdPlace(a, 'verification');
    const b = await scheduler.admit({ slug: 'other', phase: 1, runId: 'run-b', scope: ['elsewhere'] });
    const first = scheduler.seat(a);
    const second = scheduler.seat(a);
    scheduler.release(b);
    const waited = await within('both callers seated', Promise.all([first, second]));
    assert.equal(waited.length, 2);
    const snap = scheduler.snapshot();
    assert.equal(snap.live, 1, 'one lane, one seat — never two');
    assert.equal(snap.held, 0);

    // Held again, and released while two callers wait: both are cut, and the
    // seat that frees later goes to nobody on the dead lane.
    scheduler.holdPlace(a, 'verification');
    const c = await scheduler.admit({ slug: 'third', phase: 1, runId: 'run-c', scope: ['third'] });
    const cut1 = scheduler.seat(a);
    const cut2 = scheduler.seat(a);
    scheduler.release(a);
    await assert.rejects(cut1, AdmissionAborted, 'the lane went: the first wait is cut');
    await assert.rejects(within('the second wait', cut2, 2_000), AdmissionAborted, 'and so is the second — never seated on a released lane');
    scheduler.release(c);
    await tick();
    assert.equal(scheduler.snapshot().live, 0, 'no seat taken for a lane nobody will release');
  } finally {
    scheduler.close();
  }
});

/* ------------------------------------------------------------------ *
 * SL-2 — a real run, the heavy budget full
 * ------------------------------------------------------------------ */

type Repo = ReturnType<typeof stubRepo>;

/** One phase. Done once its session marked it so. */
function onePhasePlan(): Repo {
  return stubRepo({
    prefix: 'pc-seat-lanes-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
set -u
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done" 2>/dev/null; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: "
    ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg of $slug" ;;
  --size) echo M ;;
  *) echo "unsupported stub mode: $mode" >&2; exit 2 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
}

function ok(): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId: 'sess-0001', costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 10, argv: ['-p', '<prompt>'], injected: 0,
  };
}

test('SL-2 (#674, #677): with the heavy budget full, a phase in verify-queued frees its lane, another run boards into it, the queue lists it "verifying, no session", and on a red it resumes its own session ahead of the others', async () => {
  const r = onePhasePlan();
  // The verdict's one line, heavy by the plan's own mark: red while `red` exists.
  writeFileSync(join(r.root, 'verdict.mjs'), "import { existsSync } from 'node:fs';\nprocess.exit(existsSync(new URL('./red', import.meta.url)) ? 1 : 0);\n");
  const red = join(r.root, 'red');
  writeFileSync(red, '');
  // A quiet 14-core machine — two heavy seats — whose seats another console's suites hold.
  const env = { ...process.env, XDG_STATE_HOME: mkdtempSync(join(STATE_SANDBOX, 'p47-seats-')) };
  const quiet = () => ({ avg5: 1, cores: 14, factor: 1.5, busy: 0 });
  const other = new Scheduler({ max: 4, locks: () => [], load: quiet, jobs: new MachineJobs(env), instanceId: 'hub', heavyPollMs: 10 } as never);
  const scheduler = new Scheduler({ max: 1, locks: () => [], load: quiet, jobs: new MachineJobs(env), instanceId: 'pe-hub', heavyPollMs: 10 } as never);
  const job = (n: number) => other.heavyJob({ slug: 'another-plan', phase: n, runId: 'run-other', purpose: 'verify', command: 'task verify:local' });
  const heavy = [await job(1), await job(2)];

  // The first session is held open until the test lets it end; every later one ends at once.
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const inSession = new Promise<void>((resolve) => { entered = resolve; });
  const prompts: string[] = [];
  const spawn: SpawnFn = async (request: SpawnRequest) => {
    prompts.push(request.prompt);
    if (prompts.length === 1) { entered(); await first; }
    r.markDone(1);
    return ok();
  };
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const instance = new Runner({
    scriptsDir: r.scripts,
    spawn,
    scheduler,
    verificationText: () => '`node verdict.mjs # heavy`',
    phaseScope: async () => ['demo-repo'],
    pickAccount: () => null,
    autoAccountSwitch: () => false,
    onEvent: (event: string, data: Record<string, unknown>) => events.push({ event, data }),
  } as never);
  const journalled = (name: string) => events
    .filter((e) => e.event === 'run:journal' && e.data.event === name)
    .map((e) => (e.data.data ?? {}) as Record<string, unknown>);

  let b: ReturnType<typeof admitting> | null = null;
  let c: ReturnType<typeof admitting> | null = null;
  try {
    await within('the run starting', instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onLimit: 'wait', autoRecover: true } as never));
    await within('the phase\'s session', inSession);
    b = admitting(scheduler, { slug: 'other', phase: 1, runId: 'run-other', scope: ['elsewhere'] });
    await tick();
    assert.equal(b.admitted(), null, 'the phase\'s session holds the one seat: the other run waits');

    release();
    await until('the verdict\'s heavy line queued for a seat', () => journalled('phase.verify-queued').length > 0);
    await within('the other run boarding into the lane the verification no longer holds', b.pending);
    assert.equal(instance.current()?.phases['1']?.status, 'verifying', 'the verification still waits');
    assert.equal(journalled('phase.place-held').length, 1, 'the place is held, and journalled');
    assert.equal(journalled('phase.place-held')[0]!.for, 'verification');

    // `GET /api/queue`: live counts sessions; the phase is listed apart.
    const snap = scheduler.snapshot();
    assert.equal(snap.live, 1, 'one session: the other run\'s');
    assert.equal(snap.held, 1);
    const view = queueView({ snapshot: snap, hinted: [], runs: [instance.current()!], now: Date.now() });
    const lane = view.lanes.find((row) => row.slug === 'demo' && row.phase === 1);
    assert.equal(lane?.held?.words, PLACE_WORDS);
    assert.equal(PLACE_WORDS, 'verifying, no session');
    assert.equal(view.lanes.find((row) => row.slug === 'other')?.held, undefined, 'a lane with a session is not');
    assert.equal(instance.current()?.places?.['1']?.for, 'verification', 'the run record says it too — what the Pulse reads');

    // A third run queues behind the cap; then the heavy seats free and the verdict runs — red.
    c = admitting(scheduler, { slug: 'third', phase: 1, runId: 'run-third', scope: ['third'] });
    await tick();
    assert.equal(c.admitted(), null);
    for (const seat of heavy) seat.release();
    await until('the red verdict re-opening the phase', () => Boolean(instance.current()?.phases['1']?.reopened));
    await until('the phase queued for its own session', () => scheduler.snapshot().entries.some((e) => e.runId === instance.current()?.id && e.phase === 1));
    const order = scheduler.snapshot().entries.slice().sort((x, y) => (x.order ?? 0) - (y.order ?? 0)).map((e) => e.slug);
    assert.deepEqual(order, ['demo', 'third'], 'the red phase is ahead of the run that queued first');
    assert.equal(c.admitted(), null);

    rmSync(red);
    scheduler.release(b.admitted());
    await until('the phase re-admitted', () => journalled('phase.admitted').length >= 2);
    assert.equal(journalled('phase.admitted').at(-1)!.reserved, true, 'admitted reserved: its own session first');
    await until('its own session resumed in the lane', () => prompts.length >= 2);
    assert.equal(c.admitted(), null, 'the run that queued first still waits: the seat went to the red phase\'s session');
    await within('the run settling green', instance.wait(), 20_000);
    assert.equal(instance.current()?.phases['1']?.status, 'done');
    assert.equal(instance.current()?.places, undefined, 'no place outlives its lane');
    await within('the third run, once the phase is done', c.pending);
  } finally {
    release();
    for (const seat of heavy) seat.release();
    if (existsSync(red)) rmSync(red);
    await within('the run ending', instance.stop().then(() => instance.wait()), 15_000).catch(() => {});
    if (b?.admitted()) scheduler.release(b.admitted());
    if (c?.admitted()) scheduler.release(c.admitted());
    scheduler.close();
    other.close();
    r.cleanup();
  }
});
