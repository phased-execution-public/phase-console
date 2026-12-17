/**
 * A session that outlives its word (steady-console phase 15, #503).
 *
 * The CLI waits for an in-turn background shell before it exits. A session
 * that recorded its outcome and ended its turn while one still ran had its
 * input closed and then sat — the lane, the grant and the usage brake's seat
 * held by a process with nothing left to say, until the shell ended or the
 * background ceiling cut it. The spawn now resolves `LINGER_GRACE_MS` after the
 * close with `SpawnOutcome.lingering`; the attempt settles on the facts and the
 * reaper owns the leader (`SessionReaper.linger`).
 *
 *   LG-1  through the runner, on the real grace: a session that declared
 *         `waiting-external` and whose input closed while its background Bash
 *         runs settles within `LINGER_GRACE_MS` + 5 s — `phase.session-lingered
 *         {pid, tasks}`, the phase parked `waiting`, its usage-brake seat freed
 *         (another run's phase queued behind the brake is admitted), the run's
 *         `child` cleared and `record.lingering` naming the pid, the leader still
 *         alive. When the phase boards again the leader is ended FIRST
 *         (`phase.session-lingered {ended: boarding}`), before anything spawns;
 *   LG-2  no outcome recorded: no linger — the spawn waits for the exit, as before;
 *   LG-3  the lingering outcome itself: the leader's pid, its open tasks, the
 *         ceiling; the reaper ends it on the runner's word.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { Runner } = await import('../server/runner/runner.ts');
const { spawnClaude, LINGER_GRACE_MS } = await import('../server/runner/spawn.ts');
const { sessionReaper } = await import('../server/runner/reap.ts');
const { Scheduler } = await import('../server/runner/scheduler.ts');
const { loadRun } = await import('../server/runner/state.ts');
import type { SpawnOutcome, SpawnRequest, StreamEvent } from '../server/runner/spawn.ts';
import type { VerifySummary } from '../server/runner/state.ts';

const TRASH: string[] = [];
const PIDS: number[] = [];
process.on('exit', () => {
  for (const pid of PIDS) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const dir of TRASH) rmSync(dir, { recursive: true, force: true });
});

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(what: string, ok: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

const WATCH = 'gh:acme/app#run/503';

/**
 * A `claude` whose first turn starts an in-turn background Bash — a real
 * `sleep PC_BG_SECONDS` below it, announced as the CLI announces one
 * (`task_started`, `local_bash`) — records `waiting-external` when `PC_OUTCOME`
 * is set, and ends the turn with `queued_turn_count: 0`. Like the CLI, it does
 * not exit at the end of its input while that shell runs. A later boarding's
 * lines are answered at once, so a resumed stub never waits.
 */
