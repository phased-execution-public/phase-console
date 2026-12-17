/**
 * A phase's settle ends in a boarding pass for its run (steady-console phase
 * 45, #671): the siblings serial behind it are queued — or hinted — at once,
 * never left `pending` with a `serialBehind` naming a phase that is done.
 *
 * The report (hub, 2026-12-09, run `audit-hotfix`): P3 settled — `phase.done`
 * 12:59:24, `phase.landing` (policy `hold`) 13:00:31 — and for ten minutes the
 * run wrote nothing. Phases 4, 5, 6 and 9 read `pending`, `serialBehind: 3`,
 * with P3 done; `GET /api/queue` listed none of them, not as an entry and not
 * as a hint, while the console stood at 7 of 7 sessions because another run's
 * queued phase had taken the lane P3 freed. They moved only when a person
 * pressed Retry.
 *
 *   SB-1  a two-phase run, P2 serial behind P1 in one tree, on a console at its
 *         session cap with another plan's phase waiting for the next lane. P1
 *         settles with landing `hold`; its lane goes to the waiting phase, so
 *         no lane frees for this run. Within the settle's own boarding pass P2
 *         is `queued` behind the cap and its `serialBehind` is gone — nothing
 *         else wakes the loop.
 *   SB-2  a `serialBehind` naming a phase that is no longer live is swept by the
 *         settle of that phase, even when the pass boards nothing (the sibling
 *         is held on a dependency the settled phase did not meet), and the sweep
 *         is journalled.
 *
 * SB-1 is the issue's own test, and this tree passes it before the fix: the
 * loop's own lane settling ends its wait and runs the pass. What it fails is
 * SB-2 — the only sweep was the fill's, so a pass that boarded nothing left the
 * sibling reading `serialBehind` a phase that was done, as the report's four did.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { Runner } = await import('../server/runner/runner.ts');
const { Scheduler } = await import('../server/runner/scheduler.ts');

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

const PLAN = `---
slug: serial
created: 2026-12-06
status: active
phases: 3
---

# serial

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | one | — | 2, 3 | a | it works |
| 2 | two | — | 1, 3 | a | it works |
| 3 | three | — | 1, 2 | b | it works |
`;

/** A root whose `phase-graph.sh` reads `.board`, which a test rewrites as phases finish. */
function scratch(board: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-sb-')));
  TRASH.push(root);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'serial.md'), PLAN);
  const write = (text: string): void => writeFileSync(join(root, '.board'), text);
  write(board);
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
  return { root, scripts, write };
}

const boardOf = (rows: { done?: string; ready?: string; waiting?: string }): string =>
  [`done: ${rows.done ?? ''}`, 'in-progress: ', 'stuck: ', `ready: ${rows.ready ?? ''}`, `waiting: ${rows.waiting ?? ''}`].join('\n') + '\n';

type Line = { event: string; phase?: number; data: Record<string, unknown> };

