/**
 * A fresh resume boards on the admission it holds (steady-console phase 14, #502).
 *
 * Hub, 2026-10-31: atlases-v2 P10 and fleet-open-issues-2026-10 P19 had each
 * waited behind the usage brake for a watch-landed resume of its own session.
 * When the brake freed, both recoveries were admitted — and each found its
 * session cold by then. The journal read `phase.admitted` → `phase.resume-policy
 * {choice: 'fresh'}` → `phase.lock-mirror {verb: 'release'}` → `phase.wait-settled
 * {to: 'pending', why: 'clock-unarmed'}`: the recovery parked the run, its
 * `finally` gave the grant back, and a third plan's P3, next in line,
 * took the account's one lane. The landing, offered again, queued behind it.
 *
 * The path the trace found: `runRecovery` asks `resumeWithInstruction`, whose
 * gate (`resumableSession`) answers `{lost, policy}` once the clock has passed
 * `RESUME_CACHE_COLD_MS` — AFTER `admit` took the grant — and the recovery's
 * answer to that was "park, and let the next rung board fresh".
 *
 *   RF-1  a watch-landed resume admitted after its session went cold boards a
 *         FRESH session with the resume brief on the grant it holds: no release
 *         between `phase.admitted` and `phase.start`, `phase.brief {brief:
 *         'resume'}` names the cold session, the run never reads `parked` in
 *         between, and another run's phase queued behind it stays queued;
 *   RF-2  a session that cannot be resumed at all (stamped gone) takes the same
 *         road — it boards fresh with the resume brief either way;
 *   RF-3  a person's resume carries their words into that fresh boarding.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { boardHarness, journalled, until } from './lane-harness.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { Scheduler } = await import('../server/runner/scheduler.ts');
const { newRun, phaseRecord, saveRun } = await import('../server/runner/state.ts');
const { resumePolicy } = await import('../server/runner/usage.ts');
type RunState = import('../server/runner/state.ts').RunState;

const MIN = 60_000;
const REF = 'cmd:test -f /tmp/rf-502/vl.rc';

type Stage = {
  /** A session id stamped gone before the landing (RF-2). */
  gone?: boolean;
  /** A person's resume with these words (RF-3), else the watch's own. */
  person?: string;
};

/**
 * One stored run of `demo` whose phase 2 waits on a `cmd:` ref that has
 * landed, its session ending two minutes before the delivery; another run's
 * grant holds the scope while the recovery queues, and another run's phase
 * queues behind it. The hold is released two hours later on the runner's
 * clock — the session cold by then.
 */
async function stage(opts: Stage = {}) {
  let clock = Date.now();
  const scheduler = new Scheduler({ max: 4, locks: () => [] });
  const hold = await scheduler.admit({ slug: 'other', phase: 1, runId: 'run-other', scope: ['app'] });
  let otherGranted = false;
  const atSpawn: { otherGranted: boolean }[] = [];
  const events: { event: string; data: Record<string, unknown> }[] = [];
  /** The run's own word on every `run` emit, in order, beside the journal's index then. */
  const words: { at: number; status: string }[] = [];
  const h = boardHarness({
    states: { 1: 'done', 2: 'in-progress' },
    deps: {
      scheduler,
      now: () => new Date(clock),
      onEvent: (event: string, data: Record<string, unknown>) => {
        events.push({ event, data });
        if (event === 'run') words.push({ at: events.length, status: String((data.state as RunState | undefined)?.status) });
      },
    },
    onSpawn: () => { atSpawn.push({ otherGranted }); return undefined; },
  });
  const run = newRun({ slug: 'demo', root: h.root, autonomy: 'keep-going', autoRecover: false } as never);
  run.status = 'waiting';
  run.waitUntil = new Date(clock + 60 * MIN).toISOString();
  phaseRecord(run, 1).status = 'done';
  const declaredAt = new Date(clock - 3 * MIN).toISOString();
  Object.assign(phaseRecord(run, 2), {
    status: 'waiting', attempts: 1, sessionId: 's-2',
    tokens: [{ sessionId: 's-2', endedAt: new Date(clock - 2 * MIN).toISOString(), lastContext: 400_000, window: 1_000_000, account: 'default' }],
    parkedUntil: new Date(clock + 60 * MIN).toISOString(),
    parkReason: 'its own detached verify', watch: [REF],
    declared: {
      status: 'waiting-external', reason: 'its own detached verify', watch: [REF], at: declaredAt, by: 'session',
      landed: { ref: REF, detail: 'exit 0', at: new Date(clock).toISOString(), resumes: 1 },
    },
    ...(opts.gone ? { sessionGone: { sessionId: 's-2', at: declaredAt, reason: 'its transcript is not under the account this run pays with' } } : {}),
  });
  saveRun(run);
  const record = phaseRecord(run, 2);
  // Warm when the landing is delivered: the healer's vehicle is the resume.
  assert.equal(resumePolicy(record, 's-2', { now: clock, paying: 'default' }).choice, 'resume',
    'the session is worth resuming at the delivery — the watch picks recoverPhase(…, \'resume\')');

  h.runner.recover({
    slug: 'demo', root: h.root, runId: run.id, phase: 2, mode: 'resume',
    instruction: opts.person ?? `The external work this phase declared it was waiting on has landed: ${REF} (exit 0).`,
    by: opts.person ? 'operator' : 'watch',
    ...(opts.person ? { person: true } : {}),
  } as never);
  await until(() => journalled({ events }, 'phase.queued').some((row) => row.phase === 2), 'the recovery to queue behind the hold');
  // Another run's phase joins the queue behind the recovery.
  const other = scheduler.admit({ slug: 'other', phase: 2, runId: 'run-other', scope: ['app'] })
    .then((grant) => { otherGranted = true; return grant; });
  // Cold by the time the hold lets the recovery through.
  clock += 2 * 60 * MIN;
  assert.equal(resumePolicy(record, 's-2', { now: clock, paying: 'default' }).choice, 'fresh', 'cold now');
  scheduler.release(hold);
  await h.runner.wait();
  const otherAfter = otherGranted;
  scheduler.close();
  await other.catch(() => null);
  const rows = (name: string) => journalled({ events }, name).filter((row) => row.phase === 2);
  /** The journal lines in order, as `[index, event, data]`. */
  const lines = events.flatMap((e, i) => e.event === 'run:journal'
    ? [{ i, event: String(e.data.event), data: (e.data.data ?? {}) as Record<string, unknown>, phase: e.data.phase as number | undefined }]
    : []);
  return { h, rows, lines, words, atSpawn, otherAfter, state: h.runner.current()! };
}

