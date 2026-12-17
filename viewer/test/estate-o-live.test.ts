/**
 * What one event costs a console that has accumulated something
 * (steady-console phase 6, N-56).
 *
 * The hub's console ran its event loop hot on reads that copied and builds
 * that repeated: every `run:state` moved the inbox's revision, and the next
 * inbox build parsed — or cloned out of the parse cache — every run file of
 * every plan twice (`allRuns()`, then `listRuns` per plan inside `context()`),
 * the page's `summaries()` a third time, and the human-steps ledger was read
 * whole by every reader. On an empty test root all of that is free; on the
 * estate `fixtures/estate.ts` builds (200 plans, 165 run files of 50–900 KB,
 * 112 issue ledgers, a 660 KB human-steps ledger) it is the whole budget.
 *
 *   EO-1  after warm-up, one run save and its `run:state` event, then the next
 *         `attention(true)`, `turnAnswer()` and `summaries()` together parse
 *         at most two run files, hand out at most 40 run records, read no
 *         ledger whose stamp did not move and make no engine call for a plan
 *         whose revision did not move — under 1,000 ms of CPU (the median of
 *         five, `process.cpuUsage`) and under 10 s of wall time each;
 *   EO-2  100 `run:stream` and 30 `run:progress` events move the inbox's
 *         revision by 0 and emit no `inbox` tick; one `run:state` moves it.
 *
 * Every number measured is printed, and the phase's handoff records them.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { invalidate } from '../server/engine.ts';
import { readBytes, readCounts, resetReadCounts, type ReadKind } from '../server/read-meter.ts';
import { flushRunSaves, loadRun, saveRun, type RunState } from '../server/runner/state.ts';
import { Service } from '../server/service.ts';
import { buildEstate } from './fixtures/estate.ts';
import { buildsLanded, holdBoot, quietInbox, ticksFired, type InboxClocks } from './fixtures/quiet-inbox.ts';

process.env.PHASE_CONSOLE_LOG = '';

const CPU_BUDGET_MS = 1_000;
const WALL_BUDGET_MS = 10_000;
const MAX_RUN_FILES = 2;
const MAX_RUN_RECORDS = 40;
/** The ledgers — none of them moved, so none of them may be read. */
const LEDGERS: readonly ReadKind[] = ['issue-ledger', 'issue-cache', 'mailbox', 'rulings', 'human-steps', 'handled'];

async function cpuMs(fn: () => Promise<unknown>): Promise<{ cpu: number; wall: number }> {
  const before = process.cpuUsage();
  const started = performance.now();
  await fn();
  const spent = process.cpuUsage(before);
  return { cpu: (spent.user + spent.system) / 1000, wall: performance.now() - started };
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function boot(estate: ReturnType<typeof buildEstate>, before?: (svc: Service) => void): Service {
  invalidate();
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, converge: false,
    scriptsDir: estate.scriptsDir, logFile: null,
  } as never);
  svc.push.announce = () => null;
  before?.(svc);
  assert.equal(svc.open(estate.root).ok, true);
  return svc;
}

/** The three builds a page's refetch costs after a run event. */
async function builds(svc: Service): Promise<void> {
  await svc.attention(true);
  await svc.turnAnswer();
  await svc.summaries();
}

