/**
 * Two classes in the engine pool (steady-console phase 6, N-59).
 *
 * EP-1  with 20 page reads queued behind a stub engine that sleeps, a runner
 *       read starts before any of them, and no more than PAGE_ENGINE_SLOTS page
 *       reads ever run at once.
 * EP-2  a freed slot goes to the oldest queued runner read before any queued
 *       page read; a runner read never joins a queued page read.
 *
 * The stub script appends `start <tag> <class> <seat>` and `end <tag> <class>`
 * to one file — the class the pool ran it in and the order the pool seated it,
 * as the engine states both to the read (`PE_ENGINE_CLASS`, `PE_ENGINE_SEAT`) —
 * so the order and the overlap are read from what the subprocesses themselves
 * said (#667): by the class, never by a tag (a runner read asked with a page
 * read's tag was counted as an eighth page read), and by the seat, never by
 * which of a burst of subprocesses a loaded machine started first.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PAGE_ENGINE_SLOTS, engineQueue, run, setEngineLoadProbe } from '../server/engine.ts';

const dir = mkdtempSync(join(tmpdir(), 'pc-engine-pool-priority-'));
setEngineLoadProbe(() => 0);
test.after(() => {
  setEngineLoadProbe(null);
  rmSync(dir, { recursive: true, force: true });
});

function fixture(sleep: string): { opts: { scriptsDir: string; root: string }; events: () => string[][] } {
  const scriptsDir = mkdtempSync(join(dir, 'scripts-'));
  const root = mkdtempSync(join(dir, 'root-'));
  const log = join(dir, `events-${Math.random().toString(36).slice(2)}`);
  mkdirSync(root, { recursive: true });
  const script = join(scriptsDir, 'phase-graph.sh');
  writeFileSync(script, `echo "start $1 \${PE_ENGINE_CLASS:-none} \${PE_ENGINE_SEAT:-0}" >> "${log}"\nsleep ${sleep}\necho "end $1 \${PE_ENGINE_CLASS:-none}" >> "${log}"\necho "done: 1"\n`);
  chmodSync(script, 0o755);
  const events = (): string[][] => {
    try { return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ')); } catch { return []; }
  };
  return { opts: { scriptsDir, root }, events };
}

/**
 * The most page reads that overlapped, replayed from the stub's own records —
 * by the class each read says the pool ran it in, never by its tag (#667).
 */
function maxPageOverlap(events: string[][]): number {
  let now = 0;
  let most = 0;
  for (const [what, tag, cls] of events) {
    assert.ok(cls === 'page' || cls === 'runner', `every read says its class: ${what} ${tag} ${cls}`);
    if (cls !== 'page') continue;
    now += what === 'start' ? 1 : -1;
    most = Math.max(most, now);
  }
  return most;
}

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The reads' tags in the order the pool seated them — by the seat each read was given. */
function seatedOrder(events: string[][]): string[] {
  const starts = events.filter(([what]) => what === 'start');
  for (const [, tag, , seat] of starts) assert.ok(Number(seat) > 0, `every read says its seat: ${tag} ${seat}`);
  return starts.sort((a, b) => Number(a[3]) - Number(b[3])).map(([, tag]) => tag!);
}

test('EP-1: a runner read starts before any queued page read, and page reads never exceed PAGE_ENGINE_SLOTS at once', async () => {
  assert.equal(PAGE_ENGINE_SLOTS, 6);
  const f = fixture('0.4');
  const pages = Array.from({ length: 20 }, (_, i) => run(f.opts, 'phase-graph.sh', [`p${i}`, '--memory-block']));
  await settle(150);
  const runner = run(f.opts, 'phase-graph.sh', ['r0', '--memory-block'], undefined, { class: 'runner' });
  await settle(150);
  const mid = engineQueue();
  assert.equal(mid.page.active, PAGE_ENGINE_SLOTS, 'six page reads hold slots');
  assert.equal(mid.runner.active, 1, 'the runner read holds one of the other two');
  assert.equal(mid.queued, 14);
  await Promise.all([runner, ...pages]);
  const events = f.events();
  const starts = seatedOrder(events);
  // p0..p5 hold the page slots at once; every other page read waited for one.
  assert.ok(starts.indexOf('r0') <= PAGE_ENGINE_SLOTS,
    `the runner read started ${starts.indexOf('r0') + 1}th, ahead of every queued page read: ${starts.join(' ')}`);
  assert.ok(maxPageOverlap(events) <= PAGE_ENGINE_SLOTS, `at most ${PAGE_ENGINE_SLOTS} page reads at once, saw ${maxPageOverlap(events)}`);
  assert.equal(starts.length, 21);
  assert.deepEqual(engineQueue(), { active: 0, queued: 0, max: 8, page: { active: 0, queued: 0, max: PAGE_ENGINE_SLOTS }, runner: { active: 0, queued: 0 } });
});

test('EP-2: a freed slot goes to the oldest queued runner read first; a runner read does not join a queued page read', async () => {
  const f = fixture('0.3');
  const pages = Array.from({ length: 10 }, (_, i) => run(f.opts, 'phase-graph.sh', [`p${i}`, '--memory-block']));
  // Three runner reads: two take the two non-page slots, the third queues.
  const runners = [0, 1, 2].map((i) => run(f.opts, 'phase-graph.sh', [`r${i}`, '--memory-block'], undefined, { class: 'runner' }));
  // The same read as a QUEUED page read (p9), asked as a runner: its own subprocess.
  const twin = run(f.opts, 'phase-graph.sh', ['p9', '--memory-block'], undefined, { class: 'runner' });
  await Promise.all([...pages, ...runners, twin]);
  const starts = seatedOrder(f.events());
  assert.equal(starts.filter((t) => t === 'p9').length, 2, `the runner twin ran its own subprocess: ${starts.join(' ')}`);
  assert.deepEqual(f.events().filter(([what, tag]) => what === 'start' && tag === 'p9').map(([, , cls]) => cls).sort(), ['page', 'runner'],
    'one p9 ran as the page read it was, the other as the runner read it was asked as');
  assert.ok(starts.indexOf('p6') > starts.indexOf('r2'), `queued runner reads start before the first queued page read: ${starts.join(' ')}`);
  assert.ok(maxPageOverlap(f.events()) <= PAGE_ENGINE_SLOTS);
});