const STUB = `#!/usr/bin/env node
'use strict';
const fs = require('fs');
const { spawn } = require('child_process');
const sid = process.env.PE_SESSION_ID || '50350350-0000-0000-0000-000000000503';
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
say({ type: 'system', subtype: 'init', session_id: sid, model: 'stub-1', tools: [] });
let buffer = '';
let lines = 0;
let bg = null;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    lines += 1;
    if (lines !== 1) continue;
    say({ type: 'assistant', session_id: sid, message: { id: 'msg_1', role: 'assistant', content: [
      { type: 'tool_use', id: 'toolu_bg', name: 'Bash', input: { command: 'sleep', description: 'build the image', run_in_background: true } }] } });
    bg = spawn('sleep', [process.env.PC_BG_SECONDS || '120'], { stdio: 'ignore' });
    if (process.env.PC_BG_PID) fs.writeFileSync(process.env.PC_BG_PID, String(bg.pid));
    say({ type: 'system', subtype: 'task_started', task_id: 'task-bg', task_type: 'local_bash', tool_use_id: 'toolu_bg', description: 'build the image', session_id: sid });
    say({ type: 'user', session_id: sid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'Command running in background with ID: task-bg' }] } });
    if (process.env.PC_OUTCOME && process.env.PE_OUTCOME_FILE) {
      const file = process.env.PE_OUTCOME_FILE;
      fs.writeFileSync(file + '.tmp', JSON.stringify({
        version: 1, slug: 'demo', phase: 1, status: 'waiting-external', reason: 'the image build',
        watch: process.env.PC_WATCH ? [process.env.PC_WATCH] : [],
        resume_after: new Date(Date.now() + Number(process.env.PC_WINDOW_MS || 1800000)).toISOString(),
        written_at: new Date().toISOString(), session_id: sid,
      }));
      fs.renameSync(file + '.tmp', file);
    }
    setTimeout(() => {
      say({ type: 'assistant', session_id: sid, message: { id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: 'Parked on the image build.' }] } });
      say({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', num_turns: 2, total_cost_usd: 0.01,
            queued_turn_count: 0, session_id: sid, result: 'parked' });
    }, 700);
  }
});
process.stdin.on('end', () => {
  // The CLI waits for its in-turn background shells before it exits.
  if (bg && bg.exitCode === null && bg.signalCode === null) bg.on('exit', () => process.exit(0));
  else process.exit(0);
});
setInterval(() => {}, 1000);
`;

function stubCli(): { dir: string; bgPidFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pc-linger-cli-'));
  TRASH.push(dir);
  writeFileSync(join(dir, 'claude'), STUB, 'utf8');
  chmodSync(join(dir, 'claude'), 0o755);
  return { dir, bgPidFile: join(dir, 'bg.pid') };
}

const withStub = (dir: string, env: NodeJS.ProcessEnv | undefined, extra: Record<string, string>): NodeJS.ProcessEnv => ({
  ...process.env, ...env, ...extra, PATH: `${dir}:${env?.PATH ?? process.env.PATH ?? ''}`,
});

/* ------------------------------------------------------------------ *
 * LG-2 / LG-3 — the spawn door alone, on a short grace
 * ------------------------------------------------------------------ */

async function spawnAlone(opts: { outcome: boolean; bgSeconds: number }) {
  const cli = stubCli();
  const outcomeFile = join(cli.dir, 'outcome.json');
  const events: StreamEvent[] = [];
  let leader = 0;
  const started = Date.now();
  const outcome: SpawnOutcome = await spawnClaude({
    prompt: 'BOOT phase 1 of demo',
    cwd: cli.dir,
    env: withStub(cli.dir, undefined, {
      PE_OUTCOME_FILE: outcomeFile, PC_WATCH: WATCH, PC_BG_PID: cli.bgPidFile, PC_BG_SECONDS: String(opts.bgSeconds),
      ...(opts.outcome ? { PC_OUTCOME: '1' } : {}),
    }),
    lingerGraceMs: 300,
    bgWaitCeilingMs: 60_000,
    onPid: (pid) => { leader = pid; PIDS.push(pid); },
    onEvent: (event) => events.push(event),
  });
  const bgPid = existsSync(cli.bgPidFile) ? Number(readFileSync(cli.bgPidFile, 'utf8')) : 0;
  if (bgPid) PIDS.push(bgPid);
  return { outcome, events, leader, bgPid, ms: Date.now() - started };
}

test('LG-2: a session that recorded no outcome does not linger — the spawn waits for its exit, as before (#503)', async () => {
  const { outcome, events, ms } = await spawnAlone({ outcome: false, bgSeconds: 2 });
  assert.deepEqual(events.filter((e) => e.kind === 'input-closed').map((e) => (e as { cause: string }).cause), ['turn-end']);
  assert.equal(outcome.lingering, undefined, 'nothing recorded: the session may still have something to say');
  assert.ok(ms >= 2_000, `resolved at the exit, ${ms} ms after the start`);
});

