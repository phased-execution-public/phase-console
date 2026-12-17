/**
 * A `verify:` watch's heavy red line takes a seat (steady-console phase 18, #492).
 *
 * The watch re-ran a phase's red lines on every new head with no seat in the
 * machine's heavy-job budget: a full suite beside three verdicts and two
 * baselines, on a machine the budget exists to protect. Its run is now a heavy
 * job of purpose `watch`, never urgent — a verdict and an awaited baseline go
 * first — journalled as it waits, and the seat is given back when the line
 * ends or is cut. A line that is not heavy takes none.
 *
 * WS-1  with the budget full a heavy watch line waits — the queue lists it
 *       under `jobs.waiting`, purpose `watch`, not urgent — runs when a seat
 *       frees, is under `jobs.running` while it runs, and frees the seat when
 *       it ends; `phase.verify-queued`/`phase.verify-dequeued` say so
 * WS-2  …and when its clock cuts it
 * WS-3  a line that is not heavy takes no seat, and runs with the budget full
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Scheduler } from '../server/runner/scheduler.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { ServiceBase } from '../server/service-base.ts';
import type { VerifyWatchAnswer } from '../server/verify-watch.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

type Console = {
  root: { ok: true; path: string };
  runners: Map<string, { current: () => { id: string } }>;
  liveRunIds: () => Set<string>;
  scheduler: Scheduler;
};

/** A console of one plan, `demo`, whose run `run-ws` holds the watching phase — and a full heavy-job budget. */
async function consoleWithFullBudget(): Promise<{ console_: Console; root: string; seats: { release: () => void }[]; scheduler: Scheduler }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-ws-')));
  TRASH.push(root);
  const scheduler = new Scheduler({
    max: 1, locks: () => [],
    load: () => ({ avg5: 0, cores: 1, factor: 1.5, busy: 0 }), heavyPollMs: 10,
  } as never);
  const seats: { release: () => void }[] = [];
  for (let n = 0; n < scheduler.heavyBudget(); n += 1) {
    seats.push(await scheduler.heavyJob({ slug: 'other', phase: 1, runId: `run-other-${n}`, purpose: 'verify', command: 'npm test' } as never));
  }
  const console_: Console = {
    root: { ok: true, path: root },
    runners: new Map([['demo', { current: () => ({ id: 'run-ws' }) }]]),
    liveRunIds: () => new Set(),
    scheduler,
  };
  return { console_, root, seats, scheduler };
}

const run = (console_: Console, command: string, timeoutMs: number): Promise<VerifyWatchAnswer> =>
  (ServiceBase.prototype as unknown as {
    verifyWatchRun: (command: string, cwd: string, timeoutMs: number, at: { slug: string; phase: number }) => Promise<VerifyWatchAnswer>;
  }).verifyWatchRun.call(console_, command, console_.root.path, timeoutMs, { slug: 'demo', phase: 41 });

/** What `GET /api/queue` serves of the heavy jobs — the scheduler's snapshot, through the console's own read. */
const jobs = (console_: Console) => {
  const read = (ServiceBase.prototype as unknown as { queueSnapshot: () => ReturnType<Scheduler['snapshot']> }).queueSnapshot.call(console_).jobs;
  assert.ok(read, 'the queue snapshot carries the heavy jobs');
  return read;
};

async function until(probe: () => boolean, ms: number, what: string): Promise<void> {
  const giveUp = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > giveUp) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const journalOf = (root: string): { event: string; data: Record<string, unknown> }[] => {
  const file = journalFile(root, 'demo', 'run-ws');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
};

test('WS-1 (#492): with the budget full a heavy watch line waits under jobs.waiting — purpose watch, not urgent — runs in a freed seat under jobs.running, and gives it back when it ends', { timeout: 30_000 }, async () => {
  const { console_, root, seats } = await consoleWithFullBudget();
  const line = 'sleep 0.4 # heavy';
  const answer = run(console_, line, 60_000);

  await until(() => jobs(console_).waiting.some((job) => job.purpose === 'watch'), 5_000, 'the line to queue');
  const waiting = jobs(console_).waiting.find((job) => job.purpose === 'watch')!;
  assert.equal(waiting.urgent, false, 'never urgent: a verdict and an awaited baseline go first');
  assert.equal(waiting.slug, 'demo');
  assert.equal(waiting.phase, 41);
  assert.ok(!jobs(console_).running.some((job) => job.purpose === 'watch'), 'not running while it waits');

  seats.shift()!.release();
  await until(() => jobs(console_).running.some((job) => job.purpose === 'watch'), 5_000, 'the line to take the freed seat');
  assert.ok(!jobs(console_).waiting.some((job) => job.purpose === 'watch'));

  const done = await answer;
  assert.equal(done.ok, true);
  assert.ok(!jobs(console_).running.some((job) => job.purpose === 'watch'), 'the seat is given back when the line ends');

  const lines = journalOf(root);
  const queued = lines.filter((entry) => entry.event === 'phase.verify-queued');
  const dequeued = lines.filter((entry) => entry.event === 'phase.verify-dequeued');
  assert.equal(queued.length, 1);
  assert.equal(queued[0]!.data.purpose, 'watch');
  assert.equal(dequeued.length, 1);
  assert.equal(dequeued[0]!.data.purpose, 'watch');
  for (const seat of seats) seat.release();
});

test('WS-2 (#492): a heavy watch line its clock cuts gives its seat back, and says it was cut', { timeout: 30_000 }, async () => {
  const { console_, seats } = await consoleWithFullBudget();
  seats.shift()!.release();
  const answer = await run(console_, 'sleep 30 # heavy', 300);
  assert.equal(answer.ok, false);
  assert.equal(answer.timedOut, true, 'cut by its clock — not a red');
  assert.equal(answer.limitMs, 300);
  assert.ok(!jobs(console_).running.some((job) => job.purpose === 'watch'), 'the seat is given back when the line is cut');
  for (const seat of seats) seat.release();
});

test('WS-3 (#492): a line that is not heavy takes no seat, and runs with the budget full', { timeout: 30_000 }, async () => {
  const { console_, root, seats } = await consoleWithFullBudget();
  const answer = await run(console_, 'true', 60_000);
  assert.equal(answer.ok, true);
  assert.ok(!jobs(console_).waiting.some((job) => job.purpose === 'watch'));
  assert.equal(journalOf(root).filter((entry) => entry.event === 'phase.verify-queued').length, 0);
  for (const seat of seats) seat.release();
});
