/**
 * A phase withdrawn from the queue is refused by name, and its park says so
 * (steady-console phase 22, #483).
 *
 * Measured on the hub, run `atlases-v2` / `a38d9ae608ca`: phase 2 was withdrawn
 * from the queue on 2026-10-28 22:26Z (`by: script`, Docker was down). Three
 * days later a Retry, the supervisor's `board-at-boundary` and a `resume-phase`
 * each answered 200 and boarded nothing — 14 presses swallowed by the
 * candidates' withdrawal filter — while the run parked "nothing is ready".
 *
 * WV-1  Retry, `resume-phase` and `board-at-boundary` on a STORED run refuse
 *       409 naming the withdrawal's time, `by`, reason and the requeue route,
 *       and change nothing: no boarding hint, no `phase.resume-pressed`, no
 *       `phase.reboard-requested`, no `phase.board-at-boundary` — only
 *       `phase.withdrawn-refused {verb, at, by}`
 * WV-2  the same on a LIVE runner: `retry` and `boardAtBoundary` refuse
 * WV-3  a run whose only open phase is withdrawn and reads `in-progress` on the
 *       board parks naming "phase 2 is withdrawn from the queue since <when>
 *       by script", with the holder `{kind: 'withdrawn', verb: 'requeue'}`,
 *       and `phase.undriven`'s why names the withdrawal
 * WV-4  after the queue's requeue, the same Retry boards the phase
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import { boardHarness } from './lane-harness.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { Service } = await import('../server/service.ts');
const { newRun, phaseRecord, saveRun, loadRun } = await import('../server/runner/state.ts');
const { journalFile } = await import('../server/runner/run-paths.ts');
const { pressActor } = await import('../server/actor.ts');
const { haltHolders } = await import('../server/runner/runner-loop.ts');
const { withdrawnRefusal, withdrawnReason } = await import('../shared/orchestration-model.js');
type RunState = import('../server/runner/state.ts').RunState;

const WITHDRAWN_AT = '2026-10-28T22:26:47.000Z';
const MARK = { at: WITHDRAWN_AT, by: 'script', reason: 'docker is down' };

const person = () => pressActor({ by: 'operator', via: 'api', origin: 'local', remoteUser: null } as never);

/** The atlases-v2 shape: phase 1 done, phase 2 withdrawn and read `in-progress` by the board. */
async function withdrawnRun() {
  const h = boardHarness({ states: { 1: 'done', 2: 'in-progress' } });
  const run = newRun({ slug: 'demo', root: h.root, autonomy: 'keep-going', autoRecover: false } as never);
  run.status = 'parked';
  phaseRecord(run, 1).status = 'done';
  phaseRecord(run, 2).queueControl = { withdrawn: { ...MARK } };
  saveRun(run);
  await h.runner.start({ slug: 'demo', root: h.root, resumeRunId: run.id, maxParallel: 1 } as never);
  await h.runner.wait();
  return { h, runId: run.id };
}

