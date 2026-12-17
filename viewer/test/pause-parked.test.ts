/**
 * A pause pressed on a run no loop drives is RECORDED and holds — or is
 * refused by name, never a 200 for nothing (steady-console phase 45, #646).
 *
 * The report: a run parked `cap-reached` right after its start; an operator
 * pressed Pause twice, both answered 200 `status: parked`, the run file kept
 * `pause: null`, and four minutes later `run.converge` relaunched it ("the
 * board has ready work again … and this run never boarded it") toward phases
 * the plan's author had asked to hold. The same silent 200 met sixteen queued
 * and parked runs a focus script paused after a boot hold, and two of seven a
 * focus rule paused (the five running ones kept theirs).
 *
 *   PP-1  a parked run takes the pause on its STORED record — `pause.requestedAt`,
 *         `stoppedBy: 'operator'`, the word `paused` — and the line says so.
 *   PP-2  converge over that run relaunches nothing across an hour of passes,
 *         on every trigger but a person's button — where the same facts without
 *         the pause relaunch it (the control, and the red).
 *   PP-3  queued, waiting, halted and interrupted take it too; a queued run's
 *         phases are withdrawn from the queue as a live pause withdraws them.
 *   PP-4  a state that cannot take a pause answers 409 with the reason, and the
 *         route never answers 200 for a press it did not record.
 *   PP-5  the thread's focus rule: seven runs, five live and two parked, all
 *         seven recorded.
 *   PP-6  a landed watch does not start a phase under a stored pause.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { Runner } = await import('../server/runner/runner.ts');
const { newRun, phaseRecord, saveRun, loadRun, journalFile } = await import('../server/runner/state.ts');
const { planConvergence } = await import('../server/converge.ts');
const { handleApi } = await import('../server/api/routes.ts');
type RunState = import('../server/runner/state.ts').RunState;
type ConvergeTrigger = import('../server/converge.ts').ConvergeTrigger;

const SCRIPTS = join(SKILL_DIR, 'scripts');

const planText = (slug: string): string => `---
slug: ${slug}
created: 2026-12-06
status: active
phases: 2
---

# ${slug}

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | one | — | — | app | it works |
| 2 | two | 1 | — | app | it still works |

## Phases

### Phase 1 — one
- **Size:** S
- **Verification:** \`true\`

### Phase 2 — two
- **Size:** S
- **Verification:** \`true\`
`;

const OPEN: Array<{ close: () => void }> = [];

function scratch(slugs: readonly string[] = ['alpha']): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'pc-pause-parked-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  for (const slug of slugs) writeFileSync(join(root, 'docs', 'plans', `${slug}.md`), planText(slug), 'utf8');
  return {
    root,
    cleanup: () => {
      for (const svc of OPEN.splice(0)) svc.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** A console with nothing automatic behind it: every start is recorded, none runs. */
function service(root: string) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: false,
    scriptsDir: SCRIPTS, logFile: null,
  } as never);
  const started: string[] = [];
  (svc as never as { startRun: (slug: string) => Promise<unknown> }).startRun = async (slug) => { started.push(slug); return null; };
  assert.equal(svc.open(root).ok, true);
  OPEN.push(svc);
  return { svc, started };
}

const PERSON = { by: 'operator', via: 'route', origin: 'POST /api/run/:slug/pause' } as never;

/** The report's run: parked on the worktree cap right after its start, the stop the system's. */
function parkedRun(root: string, slug = 'alpha'): RunState {
  const state = newRun({ slug, root });
  state.status = 'parked';
  state.stoppedBy = 'system';
  state.halt = {
    at: new Date().toISOString(), kind: 'isolation-refused',
    reason: 'the console already holds as many managed worktrees as worktreeMaxConcurrent (cap-reached)',
  } as never;
  saveRun(state);
  return state;
}

