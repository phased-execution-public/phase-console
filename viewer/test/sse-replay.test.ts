/**
 * "Reconnecting" is not a loop (steady-console phase 7, register N-58).
 *
 * The hub's console logged 17 "Reconnecting" loops of 3–8 minutes and 2,006
 * dropped clients. Each began the same way: a `run:run` frame carried the
 * whole run record — 913 KB for one run — and a browser that came back with
 * `Last-Event-ID` was handed the last 200 events at once, every run frame
 * whole, past the writer's 4 MiB cap. The writer retired it as a slow client,
 * the browser reconnected with the same id, and the replay began again.
 *
 * The protocol under test:
 *
 *   - a `run:run` or `run:state` frame on the wire is `{ runId, slug, rev,
 *     summary }` — the run's slim row and a per-run revision — never the
 *     record, and the event log keeps that form, never the record by
 *     reference; in-process listeners still receive the record;
 *   - a replay carries the newest run frame per run, and nothing older;
 *   - a replay that would pass 1 MiB is ONE `reset` event `{ cursor }`, the
 *     socket stays open, and the line `sse.replay-reset` says so;
 *   - every stream begins with `retry: 5000`.
 *
 * Driven through the real `handleApi` and a real `Service` over phase 6's
 * estate generator, with a run file of ~900 KB.
 */

import './state-sandbox.ts';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { handleApi } from '../server/api/routes.ts';
import { invalidate } from '../server/engine.ts';
import { recent } from '../server/log.ts';
import { SLIM_RUN_FIELDS } from '../server/runs-projection.ts';
import { loadRun, type RunState } from '../server/runner/state.ts';
import { Service } from '../server/service.ts';
import { buildEstate } from './fixtures/estate.ts';

process.env.PHASE_CONSOLE_LOG = '';

/** The frame ceiling exit criterion 2 names, and the replay budget the plan sets (a quarter of the 4 MiB cap). */
const FRAME_MAX_BYTES = 64 * 1024;
const REPLAY_MAX_BYTES = 1024 * 1024;
const RUN_FRAMES = new Set(['run:run', 'run:state']);

type Frame = { id: number | null; event: string; data: Record<string, unknown>; bytes: number };

/** The frames in what was written, parsed — a chunk may hold several, and `retry:` or a ping holds none. */
function framesOf(body: string): Frame[] {
  const out: Frame[] = [];
  for (const block of body.split('\n\n')) {
    const m = /^(?:id: (\d+)\n)?event: ([^\n]+)\ndata: ([^\n]*)$/.exec(block);
    if (!m) continue;
    out.push({
      id: m[1] === undefined ? null : Number(m[1]),
      event: m[2]!,
      data: JSON.parse(m[3]!) as Record<string, unknown>,
      bytes: Buffer.byteLength(`${block}\n\n`),
    });
  }
  return out;
}

type Stream = {
  body(): string;
  frames(event?: string): Frame[];
  ended(): boolean;
  close(): void;
};

/** `GET /events…` through the router, held open until `close()`. */
async function open(service: Service, query = '', headers: Record<string, string> = {}): Promise<Stream> {
  const closers: (() => void)[] = [];
  const chunks: string[] = [];
  const req = {
    method: 'GET',
    url: `/events${query}`,
    headers: { host: '127.0.0.1:4130', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    on(event: string, fn: () => void) { if (event === 'close') closers.push(fn); return req; },
  };
  const res = {
    req,
    writableLength: 0,
    writableEnded: false,
    destroyed: false,
    writeHead() { return res; },
    write(chunk: string) { chunks.push(chunk); return true; },
    end() { res.writableEnded = true; },
    destroy() { res.destroyed = true; },
    on(event: string, fn: () => void) { if (event === 'close') closers.push(fn); return res; },
  };
  await handleApi({ service } as never, req as never, res as never, new URL(`http://127.0.0.1:4130/events${query}`));
  const body = () => chunks.join('');
  return {
    body,
    frames: (event?: string) => framesOf(body()).filter((f) => event === undefined || f.event === event),
    ended: () => res.writableEnded || res.destroyed,
    close() { for (const fn of closers) fn(); },
  };
}

function boot(): { svc: Service; runs: RunState[]; cleanup: () => void } {
  const estate = buildEstate({
    plans: 6, closed: 2, phases: [6, 10],
    runs: { finished: 3, stopped: 2, waiting: 1 },
    runBytes: [880_000, 920_000],
    issueLedgers: 0, rulingLedgers: 0, mailboxes: 0, humanStepsBytes: 0, openSteps: 0, handledRows: 0,
  });
  invalidate();
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, converge: false,
    scriptsDir: estate.scriptsDir, logFile: null,
  } as never);
  svc.push.announce = () => null;
  assert.equal(svc.open(estate.root).ok, true);
  const runs = estate.runs
    .map((run) => loadRun(estate.root, run.slug, run.id, null) as RunState)
    .filter(Boolean);
  assert.ok(runs.length >= 4, 'the estate wrote its runs');
  const biggest = Math.max(...estate.runs.map((run) => run.bytes));
  assert.ok(biggest > 850_000, `a run file near 900 KB is on disk (${biggest} B)`);
  return { svc, runs, cleanup: () => { svc.close(); estate.cleanup(); } };
}