function journal(root: string, runId: string): { event: string; phase?: number; data: Record<string, unknown> }[] {
  const file = journalFile(root, 'demo', runId);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/** What no refused verb may leave behind. */
function untouched(root: string, runId: string, before: number, label: string): void {
  const after = journal(root, runId).slice(before);
  for (const event of ['phase.resume-pressed', 'phase.reboard-requested', 'phase.board-at-boundary', 'phase.retry-requested', 'phase.rung']) {
    assert.equal(after.some((line) => line.event === event), false, `${label}: wrote ${event}`);
  }
  const record = (loadRun(root, 'demo', runId, null) as RunState).phases['2']!;
  assert.equal(record.boardingHint, undefined, `${label}: a boarding hint was set`);
  assert.deepEqual(record.queueControl?.withdrawn, MARK, `${label}: the withdrawal was lifted by the press`);
}

test('withdrawnReason carries the moment, and withdrawnRefusal names when, by whom, why and the requeue route', () => {
  assert.equal(withdrawnReason(MARK), 'withdrawn from the queue since 2026-10-28 22:26Z by script — docker is down');
  const sentence = withdrawnRefusal(MARK, 'demo', 2);
  assert.match(sentence, /^Phase 2 of demo is withdrawn from the queue since 2026-10-28 22:26Z by script — docker is down/);
  assert.match(sentence, /POST \/api\/queue\/requeue \{"slug":"demo","phase":2\}/);
});

test('WV-1: on a stored run, Retry, resume-phase and board-at-boundary refuse 409 by name and change nothing', async () => {
  const { h, runId } = await withdrawnRun();
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: true,
    scriptsDir: h.scripts, logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  assert.equal(svc.open(h.root).ok, true);
  let started = 0;
  (svc as unknown as Record<string, unknown>).startRun = async () => { started += 1; return null; };
  try {
    const before = journal(h.root, runId).length;
    const answers = [
      ['retry', await svc.pressRetry('demo', 2, undefined, person())],
      ['resume-phase', await svc.pressResume('demo', 2, 'resume', { instruction: 'carry on', actor: person() })],
      ['board-at-boundary', await svc.boardAtBoundary('demo', 2, { instruction: 'next', actor: person() })],
    ] as const;
    for (const [verb, answer] of answers) {
      assert.equal(answer.ok, false, `${verb} was taken: ${JSON.stringify(answer).slice(0, 300)}`);
      const refused = answer as { status: number; error: string };
      assert.equal(refused.status, 409, verb);
      assert.match(refused.error, /withdrawn from the queue since 2026-10-28 22:26Z by script — docker is down/, verb);
      assert.match(refused.error, /POST \/api\/queue\/requeue/, verb);
    }
    untouched(h.root, runId, before, 'stored');
    assert.equal(started, 0, 'nothing was started');
    const refusals = journal(h.root, runId).filter((line) => line.event === 'phase.withdrawn-refused');
    assert.deepEqual(refusals.map((line) => [line.phase, line.data.verb, line.data.at, line.data.by]), [
      [2, 'retry', WITHDRAWN_AT, 'script'],
      [2, 'resume-phase', WITHDRAWN_AT, 'script'],
      [2, 'board-at-boundary', WITHDRAWN_AT, 'script'],
    ]);
  } finally { svc.close(); }
});

test('WV-2: on a live runner, retry and boardAtBoundary refuse by name and change nothing', async () => {
  const { h, runId } = await withdrawnRun();
  const before = journal(h.root, runId).length;
  const retried = h.runner.retry(2);
  assert.match(retried ?? '', /withdrawn from the queue since 2026-10-28 22:26Z by script/);
  const boarded = await h.runner.boardAtBoundary(2, { actor: person() });
  assert.equal(boarded.ok, false);
  assert.match((boarded as { reason: string }).reason, /Re-queue it first/);
  untouched(h.root, runId, before, 'live');
});

test('WV-3: a run whose only open phase is withdrawn and in-progress on the board parks naming the withdrawal, with the requeue holder', async () => {
  const { h, runId } = await withdrawnRun();
  const state = h.runner.current()!;
  assert.deepEqual(h.spawned, [], 'the withdrawn phase took no lane');
  assert.match(state.halt?.reason ?? '', /phase 2 is withdrawn from the queue since 2026-10-28 22:26Z by script/, JSON.stringify(state.halt));
  assert.doesNotMatch(state.halt?.reason ?? '', /nothing is ready to run/, 'never "nothing is ready" over a withdrawn phase');
  assert.deepEqual(state.halt?.holders?.map((x) => [x.phase, x.kind, x.verb]), [[2, 'withdrawn', 'requeue']]);
  const undriven = journal(h.root, runId).filter((line) => line.event === 'phase.undriven' && line.phase === 2);
  for (const line of undriven) assert.match(String(line.data.why), /withdrawn from the queue/, 'phase.undriven names the withdrawal');
  // The pure function, for every board word: a withdrawn holder replaces Retry.
  const record = { phase: 3, status: 'pending', queueControl: { withdrawn: MARK } } as never;
  assert.deepEqual(haltHolders({ readyRecords: [{ p: 3, record }], errands: [], stuck: [3], qaHolders: [], withdrawn: [{ p: 3, record }] })
    .map((x) => [x.phase, x.kind, x.verb]), [[3, 'withdrawn', 'requeue']]);
});

test('WV-4: after the queue\'s requeue, the same Retry boards the phase', async () => {
  const { h } = await withdrawnRun();
  const back = h.runner.queueControl(2, 'requeue', { by: 'operator', via: 'api', origin: 'local', remoteUser: null } as never);
  assert.equal(back.ok, true);
  assert.equal(h.runner.retry(2), null, 'the Retry is taken');
  await h.runner.start({ slug: 'demo', root: h.root, resumeRunId: h.runner.current()!.id, maxParallel: 1 } as never);
  await h.runner.wait();
  assert.deepEqual(h.spawned, [2], 'it boarded');
});
