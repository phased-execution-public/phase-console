/**
 * A phase stopped during its pre-boot baseline really stops (steady-console
 * phase 16, #528).
 *
 * Hub run `dependabot-estate-2026-11b` / `e336e5bca960`, 2026-11-02: phase 1
 * was measuring its 92-line pre-boot baseline when a person pressed
 * `POST /api/run/<slug>/stop {phase: 1}`. The answer was 200 and
 * `phase.stop-requested {pid: null}`, and nothing stopped: the baseline moved
 * on to line 9 of 92, the lane stayed live and its grant kept another run's
 * phases queued, until the whole-run stop ended it. `stopPhase` set
 * `lane.stopped`, which only `attempt` reads — after the baseline's last line.
 *
 * SB-1  inside a command: the child ends within `SIGTERM_GRACE_MS`, no further
 *       line starts, the phase settles `interrupted` with `phase.stopped
 *       {before: 'baseline'}`, its lock and grant go back (the phase queued
 *       behind it boards), `record.baseline` stays unset, the run drives on
 * SB-2  inside its `Setup:` — the same
 * SB-3  waiting for a heavy-job seat — the same, and the line never runs
 * SB-4  a stop of a phase whose baseline runs BESIDE its session ends that
 *       baseline too
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import { Scheduler } from '../server/runner/scheduler.ts';
import { SIGTERM_GRACE_MS } from '../server/runner/runner-core.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { pidAlive } from '../server/pid.ts';
import { unattributedActor } from '../server/actor.ts';

const TRASH: string[] = [];
process.on('exit', () => {
  for (const dir of TRASH) rmSync(dir, { recursive: true, force: true });
});

const PERSON = { by: 'operator', via: 'api', origin: '127.0.0.1', remoteUser: null } as const;

/**
 * A plan of two phases on one scope, under a scheduler that runs ONE session
 * at a time: phase 2 is queued behind phase 1's grant until phase 1 lets it go.
 * Not a git repository unless `git` is asked for — git will not export a
 * checkout of it, so the baseline is measured BEFORE boarding, in place.
 */
