/**
 * Releasing a held, queued run puts its ready phases back in the queue — a
 * release is a resume, for the queue (steady-console phase 45, #670).
 *
 * The report (hub, 2026-12-09): two runs held at 01:08Z while their phases
 * were queued, on a console that had booted under its boot hold, were released
 * the next day. Each run read `queued` and each phase `pending` with the
 * `session cap` holder written when the hold was placed (`:7 of 7 lanes`);
 * `GET /api/queue` listed no entry for either run while lanes were free, and
 * the phases boarded only after a person's Retry, 28 minutes later. Nothing
 * drove them: the release lifted the hold on a stored run, polled a scheduler
 * that held nothing of theirs, and started no loop.
 *
 *   RR-1  a held queued run no loop drives, its two ready phases reading a
 *         stale `session cap` holder, is released: the release resumes it, and
 *         within the resumed loop's first pass both phases are `queued`
 *         (`phase.queued`) with the holders of NOW — the stale one is gone.
 *   RR-2  a live loop's release drops what the hold left on its records and
 *         wakes the loop: both phases re-queue behind the session cap, and no
 *         record names the hold any more.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { Runner } = await import('../server/runner/runner.ts');
const { Scheduler } = await import('../server/runner/scheduler.ts');
const { HOLD_HOLDER } = await import('../shared/orchestration-model.js');
const { newRun, phaseRecord, saveRun } = await import('../server/runner/state.ts');
type RunState = import('../server/runner/state.ts').RunState;

const TRASH: string[] = [];
const OPEN: Array<{ close: () => void }> = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

const PLAN = `---
slug: catalog
created: 2026-12-06
status: active
phases: 2
---

# catalog

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | one | — | 2 | a | it works |
| 2 | two | — | 1 | b | it works |
`;

/** A root whose `phase-graph.sh` reads `.board`: both phases ready, on disjoint scopes. */
function scratch() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-rr-')));
  TRASH.push(root);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'catalog.md'), PLAN);
  writeFileSync(join(root, '.board'), ['done: ', 'in-progress: ', 'stuck: ', 'ready: 1, 2', 'waiting: '].join('\n') + '\n');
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
  return { root, scripts };
}

type Line = { event: string; phase?: number; data: Record<string, unknown> };

/**
 * A console at its session cap — ONE lane, held by another plan's phase — and
 * a runner for `catalog` wired the way the service wires it: the scheduler
 * reads the run's hold through `holdFor`.
 */