function journal(root: string, slug: string, runId: string): { event: string; data: Record<string, unknown>; phase?: number }[] {
  const file = journalFile(root, slug, runId);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/** One request through the real `handleApi`. */
async function call(service: unknown, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const out = { status: 0, body: {} as Record<string, unknown> };
  const req = {
    method: 'POST', headers: { 'x-phase-console': '1' }, socket: { remoteAddress: '127.0.0.1' },
    on() { return this; },
    [Symbol.asyncIterator]: async function* () { yield Buffer.from('{}', 'utf8'); },
  };
  const res = {
    req,
    writeHead(status: number) { out.status = status; return this; },
    end(chunk: unknown) { try { out.body = JSON.parse(String(chunk ?? '')); } catch { out.body = {}; } },
    setHeader() {}, on() { return this; },
  };
  await handleApi({ service } as never, req as never, res as never, new URL(`http://127.0.0.1${path}`));
  return out;
}

/** The converge facts of the report: the board has ready work this run never boarded. */
function facts(run: RunState, trigger: ConvergeTrigger, now: number) {
  return {
    slug: run.slug, now, trigger, board: { 1: 'ready', 2: 'waiting' } as Record<number, string>,
    runs: [run], live: new Set<string>(), locks: [], prefs: { resumeAtBoot: true },
    pidAlive: () => false,
  } as never;
}

const relaunches = (plan: { actions: { kind: string }[] }): number =>
  plan.actions.filter((action) => action.kind === 'relaunch' || action.kind === 'heal').length;

test('PP-1 a pause pressed on a parked run is recorded on the stored run, and reads paused', async () => {
  const { root, cleanup } = scratch();
  try {
    const { svc } = service(root);
    await svc.bootSettled;
    const parked = parkedRun(root);

    const answer = svc.pauseRun('alpha', PERSON);

    const stored = loadRun(root, 'alpha', parked.id, null)!;
    assert.ok(stored.pause?.requestedAt, 'the STORED run carries pause.requestedAt — the whole of #646');
    assert.ok(answer.ok, `a recorded pause answers ok — got ${JSON.stringify(answer)}`);
    assert.deepEqual(answer.paused, { runId: parked.id, from: 'parked', recorded: 'stored' });
    assert.equal(stored.pause?.by, 'operator');
    assert.equal(stored.status, 'paused', 'and it reads paused');
    assert.equal(stored.stoppedBy, 'operator', 'the stop is a person’s now, not the park’s system stop');
    const line = journal(root, 'alpha', parked.id).find((entry) => entry.event === 'run.pause-requested');
    assert.ok(line, 'run.pause-requested is on the run’s journal');
    assert.equal(line!.data.stored, true);
    assert.equal(line!.data.from, 'parked');

    // A second press is not a second decision, and is not refused either.
    const again = svc.pauseRun('alpha', PERSON);
    assert.ok(again.ok);
    assert.equal(again.paused.recorded, 'already');
    assert.equal(journal(root, 'alpha', parked.id).filter((entry) => entry.event === 'run.pause-requested').length, 1);
  } finally { cleanup(); }
});

test('PP-2 converge over a paused parked run relaunches nothing across an hour of passes', async () => {
  const { root, cleanup } = scratch();
  try {
    const { svc } = service(root);
    await svc.bootSettled;
    const parked = parkedRun(root);
    const t0 = Date.now();
    // The control: the same facts with no pause relaunch it — the report's 19:52:40Z.
    assert.equal(relaunches(planConvergence(facts(loadRun(root, 'alpha', parked.id, null)!, 'halt', t0))), 1,
      'unpaused, the board’s ready work relaunches the parked run');

    svc.pauseRun('alpha', PERSON);
    const paused = loadRun(root, 'alpha', parked.id, null)!;
    const automatic: ConvergeTrigger[] = ['boot', 'change', 'timer', 'halt'];
    let passes = 0;
    for (let at = t0; at <= t0 + 60 * 60_000; at += 5 * 60_000) {
      for (const trigger of automatic) {
        const plan = planConvergence(facts(paused, trigger, at));
        assert.equal(relaunches(plan), 0, `${trigger} at +${Math.round((at - t0) / 60_000)} min: ${JSON.stringify(plan.actions)}`);
        passes++;
      }
    }
    assert.equal(passes, 13 * 4);

    // The pause is read FIRST: a later system stop written beside it does not unpin it.
    const restamped = { ...paused, stoppedBy: 'system' as const };
    assert.equal(relaunches(planConvergence(facts(restamped, 'timer', t0))), 0,
      'a stored pause outranks a stoppedBy the system wrote');
  } finally { cleanup(); }
});

test('PP-3 queued, waiting, halted and interrupted runs take the pause too — each reads paused', async () => {
  const { root, cleanup } = scratch(['queued', 'waiting', 'halted', 'interrupted']);
  try {
    const { svc } = service(root);
    await svc.bootSettled;
    const shapes: Record<string, RunState> = {};
    {
      // A queued run no loop drives — the boot hold's shape: its phase sits queued with a holder.
      const run = newRun({ slug: 'queued', root });
      run.status = 'queued';
      const record = phaseRecord(run, 1);
      record.status = 'queued';
      record.queuedAt = new Date(Date.now() - 10 * 60_000).toISOString();
      record.lockWaitSince = record.queuedAt;
      record.waitingOn = [{ slug: 'session cap', phase: null, owner: '7 of 7 lanes' }] as never;
      saveRun(run);
      shapes.queued = run;
    }
    {
      // A run asleep on a declared wait whose clock is an hour out.
      const run = newRun({ slug: 'waiting', root });
      run.status = 'waiting';
      run.waitUntil = new Date(Date.now() + 60 * 60_000).toISOString();
      run.waitReason = 'external' as never;
      const record = phaseRecord(run, 1);
      record.status = 'waiting';
      record.declared = { status: 'waiting-external', watch: ['gh:acme/app#run/42'] } as never;
      saveRun(run);
      shapes.waiting = run;
    }
    {
      const run = newRun({ slug: 'halted', root });
      run.status = 'halted';
      run.stoppedBy = 'system';
      run.halt = { at: new Date().toISOString(), kind: 'plan-lint', reason: 'the plan failed validate.sh' } as never;
      saveRun(run);
      shapes.halted = run;
    }
    {
      const run = newRun({ slug: 'interrupted', root });
      run.status = 'interrupted';
      run.stoppedBy = 'system';
      saveRun(run);
      shapes.interrupted = run;
    }
    for (const [slug, run] of Object.entries(shapes)) {
      const answer = svc.pauseRun(slug, PERSON);
      const stored = loadRun(root, slug, run.id, null)!;
      assert.ok(stored.pause?.requestedAt, `${slug}: the pause is on the stored run`);
      assert.equal(stored.status, 'paused', `${slug}: it reads paused`);
      assert.ok(answer.ok, `${slug}: ${JSON.stringify(answer)}`);
      assert.equal(answer.paused.recorded, 'stored', slug);
    }
    const queued = loadRun(root, 'queued', shapes.queued!.id, null)!;
    assert.equal(queued.phases['1']!.status, 'pending', 'a queued phase is withdrawn, as a live pause withdraws it');
    assert.equal(queued.phases['1']!.waitingOn, undefined, 'and advertises no holder');
    assert.ok(journal(root, 'queued', queued.id).some((entry) => entry.event === 'run.pause-withdrew'));
    const waiting = loadRun(root, 'waiting', shapes.waiting!.id, null)!;
    assert.equal(waiting.waitUntil, shapes.waiting!.waitUntil, 'the wait keeps its clock — Resume reads it');
    assert.equal(waiting.phases['1']!.status, 'waiting', 'and its phase keeps its wait');
  } finally { cleanup(); }
});

test('PP-4 a run that cannot take a pause is refused by name — never a 200 for nothing', async () => {
  const { root, cleanup } = scratch(['done', 'none']);
  try {
    const { svc } = service(root);
    await svc.bootSettled;
    const finished = newRun({ slug: 'done', root });
    finished.status = 'finished';
    saveRun(finished);

    const refusal = svc.pauseRun('done', PERSON);
    assert.equal(refusal.ok, false);
    assert.equal((refusal as { status: number }).status, 409);
    assert.match((refusal as { error: string }).error, /finished/);
    assert.equal(loadRun(root, 'done', finished.id, null)!.pause, null, 'nothing was written');

    const route = await call(svc, '/api/run/done/pause');
    assert.equal(route.status, 409, 'the route answers the refusal');
    assert.match(String(route.body.error), /finished, so nothing is left to pause/);

    const none = await call(svc, '/api/run/none/pause');
    assert.equal(none.status, 409, 'no run at all is a refusal too');
    assert.match(String(none.body.error), /no run/);

    // …and a parked run's press answers 200 with the run the press recorded.
    const parked = parkedRun(root, 'none');
    const recorded = await call(svc, '/api/run/none/pause');
    assert.equal(recorded.status, 200);
    assert.equal((recorded.body.run as RunState).status, 'paused');
    assert.ok((recorded.body.run as RunState).pause?.requestedAt);
    assert.deepEqual(recorded.body.paused, { runId: parked.id, from: 'parked', recorded: 'stored' });
  } finally { cleanup(); }
});

/** A runner DRIVING `state` — what `liveRunner` hands the pause for a running run. */
function liveRunner(state: RunState): InstanceType<typeof Runner> {
  const scheduler = { withdrawRun: () => 0, poll: () => {}, releaseRun: () => {} };
  const runner = new Runner({ scriptsDir: '/nonexistent', scheduler: scheduler as never, onEvent: () => {} } as never);
  (runner as unknown as { state: RunState }).state = state;
  (runner as unknown as { driving: Promise<void> }).driving = Promise.resolve();
  return runner;
}

test('PP-5 the focus rule pauses all seven of its runs — five running, two parked', async () => {
  const slugs = ['r1', 'r2', 'r3', 'r4', 'r5', 'audit-delivery-governance', 'audit-tamagui-apps'];
  const { root, cleanup } = scratch(slugs);
  try {
    const { svc } = service(root);
    await svc.bootSettled;
    const runners = (svc as unknown as { runners: Map<string, InstanceType<typeof Runner>> }).runners;
    const ids: Record<string, string> = {};
    for (const slug of slugs.slice(0, 5)) {
      const state = newRun({ slug, root });
      state.status = 'running';
      state.activePhase = 1;
      phaseRecord(state, 1).status = 'running';
      saveRun(state);
      runners.set(slug, liveRunner(state));
      ids[slug] = state.id;
    }
    for (const slug of slugs.slice(5)) ids[slug] = parkedRun(root, slug).id;

    const answers = slugs.map((slug) => ({ slug, answer: svc.pauseRun(slug, PERSON) }));

    // The records first — what the thread measured: five kept, two lost.
    for (const slug of slugs) {
      const run = runners.get(slug)?.current() ?? loadRun(root, slug, ids[slug]!, null)!;
      assert.ok(run.pause?.requestedAt, `${slug}: the pause is recorded`);
      assert.ok(['pausing', 'paused'].includes(run.status), `${slug} reads ${run.status}`);
    }
    for (const { slug, answer } of answers) assert.ok(answer.ok, `${slug} was paused: ${JSON.stringify(answer)}`);
    assert.deepEqual(answers.map(({ answer }) => answer.ok && answer.paused.recorded),
      ['live', 'live', 'live', 'live', 'live', 'stored', 'stored']);
  } finally { cleanup(); }
});

test('PP-6 a landed watch starts nothing under a stored pause', async () => {
  const { root, cleanup } = scratch();
  try {
    const { svc, started } = service(root);
    await svc.bootSettled;
    const run = newRun({ slug: 'alpha', root });
    run.status = 'waiting';
    run.waitUntil = new Date(Date.now() + 60 * 60_000).toISOString();
    const record = phaseRecord(run, 1);
    record.status = 'waiting';
    record.declared = { status: 'waiting-external', watch: ['gh:acme/app#run/42'] } as never;
    saveRun(run);
    svc.pauseRun('alpha', PERSON);

    const paused = loadRun(root, 'alpha', run.id, null)!;
    const outcome = await (svc as unknown as {
      onWatchLanded: (slug: string, state: RunState, phase: number, landed: { ref: string; state: string }) => Promise<string>;
    }).onWatchLanded('alpha', paused, 1, { ref: 'gh:acme/app#run/42', state: 'landed' });

    assert.equal(outcome, 'deferred', 'the landing waits for the person’s Resume, and is offered again');
    assert.deepEqual(started, [], 'nothing was started under the pause');
  } finally { cleanup(); }
});