/** Wait for `pred`, bounded — a pass is milliseconds; the bound is for a loaded machine. */
async function until(pred: () => boolean, what: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * A console of two lanes — one held by another plan's phase, the other free —
 * with a third phase of that plan waiting for the next lane, and a runner for
 * `serial` whose P1 session runs until the test lets it end, writing its
 * handoff (the board's `done`) as it does.
 */
async function console2(scripts: string, onP1Ends: () => void, opts: { max?: number } = {}) {
  const lines: Line[] = [];
  const scheduler = new Scheduler({ max: opts.max ?? 2, locks: () => [] } as never);
  const foreign = await scheduler.admit({ slug: 'other', phase: 9, runId: 'R-other', scope: ['x'] });
  let endP1!: () => void;
  const p1Ends = new Promise<void>((resolve) => { endP1 = resolve; });
  let endP3!: () => void;
  const p3Ends = new Promise<void>((resolve) => { endP3 = resolve; });
  const spawned: number[] = [];
  const runner = new Runner({
    scriptsDir: scripts, scheduler,
    spawn: async (req: { prompt: string }) => {
      const phase = Number(/BOOT phase (\d+)/.exec(req.prompt)?.[1] ?? 0);
      spawned.push(phase);
      if (phase === 1) { await p1Ends; onP1Ends(); }
      if (phase === 3) await p3Ends;
      return { signal: { subtype: 'success', code: 0, text: 'done' }, sessionId: `s${phase}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    phaseScope: (_slug: string, phase: number) => [phase === 3 ? 'b' : 'a'],
    verificationText: () => '- `true`',
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
    onEvent: (event: string, data: Record<string, unknown>) => {
      if (event !== 'run:journal') return;
      lines.push({ event: data.event as string, phase: data.phase as number | undefined, data: (data.data ?? {}) as Record<string, unknown> });
    },
  } as never);
  return { scheduler, runner, lines, spawned, foreign, endP1, endP3 };
}

test('SB-1 (#671): P1 settles with landing hold at the session cap — P2 is queued in the settle\'s pass, its serialBehind gone', async () => {
  const { root, scripts, write } = scratch(boardOf({ ready: '1, 2' }));
  const { scheduler, runner, lines, foreign, endP1, spawned } = await console2(scripts, () => write(boardOf({ done: '1', ready: '2' })));
  let waitingGrant: { slug: string } | null = null;
  let waiting: Promise<unknown> = Promise.resolve(null);
  try {
    await runner.start({ slug: 'serial', root, maxParallel: 2, landing: 'hold' } as never);
    await until(() => spawned.includes(1) && runner.current()?.phases['2']?.serialBehind === 1, 'P1 to board and P2 to read serial behind it');
    // Another plan's phase, waiting for the next lane the console frees.
    waiting = scheduler.admit({ slug: 'other', phase: 10, runId: 'R-other', scope: ['y'] }).then((grant) => { waitingGrant = grant as never; return grant; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(waitingGrant, null, 'the console is full: the other plan\'s phase waits');

    endP1();
    await until(() => runner.current()?.phases['1']?.status === 'done', 'P1 to settle done');
    await until(() => waitingGrant !== null, 'P1\'s lane to go to the other plan\'s waiting phase');

    await until(() => runner.current()!.phases['2']!.status === 'queued', 'P2 to be queued behind the session cap');
    const p2 = runner.current()!.phases['2']!;
    assert.equal(p2.serialBehind, undefined, 'P2 is no longer serial behind a phase that is done');
    assert.ok((p2.waitingOn ?? []).some((holder) => holder.slug === 'session cap'), `P2 waits on the cap (${JSON.stringify(p2.waitingOn)})`);
    assert.ok(lines.some((line) => line.event === 'phase.queued' && line.phase === 2), 'phase.queued P2 is journalled');
  } finally {
    await runner.stop('test').catch(() => {});
    await runner.wait().catch(() => {});
    scheduler.release(foreign);
    await waiting.then((grant) => scheduler.release(grant as never)).catch(() => {});
    scheduler.close();
  }
});

test('SB-2 (#671): the settle sweeps a serialBehind naming it, even when the pass after it boards nothing', async () => {
  // P1 and P3 run; P2 is serial behind P1. When P1 ends, the board holds P2
  // back (a dependency it did not meet — a plan change), so the pass after the
  // settle boards nothing and drains P3: the fill and its sweep are never reached.
  const { root, scripts, write } = scratch(boardOf({ ready: '1, 2, 3' }));
  const { scheduler, runner, lines, foreign, endP1, endP3, spawned } = await console2(scripts,
    () => write(boardOf({ done: '1', waiting: '2' }).replace('in-progress: ', 'in-progress: 3')), { max: 4 });
  try {
    await runner.start({ slug: 'serial', root, maxParallel: 3, landing: 'hold' } as never);
    await until(() => spawned.includes(1) && spawned.includes(3) && runner.current()?.phases['2']?.serialBehind === 1,
      'P1 and P3 to board and P2 to read serial behind P1');

    endP1();
    await until(() => runner.current()?.phases['1']?.status === 'done', 'P1 to settle done');
    await until(() => runner.current()!.phases['2']!.serialBehind === undefined, 'P2\'s serialBehind to be swept by P1\'s settle', 5_000);
    const cleared = lines.filter((line) => line.event === 'phase.serial-cleared' && line.phase === 2);
    assert.equal(cleared.length, 1, 'the sweep is journalled once');
    assert.deepEqual(cleared[0]!.data, { behind: 1, by: 'settle' });
    assert.equal(runner.current()!.phases['3']!.status, 'running', 'P3 still runs: nothing but the settle swept it');
  } finally {
    endP3();
    await runner.stop('test').catch(() => {});
    await runner.wait().catch(() => {});
    scheduler.release(foreign);
    scheduler.close();
  }
});