test('LG-3: a session that recorded its outcome and outlives its close by the grace resolves lingering — its pid, its open task, its ceiling — and the reaper ends it on the runner\'s word (#503)', async () => {
  const { outcome, leader, bgPid, ms } = await spawnAlone({ outcome: true, bgSeconds: 120 });
  try {
    assert.ok(outcome.lingering, 'resolved while the child lives');
    assert.equal(outcome.lingering!.pid, leader);
    assert.deepEqual(outcome.lingering!.tasks, [{ id: 'task-bg', description: 'build the image', taskType: 'local_bash' }]);
    assert.equal(Date.parse(outcome.lingering!.until) - Date.parse(outcome.lingering!.since), 60_000, 'held to the background ceiling after the close');
    assert.equal(outcome.signal.backgroundTasks, undefined, 'its open task is the lingering one\'s, not a background task the attempt must wait on');
    assert.ok(ms < 20_000, `settled in ${ms} ms`);
    assert.ok(alive(leader), 'the leader lives on');
    assert.ok(bgPid && alive(bgPid), 'and so does the shell it waits on');
    const reaped = await sessionReaper.endLingering(leader, 'boarding');
    assert.ok(reaped.some((row) => row.pid === leader), 'ended through the ladder with its group');
    await until('the leader and its shell to go', () => !alive(leader) && !alive(bgPid), 10_000);
  } finally {
    for (const pid of [leader, bgPid]) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  }
});

/* ------------------------------------------------------------------ *
 * LG-1 — through the runner, on the real grace
 * ------------------------------------------------------------------ */

