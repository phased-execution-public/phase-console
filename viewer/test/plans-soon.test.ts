/**
 * `GET /api/plans` never waits on a board (steady-console phase 43, #684).
 *
 * On 2026-12-10 the hub (10 lanes, load 57–110) took 193 s to answer the plan
 * list: it awaited every open plan's board, and the Your-turn tab could not
 * paint while the browser's six connections waited on it.
 *
 *   PS-1  a cold start with every board read held answers the ROSTER within
 *         500 ms — each phased plan `boardPending`, its progress unknown and
 *         its numbers null, never 0 — and ONE `boards` tick when they land;
 *   PS-2  with a last good board for every plan and every board read held for
 *         60 s, the list answers within 500 ms on those boards, marked stale,
 *         then one `boards` tick, after which the list is this revision's;
 *   PS-3  a plan's own read and the list share one engine answer per plan
 *         revision.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { invalidate } from '../server/engine.ts';
import { INBOX_SOON_MS, Service } from '../server/service.ts';
import type { PlanSummary } from '../server/service-core.ts';
import { buildEstate } from './fixtures/estate.ts';

process.env.PHASE_CONSOLE_LOG = '';

/** The bound #684 asks for. */
const ANSWER_MS = 500;
/** How long a held board read waits at most — the issue's 60 s, released early by the test. */
const HOLD_MS = 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function estate() {
  return buildEstate({
    plans: 10, closed: 2, phases: [4, 8],
    runs: { finished: 3, stopped: 1, waiting: 1 }, runBytes: [4_000, 12_000],
    issueLedgers: 1, rulingLedgers: 1, mailboxes: 1, humanStepsBytes: 5_000, openSteps: 1, handledRows: 3,
  });
}

function boot(root: string, scriptsDir: string): Service {
  invalidate();
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, converge: false, scriptsDir, logFile: null,
  } as never);
  svc.push.announce = () => null;
  assert.equal(svc.open(root).ok, true);
  return svc;
}

/** Hold every board read this service starts from now on, until `release()` (or `HOLD_MS`). */
function holdBoards(svc: Service): { release: () => void; reads: () => number } {
  const internals = svc as unknown as { board(slug: string): Promise<unknown> };
  const original = internals.board;
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
    setTimeout(resolve, HOLD_MS).unref();
  });
  let reads = 0;
  internals.board = async function (this: unknown, slug: string) {
    reads += 1;
    await held;
    return original.call(this, slug);
  };
  return { release: () => { release(); internals.board = original; }, reads: () => reads };
}

function ticks(svc: Service): { count: () => number; landed: () => Promise<void> } {
  let seen = 0;
  let wake: () => void = () => undefined;
  svc.onEvent((event) => {
    if (event !== 'boards') return;
    seen += 1;
    wake();
  });
  return {
    count: () => seen,
    landed: () => (seen ? Promise.resolve() : new Promise<void>((resolve) => { wake = resolve; })),
  };
}

async function list(svc: Service): Promise<{ plans: PlanSummary[]; ms: number }> {
  const started = performance.now();
  const answer = await svc.plansEntity(false);
  return { plans: answer.value, ms: performance.now() - started };
}

const phasedOpen = (svc: Service): string[] =>
  (svc.store?.list() ?? []).filter((record) => record.plan?.phased).map((record) => record.slug).sort();