function between(lines: Awaited<ReturnType<typeof stage>>['lines'], from: number, to: number) {
  return lines.filter((line) => line.i > from && line.i < to);
}

test('RF-1: #502 — a watch-landed resume admitted after its session went cold boards fresh on the grant it holds', async () => {
  const { h, rows, lines, words, atSpawn, state } = await stage();
  const admitted = lines.find((line) => line.event === 'phase.admitted' && line.phase === 2);
  assert.ok(admitted, 'the recovery was admitted');
  assert.equal(rows('phase.resume-policy').at(-1)?.choice, 'fresh', 'and found its session cold');
  const start = lines.find((line) => line.event === 'phase.start' && line.phase === 2);
  assert.ok(start, `a session boarded on that admission: ${JSON.stringify(lines.filter((l) => l.phase === 2).map((l) => l.event))}`);
  assert.ok(start!.i > admitted!.i);
  const gap = between(lines, admitted!.i, start!.i);
  assert.deepEqual(gap.filter((line) => line.event === 'phase.lock-mirror' && line.data.verb === 'release'), [],
    'no release falls between the admission and the start');
  assert.deepEqual(gap.filter((line) => line.event === 'phase.wait-settled'), [], 'the wait never settled to pending in between');
  assert.deepEqual(words.filter((word) => word.at > admitted!.i && word.at < start!.i && word.status === 'parked'), [],
    'the run never reads parked in between');
  const brief = rows('phase.brief').at(-1);
  assert.equal(brief?.brief, 'resume', `the fresh session was given the resume brief: ${JSON.stringify(brief)}`);
  assert.equal(brief?.sessionId, 's-2', 'and the brief names the cold session it did not resume');
  assert.equal(h.requests.length, 1, 'one session');
  assert.equal(h.requests[0]!.resume, undefined, 'fresh — the cold session is not resumed');
  assert.match(h.requests[0]!.prompt, /s-2/, 'the prompt names the session it starts over from');
  assert.deepEqual(atSpawn, [{ otherGranted: false }], 'the other run\'s queued phase was still queued when the session started');
  assert.equal(state.phases['2']!.status, 'done', 'the phase finished in that session');
});

test('RF-2: a session that cannot be resumed at all boards fresh with the resume brief on the same grant', async () => {
  const { h, rows, lines, atSpawn } = await stage({ gone: true });
  const admitted = lines.find((line) => line.event === 'phase.admitted' && line.phase === 2);
  const start = lines.find((line) => line.event === 'phase.start' && line.phase === 2);
  assert.ok(admitted && start && start.i > admitted.i, 'admitted, then started — on that one grant');
  assert.deepEqual(between(lines, admitted!.i, start!.i).filter((line) => line.event === 'phase.lock-mirror' && line.data.verb === 'release'), []);
  assert.equal(rows('phase.brief').at(-1)?.brief, 'resume');
  assert.equal(rows('phase.brief').at(-1)?.sessionId, 's-2');
  assert.equal(h.requests[0]?.resume, undefined);
  assert.deepEqual(atSpawn, [{ otherGranted: false }]);
});

test('RF-3: a person\'s resume carries their words into the fresh boarding', async () => {
  const { h, lines } = await stage({ person: 'RERUN-THE-SUITE-WITH-THE-FIXTURE-REBUILT' });
  assert.ok(lines.some((line) => line.event === 'phase.start' && line.phase === 2), 'boarded on the grant');
  assert.match(h.requests[0]!.prompt, /RERUN-THE-SUITE-WITH-THE-FIXTURE-REBUILT/, 'the person\'s words rode the boarding');
  assert.match(h.requests[0]!.prompt, /s-2/, 'beside why it starts over');
});