function harness(): { root: string; scriptsDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'pc-linger-'));
  TRASH.push(root);
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done-*\n');
  writeFileSync(join(scriptsDir, 'phase-graph.sh'), `#!/bin/bash
S="${root}"
case "$2" in
  --memory-block)
    if [ -f "$S/.done-1" ]; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { root, scriptsDir };
}

const green = (): VerifySummary => ({ ok: true, reason: '1 command green', notRun: [], ran: [{ command: 'true', ok: true, code: 0, ms: 1, output: '' }] });

test('LG-1: a declared wait whose background Bash still runs settles within the linger grace — brake seat freed, child cleared, leader kept — and is ended first when the phase boards again (#503)', async () => {
  const h = harness();
  const cli = stubCli();
  const journal: { name: string; data: Record<string, unknown>; at: number }[] = [];
  const scheduler = new Scheduler({ locks: () => [] });
  let inputClosedAt = 0;
  let inSession = false;
  const second: { leaderAlive: boolean | null; journalled: string[] } = { leaderAlive: null, journalled: [] };
  let leader = 0;
  const runner = new Runner({
    scriptsDir: h.scriptsDir,
    scheduler, pickAccount: () => null, autoAccountSwitch: () => false,
    phaseScope: async () => ['demo-repo'],
    verificationText: () => '`true`',
    verify: async () => green(),
    waitFloorMs: 20,
    spawn: async (request: SpawnRequest) => {
      if (leader) {
        // The phase boards again: the lingering leader must already be gone.
        second.leaderAlive = alive(leader);
        second.journalled = journal.map((line) => line.name);
        writeFileSync(join(h.root, '.done-1'), '');
        return {
          signal: { subtype: 'success', code: 0, text: 'done' }, sessionId: request.resume ?? 'sid-2', costUsd: 0, turns: 1,
          resultText: 'done', durationMs: 1, argv: [],
        } as unknown as SpawnOutcome;
      }
      return spawnClaude({
        ...request,
        // A wait on the clock alone, so the restart after its window boards the
        // phase again (a watched wait is restored on its ref; RP-8 holds the spare).
        env: withStub(cli.dir, request.env, { PC_OUTCOME: '1', PC_BG_PID: cli.bgPidFile, PC_WINDOW_MS: '24000' }),
        onPid: (pid) => { leader = pid; PIDS.push(pid); request.onPid?.(pid); },
        onEvent: (event: StreamEvent) => {
          if (event.kind === 'init') inSession = true;
          if (event.kind === 'input-closed' && !inputClosedAt) inputClosedAt = Date.now();
          request.onEvent?.(event);
        },
      });
    },
    onEvent: (event: string, data: Record<string, unknown>) => {
      if (event === 'run:journal') journal.push({ name: String(data.event), data: (data.data ?? {}) as Record<string, unknown>, at: Date.now() });
    },
  } as never);
  const next = { slug: 'other', phase: 1, runId: 'run-other', scope: ['elsewhere'] };
  let admitted: Awaited<ReturnType<InstanceType<typeof Scheduler>['admit']>> | null = null;
  let pending: Promise<unknown> | null = null;
  let bgPid = 0;
  try {
    const first = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
    await until('the session to board', () => inSession);
    // The account is braked while the session lives: another run's phase queues behind it.
    assert.equal(scheduler.brake(undefined, { untilMs: Date.now() + 3 * 3_600_000, pct: 95, window: 'five_hour' }), true);
    pending = scheduler.admit(next).then((grant) => { admitted = grant; return grant; });
    await sleep(100);
    assert.equal(admitted, null, 'a live session holds the brake');

    await runner.wait();
    const lingered = journal.find((line) => line.name === 'phase.session-lingered');
    assert.ok(lingered, 'phase.session-lingered journalled');
    assert.ok(inputClosedAt > 0, 'the input closed at the turn\'s end');
    assert.ok(lingered!.at - inputClosedAt < LINGER_GRACE_MS + 5_000, `settled ${lingered!.at - inputClosedAt} ms after the close`);
    assert.equal(lingered!.data.pid, leader);
    assert.deepEqual(lingered!.data.tasks, ['build the image']);
    bgPid = Number(readFileSync(cli.bgPidFile, 'utf8'));
    PIDS.push(bgPid);

    const state = runner.current()!;
    assert.equal(state.phases['1']!.status, 'waiting', 'the phase parked on its word');
    assert.equal(state.phases['1']!.lingering?.pid, leader, 'the record names the leader');
    assert.ok(!state.child, 'the run\'s child is cleared');
    assert.equal(loadRun(h.root, 'demo', first.id, null)?.phases['1']?.lingering?.pid, leader, 'and the record says so on disk');
    await until('the braked entry to be admitted', () => admitted !== null, 5_000);
    assert.ok(alive(leader), 'the leader lives on, the reaper\'s now');
    assert.ok(alive(bgPid), 'with the shell it waits on');

    // The window elapses; the run is restarted, as the boot re-arm does: the
    // phase boards again, and its lingering leader is ended before anything spawns.
    scheduler.releaseBrake(undefined);
    scheduler.release(admitted!);
    await sleep(Math.max(0, Date.parse(state.waitUntil ?? '') - Date.now()) + 40);
    await runner.start({ slug: 'demo', root: h.root, resumeRunId: first.id, onlyPhases: [1] } as never);
    await runner.wait();
    assert.equal(second.leaderAlive, false, 'ended before the phase\'s next session spawned');
    const ended = journal.filter((line) => line.name === 'phase.session-lingered' && line.data.ended);
    assert.deepEqual(ended.map((line) => line.data.ended), ['boarding']);
    assert.ok(second.journalled.includes('phase.session-lingered'), 'journalled before the spawn');
    await until('the shell to go with its leader', () => !alive(bgPid), 10_000);
    const after = runner.current()!;
    assert.equal(after.phases['1']!.lingering, undefined, 'the mark is spent');
    assert.equal(after.phases['1']!.status, 'done');
  } finally {
    scheduler.releaseBrake(undefined);
    void pending?.then(() => { if (admitted) scheduler.release(admitted); });
    for (const pid of [leader, bgPid]) { if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } }
    scheduler.close();
  }
});