/** The wire form's contract, checked on one frame. */
function assertRunFrame(frame: Frame, runs: readonly RunState[]): void {
  assert.ok(frame.bytes < FRAME_MAX_BYTES, `${frame.event} #${frame.id} is ${frame.bytes} B on the wire`);
  const { runId, slug, rev, summary } = frame.data as { runId?: unknown; slug?: unknown; rev?: unknown; summary?: Record<string, unknown> };
  assert.equal(typeof runId, 'string', `${frame.event} carries runId`);
  const run = runs.find((one) => one.id === runId);
  assert.ok(run, `${frame.event} names a run of the estate`);
  assert.equal(slug, run.slug, `${frame.event} carries the run's slug`);
  assert.ok(Number.isInteger(rev) && (rev as number) > 0, `${frame.event} carries a revision`);
  assert.ok(summary && typeof summary === 'object', `${frame.event} carries a summary`);
  assert.equal(summary.id, run.id);
  for (const field of SLIM_RUN_FIELDS) assert.ok(field in summary, `the summary is the slim row: ${field}`);
  assert.equal('state' in frame.data, false, 'no whole record rides the frame');
}

test('SR-1: a run frame on the wire is the run summary and a revision — under 64 KiB for a 900 KB run, live and replayed', async (t) => {
  const { svc, runs, cleanup } = boot();
  t.after(cleanup);

  // In-process listeners still receive the record itself.
  const inProcess: unknown[] = [];
  const off = svc.onEvent((event, data) => { if (RUN_FRAMES.has(event)) inProcess.push(data); });
  t.after(off);

  const stream = await open(svc);
  t.after(() => stream.close());
  const before = svc.eventCursor;
  for (const run of runs) {
    svc.emit('run:run', { state: run });
    svc.emit('run:state', { state: run });
  }
  svc.emit('run:state', { state: runs[0] });

  const live = stream.frames().filter((f) => RUN_FRAMES.has(f.event));
  assert.equal(live.length, runs.length * 2 + 1, 'every run frame reached the open stream');
  for (const frame of live) assertRunFrame(frame, runs);
  const largest = Math.max(...live.map((f) => f.bytes));
  console.log(`# SR-1: ${live.length} run frames live, the largest ${largest} B (record files ${runs.length}, up to ~900 KB)`);

  // The revision moves per run on every such emit.
  const revs = live.filter((f) => f.data.runId === runs[0]!.id).map((f) => f.data.rev as number);
  assert.deepEqual(revs, [...revs].sort((a, b) => a - b), 'a run\'s revisions only climb');
  assert.equal(new Set(revs).size, revs.length, 'every frame of one run has its own revision');

  // The log keeps the wire form, never the record by reference.
  for (const entry of svc.eventsSince(before)) {
    if (!RUN_FRAMES.has(entry.event)) continue;
    assert.equal('state' in (entry.data as object), false, `the log holds ${entry.event} #${entry.id} without the record`);
    assert.ok(Buffer.byteLength(JSON.stringify(entry.data)) < FRAME_MAX_BYTES);
  }

  // A replay carries the same form.
  const again = await open(svc, '', { 'last-event-id': String(before) });
  t.after(() => again.close());
  const replayed = again.frames().filter((f) => RUN_FRAMES.has(f.event));
  assert.ok(replayed.length > 0, 'the reconnect replayed run frames');
  for (const frame of replayed) assertRunFrame(frame, runs);

  assert.equal(inProcess.length, runs.length * 2 + 1);
  for (const data of inProcess) assert.ok((data as { state?: RunState }).state?.phases, 'an in-process listener is handed the record');
});