async function fullConsole(scripts: string) {
  const lines: Line[] = [];
  let runner!: InstanceType<typeof Runner>;
  const scheduler = new Scheduler({ max: 1, locks: () => [], holdFor: () => runner?.current()?.hold ?? null } as never);
  const foreign = await scheduler.admit({ slug: 'other', phase: 9, runId: 'R-other', scope: ['x'] });
  const spawned: number[] = [];
  runner = new Runner({
    scriptsDir: scripts, scheduler,
    spawn: async (req: { prompt: string }) => {
      spawned.push(Number(/BOOT phase (\d+)/.exec(req.prompt)?.[1] ?? 0));
      return { signal: { subtype: 'success', code: 0, text: 'done' }, sessionId: 's', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    phaseScope: (_slug: string, phase: number) => [phase === 1 ? 'a' : 'b'],
    verificationText: () => '- `true`',
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
    onEvent: (event: string, data: Record<string, unknown>) => {
      if (event !== 'run:journal') return;
      lines.push({ event: data.event as string, phase: data.phase as number | undefined, data: (data.data ?? {}) as Record<string, unknown> });
    },
  } as never);
  return { scheduler, runner, lines, spawned, foreign };
}

/** Wait for `pred`, bounded — a loop pass is milliseconds, the bound is generous for a loaded machine. */
async function until(pred: () => boolean, what: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const queuedPhases = (lines: Line[]): number[] =>
  [...new Set(lines.filter((line) => line.event === 'phase.queued').map((line) => line.phase!))].sort();

/** The report's stale holder: the cap of the console that wrote it, when the hold was placed. */
const STALE_CAP = { kind: 'reserved', slug: 'session cap', phase: null, owner: '7 of 7 lanes', scope: ['all'], overlaps: ['all'] };

test('RR-1 (#670): releasing a held queued run no loop drives re-queues both ready phases within one pass', async () => {
  const { root, scripts } = scratch();
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: false,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  OPEN.push(svc);
  const { scheduler, runner, lines, foreign } = await fullConsole(scripts);
  const starts: { slug: string; resumeRunId?: string }[] = [];
  // The service's start, through to a real loop on the fake board.
  (svc as never as { startRun: (slug: string, options: Record<string, unknown>) => Promise<unknown> }).startRun = async (slug, options) => {
    starts.push({ slug, resumeRunId: options.resumeRunId as string | undefined });
    await runner.start({ slug, root, resumeRunId: options.resumeRunId, maxParallel: 2 } as never);
    return runner.current();
  };
  assert.equal(svc.open(root).ok, true);
  await svc.bootSettled;

  // The report's record: queued, held, both phases pending behind a stale cap holder, no loop.
  const stored: RunState = newRun({ slug: 'catalog', root, autonomy: 'keep-going' } as never);
  stored.status = 'queued';
  stored.hold = { at: new Date(Date.now() - 30 * 3_600_000).toISOString(), by: 'focus-script' };
  for (const phase of [1, 2]) {
    const record = phaseRecord(stored, phase);
    record.status = 'pending';
    record.waitingOn = [STALE_CAP] as never;
  }
  saveRun(stored);

  try {
    const released = svc.releaseRun('catalog', 'operator');

    assert.equal(released?.hold, null, 'the hold is lifted');
    for (const phase of [1, 2]) {
      assert.equal(released!.phases[String(phase)]!.waitingOn, undefined, `P${phase}: the stale holder is dropped with the hold`);
    }
    await until(() => queuedPhases(lines).length === 2, 'both phases to be queued');
    assert.deepEqual(starts, [{ slug: 'catalog', resumeRunId: stored.id }], 'the release resumed the run — a release is a resume, for the queue');
    assert.deepEqual(queuedPhases(lines), [1, 2], 'both ready phases re-entered the queue');
    const live = runner.current()!;
    for (const phase of [1, 2]) {
      const record = live.phases[String(phase)]!;
      assert.equal(record.status, 'queued', `P${phase} is queued`);
      const owners = (record.waitingOn ?? []).map((holder) => holder.owner);
      assert.ok(!owners.includes('7 of 7 lanes'), `P${phase}: no stale holder (${JSON.stringify(owners)})`);
      assert.ok(owners.includes('1 of 1 lanes'), `P${phase}: it waits on the cap of now (${JSON.stringify(owners)})`);
    }
    assert.equal(scheduler.snapshot().entries.filter((entry) => entry.slug === 'catalog').length, 2, 'two entries in the queue the page reads');
  } finally {
    await runner.stop('test').catch(() => {});
    await runner.wait().catch(() => {});
    scheduler.release(foreign);
    scheduler.close();
    for (const one of OPEN.splice(0)) one.close();
  }
});

test('RR-2 (#670): a live loop\'s release drops what the hold left and re-queues behind the cap', async () => {
  const { root, scripts } = scratch();
  const { scheduler, runner, lines, foreign } = await fullConsole(scripts);
  const stored: RunState = newRun({ slug: 'catalog', root, autonomy: 'keep-going' } as never);
  stored.status = 'queued';
  stored.hold = { at: new Date().toISOString(), by: 'operator' };
  saveRun(stored);
  try {
    await runner.start({ slug: 'catalog', root, resumeRunId: stored.id, maxParallel: 2 } as never);
    await until(() => queuedPhases(lines).length === 2, 'both phases to queue behind the hold');
    for (const phase of [1, 2]) {
      const slugs = (runner.current()!.phases[String(phase)]!.waitingOn ?? []).map((holder) => holder.slug);
      assert.ok(slugs.includes(HOLD_HOLDER), `P${phase} waits on the hold first (${JSON.stringify(slugs)})`);
    }

    assert.equal(runner.releaseHold('operator'), true);

    await until(() => [1, 2].every((phase) => {
      const slugs = (runner.current()!.phases[String(phase)]!.waitingOn ?? []).map((holder) => holder.slug);
      return !slugs.includes(HOLD_HOLDER) && slugs.includes('session cap');
    }), 'both phases to wait on the cap alone');
    for (const phase of [1, 2]) assert.equal(runner.current()!.phases[String(phase)]!.status, 'queued');
    assert.ok(lines.some((line) => line.event === 'run.released'), 'run.released is journalled');
  } finally {
    await runner.stop('test').catch(() => {});
    await runner.wait().catch(() => {});
    scheduler.release(foreign);
    scheduler.close();
  }
});