function harness(opts: { git?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pc-stop-baseline-'));
  TRASH.push(root);
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  // A command that names its own process and then waits: `exec` keeps the pid.
  // Absolute paths: a baseline beside the session runs in an exported checkout.
  writeFileSync(join(root, 'slow.sh'), `echo $$ > "${root}/slow.pid"\nexec sleep 60\n`);
  writeFileSync(join(root, 'second.sh'), `touch "${root}/second.ran"\n`);
  writeFileSync(join(scriptsDir, 'phase-graph.sh'), `#!/bin/bash
S="${root}"
case "$2" in
  --memory-block)
    if [ -f "$S/.done-2" ]; then echo "done: 2"; echo "ready: 1"; else echo "done: "; echo "ready: 1,2"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
  --repos) echo app ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'phase-lock.sh'), `#!/bin/bash\necho "$@" >> "${root}/lock.log"\necho free\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  if (opts.git) {
    writeFileSync(join(root, '.gitignore'), 'scripts/\n.done-*\n*.pid\n*.ran\nlock.log\n');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
  }
  return { root, scriptsDir };
}

async function until(what: string, check: () => boolean, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

const journal = (root: string, runId: string) => (existsSync(journalFile(root, 'demo', runId))
  ? readFileSync(journalFile(root, 'demo', runId), 'utf8').split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { event: string; phase?: number; data?: Record<string, unknown> })
  : []);

type Scenario = {
  verification: string;
  setup?: string;
  git?: boolean;
  /** Seats every heavy-job slot before the run starts, so a heavy baseline line queues. */
  seatsTaken?: boolean;
  /** What says the baseline is where the stop should land. */
  ready: (h: { root: string }, runner: Runner, spawned: readonly number[]) => boolean;
};

async function stopDuringBaseline(scenario: Scenario) {
  const h = harness({ git: scenario.git });
  const scheduler = new Scheduler({
    max: 1, locks: () => [],
    load: () => ({ avg5: 0, cores: 1, factor: 1.5, busy: 0 }), heavyPollMs: 10,
  } as never);
  const seats: { release: () => void }[] = [];
  if (scenario.seatsTaken) {
    for (let n = 0; n < scheduler.heavyBudget(); n += 1) {
      seats.push(await scheduler.heavyJob({ slug: 'other', phase: 1, runId: `run-other-${n}`, purpose: 'verify', command: 'npm test' } as never));
    }
  }
  const spawned: number[] = [];
  let runner!: Runner;
  runner = new Runner({
    scriptsDir: h.scriptsDir,
    scheduler,
    verifyBaseline: () => true,
    verificationText: (_slug: string, phase: number) => (phase === 1 ? scenario.verification : '- `true`'),
    ...(scenario.setup ? { setupText: (_slug: string, phase: number) => (phase === 1 ? scenario.setup : '') } : {}),
    spawn: async (args: unknown) => {
      const phase = Number(/BOOT phase (\d+)/.exec(JSON.stringify(args))?.[1] ?? 0);
      spawned.push(phase);
      if (phase === 1 && scenario.git) {
        // The session works while its baseline measures beside it, until the stop.
        await until('the phase 1 stop', () => spawned.includes(-1), 60_000).catch(() => {});
      }
      if (phase === 2) writeFileSync(join(h.root, '.done-2'), '');
      return {
        signal: { subtype: 'success' as const, code: 0, text: 'done' },
        sessionId: `sid-${phase}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
      };
    },
  } as never);
  const state = await runner.start({
    slug: 'demo', root: h.root, autonomy: 'keep-going', actor: unattributedActor('stop-during-baseline'),
  });
  try {
    await until('the baseline to be where the stop lands', () => scenario.ready(h, runner, spawned));
    const pid = existsSync(join(h.root, 'slow.pid')) ? Number(readFileSync(join(h.root, 'slow.pid'), 'utf8')) : null;
    const pressed = Date.now();
    const out = runner.stopPhase(1, PERSON as never);
    spawned.push(-1);
    assert.deepEqual(out, { ok: true });
    if (pid) {
      await until('the baseline child to end', () => !pidAlive(pid), SIGTERM_GRACE_MS + 5_000);
      assert.ok(Date.now() - pressed <= SIGTERM_GRACE_MS, `the child outlived the stop by ${Date.now() - pressed} ms`);
    }
    // The settle is read from its durable record, not from the phase's status: `settleStoppedLane` sets
    // `interrupted` and writes `phase.stopped` in one synchronous block, so the journal line proves the settle
    // whenever the poll gets its turn. The status is durable only where nothing boards the phase again. On a
    // git root a stopped phase with no handoff, a clean tree and no commits reads `never-started`, and the
    // run's ladder boards it afresh within ~50 ms (filed from steady-console phase 30), so a 25 ms poll for
    // `interrupted` sees it by luck — #732's SB-4, red in 17 of 48 copies beside 48 busy processes. A root
    // with no git gives the ladder no evidence to read: there the status stays, and is asserted.
    const stoppedLines = () => journal(h.root, state.id).filter((line) => line.event === 'phase.stopped' && line.phase === 1);
    await until('phase 1 to settle', () => stoppedLines().length > 0, SIGTERM_GRACE_MS + 10_000);
    if (!scenario.git) {
      assert.equal(runner.current()?.phases['1']?.status, 'interrupted', 'a stopped phase stays interrupted where nothing boards it again');
    }
    const record = runner.current()!.phases['1']!;
    assert.equal(record.baseline, undefined, 'a cut baseline learned nothing, so the next boarding measures again');
    assert.equal(existsSync(join(h.root, 'second.ran')), false, 'a line after the stop was started');
    if (!scenario.git) {
      // The grant went back: the phase queued behind it boards, and the run drives it.
      await until('phase 2 to board behind it', () => spawned.includes(2), 30_000).catch((error: Error) => {
        throw new Error(`${error.message}: ${journal(h.root, state.id).map((line) => `${line.event}${line.phase ? `@${line.phase}` : ''}`).join(' ')}`);
      });
      assert.equal(spawned.includes(1), false, 'phase 1 reached its session after the stop');
      const lock = readFileSync(join(h.root, 'lock.log'), 'utf8');
      assert.match(lock, /release 1\b/, `phase 1's lock was never released: ${lock}`);
    }
    const stopped = stoppedLines();
    assert.equal(stopped.length, 1, 'one phase.stopped line');
    // Beside a session, the stop met the session: the lane settles as any per-lane stop does.
    assert.equal(stopped[0]!.data?.before, scenario.git ? undefined : 'baseline');
    return { h, runner, state, spawned };
  } finally {
    for (const seat of seats) seat.release();
    await runner.stop().catch(() => {});
    await runner.wait().catch(() => {});
  }
}

test('SB-1: a stop while a pre-boot baseline command runs ends its child, starts no further line, settles the phase interrupted and frees its grant and lock (#528)', async () => {
  await stopDuringBaseline({
    verification: '- `bash slow.sh`\n- `bash second.sh`',
    ready: (h) => existsSync(join(h.root, 'slow.pid')),
  });
});

test('SB-2: a stop inside the phase\'s Setup: preamble does the same (#528)', async () => {
  await stopDuringBaseline({
    setup: '- `bash slow.sh`',
    verification: '- `bash second.sh`',
    ready: (h) => existsSync(join(h.root, 'slow.pid')),
  });
});

test('SB-3: a stop while a heavy baseline line waits for its seat does the same, and the line never runs (#528)', async () => {
  const { h, state } = await stopDuringBaseline({
    seatsTaken: true,
    verification: '- `npm test`',
    ready: (h, runner) => journal(h.root, runner.current()!.id).some((line) => line.event === 'phase.verify-queued'),
  });
  assert.equal(journal(h.root, state.id).some((line) => line.event === 'phase.verify-dequeued'), false, 'the line took a seat after the stop');
});

test('SB-4: a stop of a phase whose baseline runs beside its session ends that baseline too (#528)', async () => {
  await stopDuringBaseline({
    git: true,
    verification: '- `bash slow.sh`\n- `bash second.sh`',
    // The session is working and its baseline measures beside it.
    ready: (h, _runner, spawned) => existsSync(join(h.root, 'slow.pid')) && spawned.includes(1),
  });
});
