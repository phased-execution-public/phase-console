/**
 * The lane holder (one-pool phase 21, #354 #295; steady-console phase 14,
 * #469 #451 #475).
 *
 * #192 kept a wrap-up's lane — but only the wrap-up the console's notice asked
 * for, and only while its attempt settled or it was itself a candidate. Two
 * holes stayed open:
 *
 *   #354  a `partial --reason context` the notice did not ask for climbed the
 *         ladder instead, kept nothing, and phase 13 of the SAME run boarded
 *         into phase 7's sixteen uncommitted files;
 *   #295  phase 30 declared `waiting-external` on its own detached verify (a
 *         `cmd:` file probe) and its sibling phase 27 was admitted into the
 *         tree that verify was measuring.
 *
 * And then the keep read the ref's TEXT: any `cmd:` ref kept the tree — a
 * docker-socket ping held a whole run (#469) — while a job the session left
 * running, which no ref named, held nothing (#451). Since steady-console
 * phase 14 a keep stands on facts and records which: `paths`, `jobs` (the
 * reaper's record of the session) and `probed` (a file the probe names, or a
 * sibling of its stem, written inside the phase's session windows).
 *
 *   LK-1  any `partial` that leaves its own WIP uncommitted in a shared tree
 *         keeps its lane: it re-boards before the scope-intersecting sibling,
 *         `phase.lane-kept` once, spent at boarding;
 *   LK-2  a `waiting-external` on a `cmd:` probe whose stem's log the session
 *         wrote keeps the tree for its job: the sibling is held (`run.lane-held`,
 *         holder 7, `detached-verify`) and never boards while phase 7 waits —
 *         the run waits instead;
 *   LK-3  a wait on somebody else's clock (`gh:`) with nothing uncommitted
 *         keeps nothing — the sibling boards as before;
 *   LK-4  a lane in a worktree of its own keeps nothing: no sibling boards
 *         into it;
 *   LK-5  (#469) a wait whose only ref probes the machine (a docker socket),
 *         over a clean tree and no live job, keeps nothing: the same-scope
 *         sibling and a hinted one on a disjoint scope both board, and the run
 *         reads `waiting` only once no candidate is left;
 *   LK-6  (#451 #475) a session that leaves a detached child alive (recorded by
 *         the reaper) holds its sibling out of the tree — `run.lane-held
 *         {reason: 'live-job', jobs}`, serial behind it, never undriven — until
 *         the child exits (`phase.lane-unkept {by: 'console', why:
 *         'job-ended'}`), then the sibling boards; the phase's own resume
 *         boards, and its prompt names the child's pid and command;
 *   LK-7  (#475) the same keep, its job still running, let go by a person —
 *         `Runner.unkeep`, the lane verb `unkeep`: `phase.lane-unkept {by}`
 *         once, the run's in-loop wait ends at once, the sibling boards while
 *         the job runs on, and phase 7 waits on its own clock as before.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { Runner } = await import('../server/runner/runner.ts');
const { Scheduler } = await import('../server/runner/scheduler.ts');
const { SessionReaper } = await import('../server/runner/reap.ts');
const { newRun, phaseRecord, saveRun } = await import('../server/runner/state.ts');
type RunState = import('../server/runner/state.ts').RunState;
type ProcessRow = import('../server/pid.ts').ProcessRow;

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

function gitIn(root: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, encoding: 'utf8' }).trim();
}

function scratch(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  TRASH.push(dir);
  return dir;
}

type Outcome =
  | { kind: 'partial'; reason?: string; wip?: boolean }
  | { kind: 'wait'; watch: string; wip: boolean; writes?: string };

type Ctx = { root: string; session: number; prompt: string };

/**
 * Two phases of `demo` in ONE git tree, both scoped to `trade`: phase 7 sits
 * in progress with a hint (it boards first), phase 13 is graph-ready — and,
 * with `disjoint`, phase 20 on `web`, hinted. Phase 7's sessions declare
 * `outcomes` in turn (a file `writes` names is written during the session; a
 * `beforeEnd` hook runs too), and every other session marks its phase done.
 */