test('EO-1: one run save on a 200-plan estate costs ≤2 run parses, ≤40 run records, no unmoved ledger, no engine call, <1 s CPU', async (t) => {
  const estate = buildEstate();
  t.after(() => estate.cleanup());
  const svc = boot(estate);
  t.after(() => svc.close());

  const runBytes = estate.runs.reduce((sum, run) => sum + run.bytes, 0);
  const sizes = estate.runs.map((run) => run.bytes).sort((a, b) => a - b);
  console.log(`# EO estate: ${estate.slugs.length} plans (${estate.closed.length} closed), ${estate.runs.length} runs `
    + `(${(runBytes / 1e6).toFixed(1)} MB on disk, ${(sizes[0]! / 1e3).toFixed(0)}–${(sizes.at(-1)! / 1e3).toFixed(0)} KB), statuses ${JSON.stringify(Object.fromEntries(
      [...new Set(estate.runs.map((r) => r.status))].map((s) => [s, estate.runs.filter((r) => r.status === s).length])))}`);

  // Warm-up: every board read, every cold cache — the cost of opening the
  // console, not of an event. Twice, so a refill the first pass started lands.
  const warm = await cpuMs(async () => { await builds(svc); await builds(svc); });
  console.log(`# EO warm-up: ${warm.cpu.toFixed(0)} ms CPU, ${warm.wall.toFixed(0)} ms wall`);
  flushRunSaves();

  // The run that moves: a stopped run on an open plan, as the operator's
  // Retry or a resolve would save it.
  const target = estate.runs.find((run) => run.status === 'halted')!;
  const state = loadRun(estate.root, target.slug, target.id, null) as RunState;
  assert.ok(state, 'the stopped run reads back');

  const cpu: number[] = [];
  const rows: string[] = [];
  const measured: { row: string; counts: Record<ReadKind, number>; calls: string[]; wall: number }[] = [];
  for (let i = 0; i < 5; i++) {
    resetReadCounts();
    estate.resetEngineCalls();
    const spent = await cpuMs(async () => {
      saveRun(state);
      svc.emit('run:state', { state });
      await builds(svc);
    });
    const counts = readCounts();
    const bytes = readBytes();
    const calls = estate.engineCalls();
    cpu.push(spent.cpu);
    rows.push(`#${i + 1}: ${spent.cpu.toFixed(0)} ms CPU, ${spent.wall.toFixed(0)} ms wall, run files ${counts['run-file']}, `
      + `run records ${counts['run-record']}, ledgers ${LEDGERS.map((k) => `${k} ${counts[k]}`).join(' ')}, `
      + `human-steps bytes ${bytes['human-steps']}, engine calls ${calls.length}`);
    measured.push({ row: rows.at(-1)!, counts, calls, wall: spent.wall });
  }
  // Every iteration measured before any is judged, so a red run prints all five.
  for (const row of rows) console.log(`# EO-1 ${row}`);
  for (const { row, counts, calls, wall } of measured) {
    assert.ok(counts['run-file'] <= MAX_RUN_FILES, `${row} — over ${MAX_RUN_FILES} run files parsed`);
    assert.ok(counts['run-record'] <= MAX_RUN_RECORDS, `${row} — over ${MAX_RUN_RECORDS} run records handed out`);
    for (const kind of LEDGERS) assert.equal(counts[kind], 0, `${row} — a ${kind} read with no stamp moved`);
    assert.deepEqual(calls, [], `${row} — engine calls for plans whose revision did not move:\n  ${calls.join('\n  ')}`);
    assert.ok(wall < WALL_BUDGET_MS, `${row} — over ${WALL_BUDGET_MS} ms of wall time`);
  }
  const ms = median(cpu);
  console.log(`# EO-1 median ${ms.toFixed(0)} ms CPU of ${cpu.map((c) => c.toFixed(0)).join(', ')}`);
  assert.ok(ms < CPU_BUDGET_MS, `one run event cost ${ms.toFixed(0)} ms of CPU (median of ${cpu.map((c) => c.toFixed(0)).join(', ')}) — over ${CPU_BUDGET_MS}`);
});

test('EO-2: a run\'s stream and progress lines move no inbox revision and emit no inbox tick; its state does', async (t) => {
  const estate = buildEstate({ plans: 6, closed: 3, runs: { finished: 3, stopped: 2, waiting: 1 }, runBytes: [2_000, 4_000], issueLedgers: 2, rulingLedgers: 2, mailboxes: 2, humanStepsBytes: 4_000, handledRows: 4 });
  t.after(() => estate.cleanup());
  // Only this test moves the inbox from here (#700): the boot pass's decisions
  // are awaited, its clocks, its watcher and the account registry's refresh are
  // stopped, and every tick they owed has fired — under load each of them landed
  // inside the window below, and its move was charged to the stream lines.
  let held: ReturnType<typeof holdBoot> = { decisions: [] };
  const svc = boot(estate, (opening) => { held = holdBoot(opening); });
  t.after(() => svc.close());
  const clocks = svc as unknown as InboxClocks;
  await quietInbox(svc, held);
  await builds(svc);
  await buildsLanded(svc, 'the builds');

  const revision = () => clocks.inboxRevision;
  let ticks = 0;
  const off = svc.onEvent((event) => { if (event === 'inbox') ticks++; });
  t.after(off);

  const run = estate.runs.find((r) => r.status === 'halted')!;
  const before = revision();
  for (let i = 0; i < 100; i++) svc.emit('run:stream', { slug: run.slug, runId: run.id, phase: 1, line: `tool call ${i}` });
  for (let i = 0; i < 30; i++) svc.emit('run:progress', { slug: run.slug, runId: run.id, phase: 1, tokens: i * 1_000 });
  assert.equal(clocks.inboxTimer, null, 'a stream or progress line scheduled an inbox tick');
  await sleep(600); // past the 400 ms debounce
  console.log(`# EO-2 130 stream/progress events: inbox revision +${revision() - before}, ${ticks} inbox ticks`);
  assert.equal(revision() - before, 0, 'a stream or progress line moved the inbox revision');
  assert.equal(ticks, 0, 'a stream or progress line scheduled an inbox tick');

  const state = loadRun(estate.root, run.slug, run.id, null) as RunState;
  svc.emit('run:state', { state });
  assert.equal(revision() - before, 1, 'a run:state event moves the inbox revision once');
  assert.notEqual(clocks.inboxTimer, null, 'a run:state event schedules an inbox tick');
  await ticksFired(svc, 'the run:state event');
  assert.equal(ticks, 1, 'a run:state event schedules one inbox tick');
});
