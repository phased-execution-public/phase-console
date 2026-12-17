/**
 * A plan change that gives a queued phase a dependency not yet done takes it
 * out of the queue, and it queues again once that dependency is done
 * (steady-console phase 45, #673's queue half).
 *
 * The report (hub, 2026-12-09, `fleet-zero-2026-12`): readiness (P23) queued
 * at 15:38:53Z ahead of three build phases a mid-run amendment had added and
 * never tied to it. The supervisor rewrote row 23's `Depends on` by hand and
 * the console re-read the plan — but a queued entry is only ever labelled with
 * an `after` holder at a scan: it kept its place, its seniority and its
 * `queued` word, and could age into a reservation against other runs' phases,
 * all for a phase the board now reads `waiting`.
 *
 *   PR-1  P1 runs and P2 is queued behind the session cap. The plan changes so
 *         P2 depends on P1: on the re-read P2 leaves the queue — `pending`, no
 *         entry, no holder, its episode closed `withdrawn` for `plan-change`,
 *         `phase.not-started` saying why. P1 settles done on a console still
 *         full, and P2 queues again.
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
slug: replan
created: 2026-12-06
status: active
phases: 2
---

# replan

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | build | — | 2 | a | it works |
| 2 | readiness | — | 1 | b | it works |
`;

function scratch(board: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-pr-')));
  TRASH.push(root);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'replan.md'), PLAN);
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

type Line = { event: string; phase?: number; data: Record<string, unknown> };

async function until(pred: () => boolean, what: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('PR-1 (#673): a plan change that gives a queued phase an unmet dependency takes it out of the queue; it re-queues once that is done', async () => {
  const { root, scripts, write } = scratch('done: \nin-progress: \nstuck: \nready: 1, 2\nwaiting: \n');
  const lines: Line[] = [];
  // Two lanes: one another plan's, one for P1 — so P2 waits on the session cap.
  const scheduler = new Scheduler({ max: 2, locks: () => [] } as never);
  const foreign = await scheduler.admit({ slug: 'other', phase: 9, runId: 'R-other', scope: ['x'] });
  let endP1!: () => void;
  const p1Ends = new Promise<void>((resolve) => { endP1 = resolve; });
  const spawned: number[] = [];
  const runner = new Runner({
    scriptsDir: scripts, scheduler,
    spawn: async (req: { prompt: string }) => {
      const phase = Number(/BOOT phase (\d+)/.exec(req.prompt)?.[1] ?? 0);
      spawned.push(phase);
      if (phase === 1) {
        await p1Ends;
        write('done: 1\nin-progress: \nstuck: \nready: 2\nwaiting: \n');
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
  let waiting: Promise<unknown> = Promise.resolve(null);
  const queuedP2 = (): number => lines.filter((line) => line.event === 'phase.queued' && line.phase === 2).length;
  const entriesOf = (phase: number): number => scheduler.snapshot().entries.filter((entry) => entry.slug === 'replan' && entry.phase === phase).length;
  try {
    await runner.start({ slug: 'replan', root, maxParallel: 2 } as never);
    await until(() => spawned.includes(1) && runner.current()?.phases['2']?.status === 'queued', 'P1 to board and P2 to queue behind the cap');
    assert.equal(entriesOf(2), 1, 'P2 has its entry in the queue');

    // The plan changes: P2 now depends on P1, which is not done.
    write('done: \nin-progress: 1\nstuck: \nready: \nwaiting: 2\nblocked: 2<-1(not-done)\n');
    runner.notePlanChanged();

    await until(() => runner.current()!.phases['2']!.status !== 'queued', 'P2 to leave the queue');
    const left = runner.current()!.phases['2']!;
    assert.equal(left.status, 'pending', 'out of the queue: the board reads it waiting, the record pending');
    assert.equal(left.waitingOn, undefined, 'no holder is named for a phase that is not queued');
    assert.equal(entriesOf(2), 0, 'no entry of P2 stands in the queue');
    const closed = lines.find((line) => line.event === 'phase.queue-closed' && line.phase === 2);
    assert.equal(closed?.data.why, 'plan-change', `the episode closes for the plan change (${JSON.stringify(closed?.data)})`);
    const said = lines.find((line) => line.event === 'phase.not-started' && line.phase === 2);
    assert.deepEqual(said?.data.unmet, [1], `the run says what it now waits on (${JSON.stringify(said?.data)})`);

    // Another plan's phase waits for the next lane, so the console stays full:
    // P2 queues again whether the loop boards it before P1's lane lets go (its
    // kept age may then win that lane) or after (the other plan's phase has it).
    waiting = scheduler.admit({ slug: 'other', phase: 10, runId: 'R-other', scope: ['y'] });
    endP1();
    await until(() => runner.current()!.phases['1']!.status === 'done', 'P1 to settle done');
    await until(() => queuedP2() >= 2, 'P2 to queue again once P1 is done');
    assert.ok(['queued', 'running', 'done'].includes(runner.current()!.phases['2']!.status), 'P2 is back in the queue, or through it');
  } finally {
    endP1();
    await runner.stop('test').catch(() => {});
    await runner.wait().catch(() => {});
    scheduler.release(foreign);
    await waiting.then((grant) => { if (grant) scheduler.release(grant as never); }).catch(() => {});
    scheduler.close();
  }
});