async function race(outcomes: Outcome[], opts: {
  disjoint?: boolean;
  reaper?: InstanceType<typeof SessionReaper>;
  beforeEnd?: (ctx: Ctx) => Promise<void> | void;
  onJournal?: (name: string, phase: number, data: Record<string, unknown>, runner: InstanceType<typeof Runner>) => void;
} = {}) {
  const root = scratch('pc-lk-');
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, 'ledger.py'), 'the base\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.board\n');
  const board = (done: number[]) => {
    const open = [7, 13, ...(opts.disjoint ? [20] : [])].filter((p) => !done.includes(p));
    const progress = [7, 20].filter((p) => open.includes(p));
    writeFileSync(join(root, '.board'), [
      `done: ${done.join(',')}`, `in-progress: ${progress.join(',')}`, 'stuck: ',
      `ready: ${open.includes(13) ? '13' : ''}`, 'waiting: ',
    ].join('\n') + '\n');
  };
  board([]);
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/bin/bash
case "$2" in
  --memory-block) cat "${root}/.board" ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scripts, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scripts, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  gitIn(root, ['init', '-q']);
  gitIn(root, ['add', '-A']);
  gitIn(root, ['commit', '-q', '-m', 'base']);

  const done: number[] = [];
  const spawned: number[] = [];
  const prompts: { phase: number; prompt: string }[] = [];
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const scheduler = new Scheduler({ max: 4, locks: () => [] });
  const spawn = async (req: { prompt: string; env?: Record<string, string> }) => {
    const phase = Number(req.env?.PE_PHASE ?? /BOOT phase (\d+)/.exec(req.prompt)?.[1] ?? 0);
    spawned.push(phase);
    prompts.push({ phase, prompt: req.prompt });
    const session = spawned.filter((p) => p === 7).length;
    const outcome = phase === 7 ? outcomes[session - 1] : undefined;
    if (outcome) {
      const wip = outcome.kind === 'partial' ? outcome.wip !== false : outcome.wip;
      if (wip) writeFileSync(join(root, 'ledger.py'), 'half of the ledger rewrite (replay_prompt still red)\n');
      if (outcome.kind === 'wait' && outcome.writes) writeFileSync(outcome.writes, 'the detached verify, under way\n');
      await opts.beforeEnd?.({ root, session, prompt: req.prompt });
      const file = req.env?.PE_OUTCOME_FILE;
      assert.ok(file, 'the session was handed its outcome file');
      mkdirSync(dirname(file!), { recursive: true });
      const declared = outcome.kind === 'partial'
        ? { status: 'partial', reason: outcome.reason ?? 'context' }
        : { status: 'waiting-external', reason: 'the detached verify', watch: [outcome.watch], resume_after: new Date(Date.now() + 3_600_000).toISOString() };
      writeFileSync(file!, JSON.stringify({ version: 1, slug: 'demo', phase: 7, ...declared, written_at: new Date().toISOString(), session_id: 'sid-7a' }));
      return { signal: { subtype: 'success' as const, code: 0, text: 'handed off' }, sessionId: 'sid-7a', costUsd: 0, turns: 1, resultText: 'handed off', durationMs: 1, argv: [] };
    }
    done.push(phase);
    board(done);
    return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: `sid-${phase}-${spawned.length}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
  };
  /** The console's own wake at the lane's teardown, every time — #192's window. */
  class Console extends Runner {
    protected override noteLaneFreed(phase: number, scope: readonly string[]): void {
      super.noteLaneFreed(phase, scope);
      (this as unknown as { wake: { resolve(): void } }).wake.resolve();
    }
  }
  const runner = new Console({
    scriptsDir: scripts,
    spawn,
    scheduler,
    phaseScope: (_slug: string, phase: number) => (phase === 20 ? ['web'] : ['trade']),
    verificationText: () => '- `true`',
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
    ...(opts.reaper ? { reaper: opts.reaper, jobCheckMs: 20 } : {}),
    onEvent: (event: string, data: Record<string, unknown>) => {
      events.push({ event, data });
      if (event === 'run:journal') opts.onJournal?.(String(data.event), Number(data.phase), (data.data ?? {}) as Record<string, unknown>, runner);
    },
  } as never);
  const stored: RunState = newRun({ slug: 'demo', root, autonomy: 'keep-going', autoRecover: true } as never);
  stored.status = 'parked';
  const hint = (ago: number) => ({ situation: 'work-in-progress', rung: 'reboard-resume-brief', brief: 'resume', at: new Date(Date.now() - ago).toISOString(), by: 'console' });
  Object.assign(phaseRecord(stored, 7), { status: 'pending', attempts: 1, boardingHint: hint(60_000) });
  if (opts.disjoint) Object.assign(phaseRecord(stored, 20), { status: 'pending', attempts: 1, boardingHint: hint(30_000) });
  saveRun(stored);
  let status: string | undefined;
  try {
    await runner.start({ slug: 'demo', root, resumeRunId: stored.id, maxParallel: 2 } as never);
    await runner.wait();
    status = runner.current()?.status;
  } finally {
    scheduler.close();
    runner.stop?.();
    opts.reaper?.stop();
  }
  const journalled = (name: string): (Record<string, unknown> & { phase: number })[] => events
    .filter((e) => e.event === 'run:journal' && e.data.event === name)
    .map((e) => ({ ...((e.data.data ?? {}) as Record<string, unknown>), phase: e.data.phase as number }));
  return { spawned, prompts, journalled, state: runner.current()!, status };
}

test('LK-1 (#354): a context `partial` the wrap-up notice did not ask for keeps its lane over its uncommitted WIP', async () => {
  const { spawned, journalled, state } = await race([{ kind: 'partial' }]);
  const kept = journalled('phase.lane-kept');
  assert.equal(kept.length, 1, `the partial kept its lane, once: ${JSON.stringify(kept)}`);
  assert.equal(kept[0]!.phase, 7);
  assert.equal(kept[0]!.reason, 'context');
  assert.equal(kept[0]!.paths, 1, 'the one uncommitted file is its own');
  assert.deepEqual(spawned.slice(0, 2), [7, 7], `phase 7 re-boards before phase 13 touches its tree: ${JSON.stringify(spawned)}`);
  assert.ok(journalled('phase.serial-behind').filter((line) => line.phase === 7).length === 0, 'the partial is never behind its sibling');
  assert.equal(state.phases['7']!.keepsLane, undefined, 'spent at boarding');
  assert.equal(state.phases['7']!.status, 'done');
});

test('LK-2 (#295): a wait on the session\'s own detached verify keeps its tree — the sibling is held, the run waits', async () => {
  // The verify's directory: the session's job writes `vl.log` there, and the
  // probe asks for `vl.rc` beside it — the stem's sibling, written inside the
  // session's window (#469: a fact, not the ref's text).
  const dir = scratch('pc-lk-vl-');
  const watch = `cmd:test -f ${dir}/vl.rc`;
  const { spawned, journalled, state } = await race([{ kind: 'wait', watch, wip: false, writes: join(dir, 'vl.log') }]);
  const kept = journalled('phase.lane-kept');
  assert.equal(kept.length, 1, `the wait kept its lane: ${JSON.stringify(kept)}`);
  assert.equal(kept[0]!.reason, 'detached-verify');
  assert.equal(kept[0]!.paths, 0);
  assert.equal(kept[0]!.watch, watch);
  assert.deepEqual(kept[0]!.probed, [join(dir, 'vl.log')], 'the fact it stands on: the job\'s log, written in the session\'s window');
  assert.deepEqual(spawned, [7], `phase 13 never boards into the tree under test: ${JSON.stringify(spawned)}`);
  const held = journalled('run.lane-held');
  assert.equal(held.length, 1, `held once: ${JSON.stringify(held)}`);
  assert.equal(held[0]!.phase, 13);
  assert.equal(held[0]!.holder, 7);
  assert.equal(held[0]!.reason, 'detached-verify');
  assert.equal(state.phases['7']!.status, 'waiting');
  assert.ok(state.phases['7']!.keepsLane, 'kept until it boards again');
  assert.notEqual(state.phases['13']!.status, 'running');
  assert.equal(state.phases['13']!.serialBehind, 7, 'the held sibling is serial behind its holder (#475)');
  assert.deepEqual(journalled('phase.undriven').filter((line) => line.phase === 13), [], 'a held sibling is driven by its holder (#475)');
});

test('LK-3: a wait on somebody else\'s clock with nothing uncommitted keeps nothing — the sibling boards', async () => {
  const { spawned, journalled } = await race([{ kind: 'wait', watch: 'gh:acme/app#run/42', wip: false }]);
  assert.deepEqual(journalled('phase.lane-kept'), [], 'nothing of phase 7 is in the tree');
  assert.deepEqual(journalled('run.lane-held'), []);
  assert.ok(spawned.includes(13), `the sibling boards: ${JSON.stringify(spawned)}`);
});

test('LK-4: a lane in a worktree of its own keeps nothing', async () => {
  const runner = new Runner({ scriptsDir: '/nonexistent', spawn: async () => { throw new Error('no spawn'); }, verificationText: () => '' } as never);
  const handle = runner as never as Record<string, unknown>;
  const state = newRun({ slug: 'demo', root: tmpdir() } as never);
  handle.state = state;
  handle.record = () => {};
  (handle.lanes as Map<number, unknown>).set(7, { phase: 7, worktree: { dir: '/elsewhere' } });
  const record = phaseRecord(state, 7);
  const keep = handle.keepLaneIfOwed as (phase: number, record: unknown, reason: string, at?: string, watch?: string[]) => Promise<boolean>;
  assert.equal(await keep.call(runner, 7, record, 'waiting-external', undefined, ['cmd:test -f /tmp/x']), false);
  assert.equal(record.keepsLane, undefined);
});

test('LK-5 (#469): a wait that probes the machine — a docker socket — keeps nothing: both siblings board, and the run waits only once nothing is left', async () => {
  const watch = 'cmd:/usr/bin/curl -sf --max-time 8 --unix-socket /var/run/docker.sock http://localhost/_ping';
  const { spawned, journalled, state, status } = await race([{ kind: 'wait', watch, wip: false }], { disjoint: true });
  assert.deepEqual(journalled('phase.lane-kept'), [], 'a socket and a URL name nothing the session wrote or started');
  assert.deepEqual(journalled('run.lane-held'), [], 'nothing holds the tree');
  assert.ok(spawned.includes(13), `the ready sibling on the same scope boards: ${JSON.stringify(spawned)}`);
  assert.ok(spawned.includes(20), `the hinted sibling on a disjoint scope boards: ${JSON.stringify(spawned)}`);
  assert.equal(state.phases['13']!.status, 'done');
  assert.equal(state.phases['20']!.status, 'done');
  assert.equal(state.phases['7']!.status, 'waiting');
  assert.equal(status, 'waiting', 'the run waits once no candidate is left to hand to a lane');
});

test('LK-6 (#451 #475): a live job of the session holds the sibling until it exits — then the keep goes and the sibling boards; the resume is told the job', async () => {
  const LEADER = 990_001;
  const CHILD = 990_002;
  const childStart = Date.now() - 5_000;
  const command = 'sleep 600 # the detached build of phase 7';
  let alive = true;
  let skew = 0;
  const table = (): ProcessRow[] => (alive ? [{ pid: CHILD, ppid: 1, pgid: CHILD, startedMs: childStart, command }] : []);
  const reaper = new SessionReaper({ table: async () => table(), now: () => Date.now() + skew, end: async () => 'ended' });
  const dir = scratch('pc-lk-job-');
  const { spawned, prompts, journalled, state } = await race([
    { kind: 'partial', reason: 'other', wip: false },
    { kind: 'wait', watch: `cmd:test -f ${dir}/build.rc`, wip: false },
  ], {
    reaper,
    beforeEnd: async ({ session }) => {
      if (session !== 1) return;
      // The session starts a detached child the reaper records while it
      // lives; the leader exits, and the child is orphaned, still running.
      reaper.begin(LEADER, { sessionId: 'sid-7a', slug: 'demo', phase: 7 });
      await reaper.observe([
        { pid: LEADER, ppid: process.pid, pgid: LEADER, startedMs: Date.now() - 1_000, command: 'claude -p' },
        { pid: CHILD, ppid: LEADER, pgid: CHILD, startedMs: childStart, command },
      ]);
      await reaper.ended(LEADER);
    },
    onJournal: (name, phase) => {
      // The child exits a moment after the sibling is held behind it; the
      // table is read afresh past the reaper's sample window.
      if (name === 'run.lane-held' && phase === 13) setTimeout(() => { alive = false; skew += 60_000; }, 80);
    },
  });
  const kept = journalled('phase.lane-kept');
  assert.equal(kept.length, 2, `the partial kept the lane, and so did the wait: ${JSON.stringify(kept)}`);
  assert.deepEqual((kept[0]!.jobs as { pid: number }[]).map((job) => job.pid), [CHILD], 'the partial kept it on the child it left running');
  assert.equal(kept[0]!.paths, 0, 'nothing of it is uncommitted: the job alone holds the tree');
  assert.deepEqual(spawned.slice(0, 2), [7, 7], `phase 7's own resume boards first: ${JSON.stringify(spawned)}`);
  const resume = prompts.filter((p) => p.phase === 7)[1]!.prompt;
  assert.match(resume, new RegExp(`pid ${CHILD}`), 'the resume is told the job\'s pid');
  assert.ok(resume.includes(command), 'and its command');
  const held = journalled('run.lane-held').filter((line) => line.phase === 13);
  assert.equal(held.length, 1, `the sibling was held once: ${JSON.stringify(held)}`);
  assert.equal(held[0]!.holder, 7);
  assert.equal(held[0]!.reason, 'live-job');
  assert.deepEqual((held[0]!.jobs as { pid: number; command: string }[]).map((job) => [job.pid, job.command]), [[CHILD, command]]);
  assert.ok(journalled('phase.serial-behind').some((line) => line.phase === 13 && line.behind === 7), 'serial behind its holder');
  assert.deepEqual(journalled('phase.undriven').filter((line) => line.phase === 13), [], 'never undriven while held');
  const unkept = journalled('phase.lane-unkept');
  assert.equal(unkept.length, 1, `the keep went with the job: ${JSON.stringify(unkept)}`);
  assert.equal(unkept[0]!.by, 'console');
  assert.equal(unkept[0]!.why, 'job-ended');
  assert.equal(unkept[0]!.phase, 7);
  assert.ok(spawned.includes(13), `the sibling boards once the job ended: ${JSON.stringify(spawned)}`);
  assert.equal(state.phases['13']!.status, 'done');
  assert.equal(state.phases['7']!.status, 'waiting', 'phase 7 still waits on its own clock');
  assert.equal(state.phases['7']!.keepsLane, undefined);
});

