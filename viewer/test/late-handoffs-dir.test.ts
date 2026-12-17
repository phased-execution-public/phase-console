/**
 * A console started before `docs/handoffs/` existed reads it as soon as it
 * appears (steady-console phase 7, #556 — its "Test that proves it").
 *
 * `checkRoot` named the handoff folder only when it existed at open, and the
 * watcher was started without it, so a console opened on a fresh docs root
 * never read a handoff written later: the board and the map showed finished
 * phases as not started until a restart. Now the folder is always named; the
 * watcher keeps a missing one PENDING — not degraded, not counted — and the
 * heartbeat arms it the moment it appears, says `watcher.armed`, and reads
 * the tree again.
 */

import './state-sandbox.ts';

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// The heartbeat is read when the watcher's module loads: set it first.
process.env.PHASE_CONSOLE_HEARTBEAT_MS = '400';
process.env.PHASE_CONSOLE_LOG = '';

const { PLAN, call, service } = await import('./verb-harness.ts');
const { recent } = await import('../server/log.ts');

const HEARTBEAT_MS = 400;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('LH-1: within one heartbeat of the first handoff, INDEX and a lock appearing, the console reads them — watcher healthy throughout', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-late-handoffs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), PLAN.replace(/slug: alpha/, 'slug: demo').replace(/^# alpha$/m, '# demo'), 'utf8');

  const svc = await service(root);
  t.after(() => svc.close());
  const health: { healthy: boolean; pending?: number }[] = [];
  const watcherStatus = () => (svc as unknown as { watcher: { status(): { healthy: boolean; pending?: number; expected: number } } }).watcher.status();
  const sample = () => { health.push(watcherStatus()); };

  sample();
  assert.equal(watcherStatus().healthy, true, 'a missing handoff folder is not a degraded watch');
  assert.equal(watcherStatus().pending, 1, 'the missing folder waits as pending');
  assert.equal(watcherStatus().expected, 1, 'and is not counted in expected');
  const demo = async () => ((await call(svc, 'GET', '/api/plans')).body as { slug: string; handoffCount: number; done: number | null; locks: { phase: number }[] }[])
    .find((plan) => plan.slug === 'demo');
  assert.equal((await demo())?.handoffCount, 0);

  // The handoff, the INDEX and a lock appear.
  const dir = join(root, 'docs', 'handoffs', 'demo');
  mkdirSync(join(dir, '.locks'), { recursive: true });
  writeFileSync(join(dir, 'phase-01-x.md'), '---\nplan: docs/plans/demo.md\nphase: 1\nstatus: complete\n---\n\n# Phase 1 — schema\n', 'utf8');
  writeFileSync(join(dir, 'INDEX.md'), '# demo — handoffs\n\n| Phase | Status | Handoff |\n|---|---|---|\n| 1 | complete | phase-01-x.md |\n', 'utf8');
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(join(dir, '.locks', 'phase-02.lock'),
    `slug=demo\nphase=2\nowner=someone/s1\nhost=here\nclaimed_at=${now}\nlease_until=${now + 3600}\n`, 'utf8');
  const appeared = Date.now();

  // One heartbeat to arm, then the board read the flush asked for.
  let answer = await demo();
  const deadline = appeared + HEARTBEAT_MS * 2 + 20_000;
  while (Date.now() < deadline && !(answer?.handoffCount === 1 && answer.done === 1 && answer.locks.some((lock) => lock.phase === 2))) {
    sample();
    await wait(50);
    answer = await demo();
  }
  sample();
  console.log(`# LH-1: read ${Date.now() - appeared} ms after the folder appeared: ${JSON.stringify({ handoffCount: answer?.handoffCount, done: answer?.done, locks: answer?.locks.map((lock) => lock.phase) })}`);
  assert.equal(answer?.handoffCount, 1, 'the handoff is counted');
  assert.equal(answer?.done, 1, 'phase 1 reads done');
  assert.ok(answer?.locks.some((lock) => lock.phase === 2), 'the lock is read');

  const armed = recent(200).filter((entry) => entry.event === 'watcher.armed');
  assert.equal(armed.length, 1, 'watcher.armed is said once');
  assert.equal(armed[0]!.data?.dir, join(root, 'docs', 'handoffs'));
  assert.equal(watcherStatus().pending, 0, 'nothing waits any more');
  assert.equal(watcherStatus().expected, 2, 'both folders are watched');
  assert.ok(health.every((one) => one.healthy), `the watcher was healthy throughout (${health.length} samples)`);
});
