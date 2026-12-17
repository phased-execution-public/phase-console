/**
 * A halt before a session leaves the phase where it stood before boarding
 * (steady-console phase 45, #682).
 *
 * The report (hub, 2026-12-10, run `audit-trust-boundaries`, right after a
 * console restart): phases 5 and 4 were refused at boarding on a stale 0-byte
 * `index.lock` — `phase.run-tree-locked {stage: boarding}` — and the halt left
 * each record reading `running` with no session and no pid. The ladder's
 * re-board rungs were then settled on that record — `failed`, "the record
 * reads running" — the run parked, and the phases moved only when a person
 * retried each one by hand.
 *
 *   BH-1  a `run-tree-locked` halt at boarding leaves the phase `pending`: no
 *         session started, nothing is `running`. The lock is kept on the record
 *         with `movable: true` — nothing holds it, it is older than this boot.
 *   BH-2  the re-board rung that boarded into the lock is not failed on the
 *         record it exists to repair: it settles `interrupted` (the rung was
 *         not tried); with the lock moved aside, the next re-board succeeds —
 *         the session runs and the phase is done.
 *   BH-3  "move aside" is offered only when nothing holds the lock and it is
 *         older than this console's boot; the press (`tree-lock`) renames it
 *         beside itself, journals `phase.index-lock-moved` and retries the
 *         phase, and refuses a phase with nothing offered.
 *   BH-4  a lock met by the VERIFICATION halts it with `verifyingSince` kept:
 *         the verification is owed, not over.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { Runner } = await import('../server/runner/runner.ts');
const { Scheduler } = await import('../server/runner/scheduler.ts');
const { setFileHoldersReader } = await import('../server/pid.ts');
const { movableIndexLock, moveIndexLockAside } = await import('../server/runner/worktree.ts');
const { TREE_LOCKED_RUNG_NOTE } = await import('../shared/ladder-model.js');
const { newRun, phaseRecord, saveRun } = await import('../server/runner/state.ts');
type RunState = import('../server/runner/state.ts').RunState;

// Nothing holds any lock these tests plant: `lsof` is not asked.
setFileHoldersReader(() => []);

const TRASH: string[] = [];
const OPEN: Array<{ close: () => void }> = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

const PLAN = `---
slug: locked
created: 2026-12-06
status: active
phases: 1
---

# locked

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | one | — | — | a | it works |
`;

const HOUR = 3_600_000;

/** A git working tree whose `phase-graph.sh` reads `.board`: phase 1 ready. */
function scratch() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-bh-')));
  TRASH.push(root);
  execFileSync('git', ['init', '-q', root]);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'locked.md'), PLAN);
  writeFileSync(join(root, '.board'), 'done: \nin-progress: \nstuck: \nready: 1\nwaiting: \n');
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/bin/bash
case "$2" in
  --memory-block) cat "${root}/.board" ;;
  --gate-status) echo "clear (no gate)" ;;
  --gate-kind) echo auto ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scripts, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scripts, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  return { root, scripts, lock: join(root, '.git', 'index.lock') };
}

/** A 0-byte `index.lock`, `ageMs` old — older than the two minutes that make it an orphan. */
function plantLock(path: string, ageMs: number): void {
  writeFileSync(path, '');
  const at = new Date(Date.now() - ageMs);
  utimesSync(path, at, at);
}

type Line = { event: string; phase?: number; data: Record<string, unknown> };