test('PS-1 (#684): a cold start with every board read held answers the roster at once, and ticks once when the boards land', async (t) => {
  const fixture = estate();
  t.after(() => fixture.cleanup());
  const svc = boot(fixture.root, fixture.scriptsDir);
  t.after(() => svc.close());
  const hold = holdBoards(svc);
  t.after(() => hold.release());
  const boards = ticks(svc);

  const first = await list(svc);
  assert.ok(first.ms < ANSWER_MS + INBOX_SOON_MS, `the roster answered in ${first.ms.toFixed(0)} ms with every board held`);
  assert.ok(hold.reads() > 0, 'the boards are being read behind it');
  const pending = first.plans.filter((plan) => plan.boardPending);
  assert.ok(pending.length > 0, 'phased plans are roster rows');
  for (const plan of pending) {
    assert.equal(plan.progress, 'unknown', `${plan.slug}: progress unknown`);
    assert.equal(plan.done, null, `${plan.slug}: nothing read, nothing claimed`);
    assert.equal(plan.percent, null);
    assert.equal(plan.engineError, undefined, `${plan.slug}: a board being read is no engine error`);
    // The list's identity of a plan is its slug (its file, `docs/plans/<slug>.md`) and its title.
    assert.ok(plan.slug && typeof plan.title === 'string', `${plan.slug}: names its plan`);
  }
  const second = await list(svc);
  assert.ok(second.ms < ANSWER_MS + INBOX_SOON_MS, 'a second read while held answers as soon');

  hold.release();
  await boards.landed();
  await sleep(50);
  assert.equal(boards.count(), 1, 'ONE boards tick for every read the boards were awaited by');
  const landed = await list(svc);
  assert.equal(landed.plans.filter((plan) => plan.boardPending).length, 0, 'after the tick the list is read');
  assert.ok(landed.plans.every((plan) => plan.progress !== 'unknown'), 'and every board answered');
});

test('PS-2 (#684): with every board read held for 60 s, the list answers its last good boards within 500 ms, then one tick', async (t) => {
  const fixture = estate();
  t.after(() => fixture.cleanup());
  const svc = boot(fixture.root, fixture.scriptsDir);
  t.after(() => svc.close());
  const warm = await list(svc);
  assert.ok(warm.plans.length > 0 && warm.plans.every((plan) => !plan.boardPending), 'the last good list, read');

  // The boards move on (a revision the console has not read) and every read of them is held.
  const internals = svc as unknown as { boards: Map<string, unknown>; plansMemos: { clear(): void } };
  internals.boards.clear();
  internals.plansMemos.clear();
  const hold = holdBoards(svc);
  t.after(() => hold.release());
  const boards = ticks(svc);

  const soon = await list(svc);
  assert.ok(soon.ms < ANSWER_MS + INBOX_SOON_MS, `answered in ${soon.ms.toFixed(0)} ms with every board held`);
  assert.equal(soon.plans.length, warm.plans.length, 'every plan is listed');
  const phased = soon.plans.filter((plan) => phasedOpen(svc).includes(plan.slug));
  assert.ok(phased.length > 0 && phased.every((plan) => plan.boardStale && !plan.boardPending),
    'each on its last good board, marked stale — never the roster when a board was read before');
  assert.deepEqual(phased.map((plan) => plan.done), warm.plans.filter((plan) => phasedOpen(svc).includes(plan.slug)).map((plan) => plan.done),
    'with the numbers that board read');

  hold.release();
  await boards.landed();
  await sleep(50);
  assert.equal(boards.count(), 1, 'one boards tick');
  const fresh = await list(svc);
  assert.ok(fresh.plans.every((plan) => !plan.boardStale), 'the list after the tick is this revision\'s');
});

test('PS-3 (#684): a plan\'s own read and the list share one engine answer per plan revision', async (t) => {
  const fixture = estate();
  t.after(() => fixture.cleanup());
  const svc = boot(fixture.root, fixture.scriptsDir);
  t.after(() => svc.close());
  const read = svc as unknown as { boardsLanded: number };
  const before = read.boardsLanded;
  const slug = phasedOpen(svc)[0]!;
  await Promise.all([svc.summaries(), svc.detail(slug), svc.summaries(), svc.detail(slug)]);
  assert.equal(read.boardsLanded - before, phasedOpen(svc).length, 'one engine read per plan, whoever asked first and however many asked');
  await svc.detail(slug);
  await svc.summaries();
  assert.equal(read.boardsLanded - before, phasedOpen(svc).length, 'and none again at the same revisions');
});