test('LK-7 (#475): a person lets the job\'s keep go — the sibling boards while the job runs on, and the phase waits on as before', async () => {
  const LEADER = 990_011;
  const CHILD = 990_012;
  const childStart = Date.now() - 5_000;
  const command = 'sleep 600 # the job a person released';
  const table = (): ProcessRow[] => [{ pid: CHILD, ppid: 1, pgid: CHILD, startedMs: childStart, command }];
  const reaper = new SessionReaper({ table: async () => table(), now: () => Date.now(), end: async () => 'ended' });
  const dir = scratch('pc-lk-unkeep-');
  let pressed: unknown = null;
  const { spawned, journalled, state } = await race([
    { kind: 'partial', reason: 'other', wip: false },
    { kind: 'wait', watch: `cmd:test -f ${dir}/build.rc`, wip: false },
  ], {
    reaper,
    beforeEnd: async ({ session }) => {
      if (session !== 1) return;
      reaper.begin(LEADER, { sessionId: 'sid-7a', slug: 'demo', phase: 7 });
      await reaper.observe([
        { pid: LEADER, ppid: process.pid, pgid: LEADER, startedMs: Date.now() - 1_000, command: 'claude -p' },
        { pid: CHILD, ppid: LEADER, pgid: CHILD, startedMs: childStart, command },
      ]);
      await reaper.ended(LEADER);
    },
    onJournal: (name, phase, _data, runner) => {
      if (name !== 'run.lane-held' || phase !== 13 || pressed) return;
      pressed = 'pressing';
      setTimeout(() => {
        pressed = runner.unkeep(7, { by: 'operator', via: 'console', origin: 'test', remoteUser: null, reason: 'the build is mine to watch' } as never);
      }, 40);
    },
  });
  assert.deepEqual((pressed as { ok?: boolean })?.ok, true, `the press let the keep go: ${JSON.stringify(pressed)}`);
  const unkept = journalled('phase.lane-unkept');
  assert.equal(unkept.length, 1, `one release, the person's: ${JSON.stringify(unkept)}`);
  assert.equal(unkept[0]!.by, 'operator');
  assert.equal(unkept[0]!.why, 'the build is mine to watch', 'their words ride as why');
  assert.equal(unkept[0]!.reason, 'detached-verify', 'the keep as it stood');
  assert.deepEqual((unkept[0]!.jobs as { pid: number }[]).map((job) => job.pid), [CHILD]);
  assert.ok(spawned.includes(13), `the sibling boards while the job runs on: ${JSON.stringify(spawned)}`);
  assert.equal(state.phases['13']!.status, 'done');
  assert.equal(state.phases['7']!.status, 'waiting', 'phase 7 still waits on its own clock');
  assert.equal(state.phases['7']!.keepsLane, undefined);
});