async function until(pred: () => boolean, what: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function runnerFor(scripts: string, opts: { onSpawn?: () => void; verificationText?: string } = {}) {
  const lines: Line[] = [];
  const spawned: number[] = [];
  const scheduler = new Scheduler({ max: 4, locks: () => [] } as never);
  const runner = new Runner({
    scriptsDir: scripts, scheduler,
    spawn: async (req: { prompt: string }) => {
      spawned.push(Number(/BOOT phase (\d+)/.exec(req.prompt)?.[1] ?? 0));
      opts.onSpawn?.();
      return { signal: { subtype: 'success', code: 0, text: 'done' }, sessionId: 's1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    phaseScope: () => ['a'],
    verificationText: () => opts.verificationText ?? '- `true`',
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
    onEvent: (event: string, data: Record<string, unknown>) => {
      if (event !== 'run:journal') return;
      lines.push({ event: data.event as string, phase: data.phase as number | undefined, data: (data.data ?? {}) as Record<string, unknown> });
    },
  } as never);
  return { scheduler, runner, lines, spawned };
}

test('BH-1 (#682): a run-tree-locked halt at boarding leaves the phase pending, the lock offered to move aside', async () => {
  const { root, scripts, lock } = scratch();
  plantLock(lock, HOUR);
  const { scheduler, runner, lines, spawned } = runnerFor(scripts);
  try {
    await runner.start({ slug: 'locked', root, maxParallel: 1 } as never);
    await until(() => lines.some((line) => line.event === 'phase.run-tree-locked'), 'the boarding to meet the lock');
    await runner.wait();
    const record = runner.current()!.phases['1']!;
    assert.equal(record.halt?.kind, 'run-tree-locked', 'the phase halts on the lock');
    assert.equal(record.status, 'pending', `no session started, so nothing reads running (it reads ${record.status})`);
    assert.equal(spawned.length, 0, 'no session was spawned');
    assert.equal(record.treeLocks?.[0]?.path, lock, 'the lock rides the record');
    assert.equal(record.treeLocks?.[0]?.movable, true, 'nothing holds it and it is older than this boot: offered');
    const said = lines.find((line) => line.event === 'phase.run-tree-locked')!;
    assert.equal((said.data.locks as { movable?: boolean }[])[0]?.movable, true, 'the journal says so too');
  } finally {
    await runner.stop('test').catch(() => {});
    await runner.wait().catch(() => {});
    scheduler.close();
  }
});

test('BH-2 (#682): the re-board rung is not failed on the record it repairs, and with the lock moved aside the re-board succeeds', async () => {
  const { root, scripts, lock } = scratch();
  plantLock(lock, HOUR);
  const opened = new Date(Date.now() - 60_000).toISOString();
  const stored: RunState = newRun({ slug: 'locked', root, autonomy: 'keep-going' } as never);
  const plant = (run: RunState, at: string): void => {
    const record = phaseRecord(run, 1);
    record.status = 'pending';
    record.boardingHint = { situation: 'run-tree-locked', rung: 'reboard-fresh', brief: 'fresh', at, by: 'ladder' } as never;
    const slot = (run.recoveries ??= {})['1'] ??= { attempts: 0, lastAt: at } as never;
    (slot as { rungs?: unknown[] }).rungs = [...((slot as { rungs?: unknown[] }).rungs ?? []), { situation: 'run-tree-locked', rung: 'reboard-fresh', at, outcome: 'running' }];
  };
  plant(stored, opened);
  saveRun(stored);
  const first = runnerFor(scripts);
  try {
    await first.runner.start({ slug: 'locked', root, resumeRunId: stored.id, maxParallel: 1 } as never);
    await until(() => first.lines.some((line) => line.event === 'phase.run-tree-locked'), 'the re-board to meet the lock');
    await first.runner.wait();
    const rungs = (first.runner.current()!.recoveries?.['1'] as { rungs?: { rung: string; outcome?: string; note?: string }[] } | undefined)?.rungs ?? [];
    const rung = rungs.find((entry) => entry.rung === 'reboard-fresh');
    assert.notEqual(rung?.outcome, 'failed', `the rung is not failed on a record that never ran (${JSON.stringify(rung)})`);
    assert.equal(rung?.outcome, 'interrupted', 'the lock, not the rung, is why nothing ran');
    assert.equal(rung?.note, TREE_LOCKED_RUNG_NOTE);
    assert.equal(first.runner.current()!.phases['1']!.status, 'pending');
  } finally {
    await first.runner.stop('test').catch(() => {});
    await first.runner.wait().catch(() => {});
    first.scheduler.close();
  }

  // The lock moved aside; the ladder climbs the re-board again, and it boards.
  moveIndexLockAside(lock);
  const after: RunState = first.runner.current()!;
  plant(after, new Date().toISOString());
  saveRun(after);
  const second = runnerFor(scripts, { onSpawn: () => writeFileSync(join(root, '.board'), 'done: 1\nin-progress: \nstuck: \nready: \nwaiting: \n') });
  try {
    await second.runner.start({ slug: 'locked', root, resumeRunId: after.id, maxParallel: 1 } as never);
    await second.runner.wait();
    assert.deepEqual(second.spawned, [1], 'the re-board ran its session');
    assert.equal(second.runner.current()!.phases['1']!.status, 'done', 'and the phase is done');
  } finally {
    await second.runner.stop('test').catch(() => {});
    await second.runner.wait().catch(() => {});
    second.scheduler.close();
  }
});

test('BH-3 (#682): move aside is offered only for a lock nothing holds that is older than this boot, and the press moves it and retries', async () => {
  const lock = { path: '/nowhere/.git/index.lock', mtime: new Date(Date.now() - HOUR).toISOString() };
  const now = Date.now();
  assert.equal(await movableIndexLock(lock, { holders: () => [], bootedAt: now }), true, 'unheld and older than the boot');
  assert.equal(await movableIndexLock(lock, { holders: () => [4242], bootedAt: now }), false, 'a live holder: never offered');
  assert.equal(await movableIndexLock(lock, { holders: () => 'unreadable', bootedAt: now }), false, 'a holder read that failed is no answer');
  assert.equal(await movableIndexLock(lock, { holders: () => [], bootedAt: now - 2 * HOUR }), false, 'newer than this boot: never offered');

  // The press, on a stored run the halt left.
  const { root, lock: path } = scratch();
  plantLock(path, HOUR);
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: false,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  OPEN.push(svc);
  const retried: number[] = [];
  (svc as never as { pressRetry: (slug: string, phase: number) => Promise<unknown> }).pressRetry = async (_slug, phase) => {
    retried.push(phase);
    return { ok: true, run: null };
  };
  try {
    assert.equal(svc.open(root).ok, true);
    await svc.bootSettled;
    const stored: RunState = newRun({ slug: 'locked', root, autonomy: 'keep-going' } as never);
    stored.status = 'parked';
    const record = phaseRecord(stored, 1);
    record.status = 'pending';
    record.halt = { at: new Date().toISOString(), reason: 'locked', phase: 1, kind: 'run-tree-locked' };
    record.treeLocks = [{ path, tree: root, mtime: new Date(Date.now() - HOUR).toISOString(), movable: true }];
    saveRun(stored);

    const answer = await svc.treeLock('locked', 1, { by: 'operator', via: 'test', origin: 'boarding-halt-record BH-3' } as never) as { ok: boolean };
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.equal(existsSync(path), false, 'the lock is gone from where it blocked');
    assert.ok(readdirSync(join(root, '.git')).some((name) => name.startsWith('index.lock.moved-')), 'moved aside beside itself, not deleted');
    assert.deepEqual(retried, [1], 'the phase is retried by the same press');

    const refused = await svc.treeLock('locked', 2, { by: 'operator', via: 'test', origin: 'boarding-halt-record BH-3' } as never) as { ok: boolean; error?: string };
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? '', /not stopped on an index\.lock offered to move aside/);
  } finally {
    for (const one of OPEN.splice(0)) one.close();
  }
});

test('BH-4 (#682): a lock met by the verification halts it with verifyingSince kept while the run drains', async () => {
  const { root, scripts, lock } = scratch();
  writeFileSync(join(root, 'docs', 'plans', 'locked.md'), PLAN.replace('phases: 1', 'phases: 2')
    .replace('| 1 | one | — | — | a | it works |', '| 1 | one | — | 2 | a | it works |\n| 2 | two | — | 1 | b | it works |'));
  writeFileSync(join(root, '.board'), 'done: \nin-progress: \nstuck: \nready: 1, 2\nwaiting: \n');
  // P2 boards first and stays live, so the run is still draining when P1's
  // verification meets the lock P1's own session left behind it.
  let endP2!: () => void;
  const p2Ends = new Promise<void>((resolve) => { endP2 = resolve; });
  const lines: Line[] = [];
  const spawned: number[] = [];
  const scheduler = new Scheduler({ max: 4, locks: () => [] } as never);
  const runner = new Runner({
    scriptsDir: scripts, scheduler,
    spawn: async (req: { prompt: string }) => {
      const phase = Number(/BOOT phase (\d+)/.exec(req.prompt)?.[1] ?? 0);
      spawned.push(phase);
      if (phase === 2) await p2Ends;
      if (phase === 1) {
        await until(() => spawned.includes(2), 'P2 to board first');
        writeFileSync(join(root, '.board'), 'done: 1\nin-progress: 2\nstuck: \nready: \nwaiting: \n');
        plantLock(lock, HOUR);
      }
      return { signal: { subtype: 'success', code: 0, text: 'done' }, sessionId: `s${phase}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    phaseScope: (_slug: string, phase: number) => [phase === 1 ? 'a' : 'b'],
    verificationText: () => '- `true`',
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
    onEvent: (event: string, data: Record<string, unknown>) => {
      if (event !== 'run:journal') return;
      lines.push({ event: data.event as string, phase: data.phase as number | undefined, data: (data.data ?? {}) as Record<string, unknown> });
    },
  } as never);
  try {
    await runner.start({ slug: 'locked', root, maxParallel: 2 } as never);
    await until(() => lines.some((line) => line.event === 'phase.run-tree-locked' && line.phase === 1), 'P1\'s verification to meet the lock');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const said = lines.find((line) => line.event === 'phase.run-tree-locked' && line.phase === 1)!;
    assert.equal(said.data.stage, 'verification');
    const record = runner.current()!.phases['1']!;
    assert.equal(record.halt?.kind, 'run-tree-locked');
    assert.equal(record.status, 'verifying', 'the verification is owed, not over');
    assert.ok(record.verifyingSince, 'verifyingSince stays on the record while the halt stands');
  } finally {
    endP2();
    await runner.stop('test').catch(() => {});
    await runner.wait().catch(() => {});
    scheduler.close();
  }
});