test('SR-2: a reconnect from 200 events back replays at most one run frame per run, the newest', async (t) => {
  const { svc, runs, cleanup } = boot();
  t.after(cleanup);
  const four = runs.slice(0, 4);
  const start = svc.eventCursor;
  for (let i = 0; i < 200; i++) {
    // Every run gets both kinds of event: the pair index walks the four runs.
    const run = four[(i >> 1) % four.length]!;
    if (i % 2 === 0) svc.emit(i % 4 === 0 ? 'run:run' : 'run:state', { state: run });
    else svc.emit('run:journal', { slug: run.slug, runId: run.id, event: 'phase.progress', n: i });
  }
  assert.equal(svc.eventCursor - start, 200);

  const stream = await open(svc, '', { 'last-event-id': String(svc.eventCursor - 200) });
  t.after(() => stream.close());
  const frames = stream.frames().filter((f) => f.event !== 'hello');
  const runFrames = frames.filter((f) => RUN_FRAMES.has(f.event));
  const perRun = new Map<string, Frame[]>();
  for (const frame of runFrames) perRun.set(frame.data.runId as string, [...(perRun.get(frame.data.runId as string) ?? []), frame]);
  for (const [runId, kept] of perRun) assert.equal(kept.length, 1, `run ${runId} is replayed once, not ${kept.length} times`);
  assert.equal(perRun.size, new Set(four.map((run) => run.id)).size, 'every run that moved is in the replay');

  // The one kept is the newest of that run — the highest revision the log holds.
  const log = svc.eventsSince(start).filter((entry) => RUN_FRAMES.has(entry.event));
  for (const [runId, [kept]] of perRun) {
    const newest = log.filter((entry) => (entry.data as { runId?: string }).runId === runId).at(-1)!;
    assert.equal(kept!.id, newest.id, `run ${runId}'s replayed frame is its newest`);
  }
  // Everything else is replayed whole and in order.
  const journal = frames.filter((f) => f.event === 'run:journal');
  assert.equal(journal.length, 100, 'the other events are all replayed');
  const ids = frames.map((f) => f.id!);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), 'the replay keeps the log\'s order');
  const bytes = frames.reduce((sum, f) => sum + f.bytes, 0);
  console.log(`# SR-2: 200 events back → ${frames.length} frames (${runFrames.length} run frames for ${perRun.size} runs), ${bytes} B`);
});

test('SR-3: a replay past 1 MiB is one reset { cursor } — the socket stays open and the next event arrives', async (t) => {
  const { svc, runs, cleanup } = boot();
  t.after(cleanup);
  const run = runs[0]!;
  const pad = 'x'.repeat(8_000);
  const start = svc.eventCursor;
  for (let i = 0; i < 150; i++) svc.emit('run:journal', { slug: run.slug, runId: run.id, event: 'phase.progress', n: i, pad });
  const cursor = svc.eventCursor;

  const stream = await open(svc, '', { 'last-event-id': String(start) });
  t.after(() => stream.close());
  const frames = stream.frames().filter((f) => f.event !== 'hello');
  assert.equal(frames.length, 1, `one frame instead of the replay: ${frames.map((f) => f.event).join(', ')}`);
  const [reset] = frames;
  assert.equal(reset!.event, 'reset');
  assert.deepEqual(reset!.data, { cursor });
  assert.equal(reset!.id, cursor, 'the reset moves the browser\'s Last-Event-ID to the cursor');
  assert.equal(stream.ended(), false, 'the socket stays open');

  const said = recent(200).filter((entry) => entry.event === 'sse.replay-reset').at(-1);
  assert.ok(said, 'sse.replay-reset is journalled');
  assert.equal(said.data?.events, 150);
  assert.ok((said.data?.bytes as number) > REPLAY_MAX_BYTES, `the bytes that would have been replayed: ${String(said.data?.bytes)}`);

  // The stream is live after the reset: the next event is delivered.
  svc.emit('run:journal', { slug: run.slug, runId: run.id, event: 'phase.progress', n: 151 });
  assert.equal(stream.frames('run:journal').length, 1, 'the live event after the reset arrives');
  assert.equal(stream.ended(), false);
});

test('SR-4: every stream begins with retry: 5000 — a fresh open and a reconnect', async (t) => {
  const { svc, runs, cleanup } = boot();
  t.after(cleanup);
  svc.emit('run:state', { state: runs[0] });
  const fresh = await open(svc);
  t.after(() => fresh.close());
  const back = await open(svc, '?last=0');
  t.after(() => back.close());
  for (const stream of [fresh, back]) {
    assert.match(stream.body(), /^retry: 5000\n/, `the stream opens with the reconnect delay: ${JSON.stringify(stream.body().slice(0, 60))}`);
  }
});
