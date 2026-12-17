/**
 * `GET /api/runs` is bounded (control-tower phase 98; #75's 2026-09-24T17:08:10Z
 * comment).
 *
 * The runs list answers every run of every plan, whole: on the hub 4.9 MB,
 * because a record carries each phase's attempts, rungs, liveness snapshots,
 * notes and manifest. The supervising scripts of #137 read it every 20 seconds
 * to learn one word — is the run paused yet? — and #75's close left it so.
 *
 * RB-1: `?latest=1&slug=<slug>` answers that plan's LATEST run only, and
 *       `?latest=1` one row per plan — in the slim projection.
 * RB-2: the slim projection is status, halt, children, liveness and one word
 *       per phase — a small fraction of the whole list's bytes — and it is what
 *       the long poll answers with, so `run status` and `run wait` print one
 *       shape.
 * RB-3: the slim row carries the run's lifecycle, so `runStatusWord` reads a
 *       paused run asleep on a clock nobody paused as `waiting` off it — the
 *       word every other surface prints since phase 88.
 * RB-4: the bare route is the slim list (steady-console phase 7, N-15): the
 *       whole list was 28 MB on the hub and timed out. Over phase 6's estate
 *       the answer is under 1 MB; whole records are one plan's
 *       (`?view=full&slug=`), `?view=full` alone is refused 400, and
 *       `?latest=1` answers as before.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildEstate } from './fixtures/estate.ts';
import { call, scratch, service } from './verb-harness.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { newRun, phaseRecord, saveRun } = await import('../server/runner/state.ts');
const { SLIM_RUN_FIELDS } = await import('../server/runs-projection.ts');
const { runStatusWord } = await import('../shared/status-vocab.js');

const BETA = `---
slug: beta
created: 2026-09-27
status: active
phases: 1
---

# beta

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | only | — | — | app | it works |

## Phases

### Phase 1 — only
- **Size:** S
`;

/** `count` stored runs of `slug`, oldest first, each record carrying the bulk a real one does. */
function history(root: string, slug: string, count: number, lastStatus: string) {
  const runs = [];
  for (let i = 0; i < count; i += 1) {
    const state = newRun({ slug, root });
    const at = new Date(Date.UTC(2026, 8, 20, 8, i)).toISOString();
    state.createdAt = at;
    state.updatedAt = at;
    state.status = i === count - 1 ? (lastStatus as typeof state.status) : 'finished';
    for (const phase of [1, 2, 3]) {
      const record = phaseRecord(state, phase);
      record.status = 'done';
      // What makes the real list heavy: every record's own history.
      record.note = `attempt notes ${'x'.repeat(4_000)}`;
    }
    saveRun(state);
    runs.push(state);
  }
  return runs;
}

test('RB-1: ?latest=1&slug=<slug> answers that plan\'s latest run alone; ?latest=1 one row per plan', async () => {
  const root = scratch({ beta: BETA });
  const svc = await service(root);
  try {
    const alpha = history(root, 'alpha', 12, 'paused');
    const beta = history(root, 'beta', 3, 'halted');

    const one = await call(svc, 'GET', '/api/runs?latest=1&slug=alpha');
    assert.equal(one.status, 200);
    assert.equal(one.body.length, 1, 'one plan, one row');
    assert.equal(one.body[0].id, alpha.at(-1)!.id, 'the newest run of the plan');
    assert.equal(one.body[0].status, 'paused');

    const each = await call(svc, 'GET', '/api/runs?latest=1');
    assert.deepEqual(
      each.body.map((row: { slug: string; id: string }) => [row.slug, row.id]).sort(),
      [['alpha', alpha.at(-1)!.id], ['beta', beta.at(-1)!.id]].sort(),
      'the latest run of every plan, and nothing older',
    );

    const none = await call(svc, 'GET', '/api/runs?latest=1&slug=nobody');
    assert.deepEqual(none.body, [], 'a plan with no run is an empty list, not an error');
  } finally {
    svc.close();
  }
});

test('RB-2: the slim projection is status, halt, children, liveness and a word per phase — a fraction of the whole list', async () => {
  const root = scratch();
  const svc = await service(root);
  try {
    const runs = history(root, 'alpha', 12, 'halted');
    const latest = runs.at(-1)!;
    latest.halt = { reason: 'verification failed', phase: 2, kind: 'verify-failed' } as typeof latest.halt;
    saveRun(latest);

    const whole = await call(svc, 'GET', '/api/runs?view=full&slug=alpha');
    const started = performance.now();
    const slim = await call(svc, 'GET', '/api/runs?latest=1&slug=alpha');
    const tookMs = performance.now() - started;

    const row = slim.body[0];
    assert.deepEqual(Object.keys(row).sort(), [...SLIM_RUN_FIELDS].sort(), 'the slim shape, exactly');
    assert.equal(row.status, 'halted');
    assert.equal(row.halt.kind, 'verify-failed');
    assert.deepEqual(row.children, {});
    assert.ok(Array.isArray(row.liveness));
    assert.deepEqual(row.phases, { 1: 'done', 2: 'done', 3: 'done' }, 'one word per phase — not the phase records');
    assert.equal(JSON.stringify(row).includes('attempt notes'), false, 'no record bulk rides the slim row');

    assert.ok(whole.bytes > 100_000, `the whole list is the heavy one (${whole.bytes} B)`);
    assert.ok(slim.bytes * 50 < whole.bytes, `slim ${slim.bytes} B against the whole ${whole.bytes} B`);
    assert.ok(tookMs < 500, `the bounded read answered in ${tookMs.toFixed(1)} ms`);

    // `?view=slim` is the same shape over every run.
    const every = await call(svc, 'GET', '/api/runs?view=slim');
    assert.equal(every.body.length, 12);
    for (const one of every.body) assert.deepEqual(Object.keys(one).sort(), [...SLIM_RUN_FIELDS].sort());

    // The long poll answers with the very same row.
    const waited = await call(svc, 'GET', '/api/run/alpha/wait?for=status:halted&timeout=1');
    assert.equal(waited.status, 200);
    assert.deepEqual(waited.body.run, row, 'run wait prints what run status prints');
  } finally {
    svc.close();
  }
});

test('RB-3: a paused run asleep on a clock nobody paused reads `waiting` off its slim row through runStatusWord — the word every surface prints (phase 88, #148)', async () => {
  const root = scratch({ beta: BETA });
  const svc = await service(root);
  try {
    const [asleep] = history(root, 'alpha', 1, 'paused');
    asleep.stoppedBy = 'system';
    asleep.waitReason = 'usage-limit';
    asleep.waitUntil = new Date(Date.now() + 3_600_000).toISOString();
    saveRun(asleep);
    const [held] = history(root, 'beta', 1, 'paused');
    held.stoppedBy = 'operator';
    saveRun(held);

    const slim = await call(svc, 'GET', '/api/runs?view=slim');
    const rowOf = (id: string) => slim.body.find((one: { id: string }) => one.id === id);
    assert.equal(rowOf(asleep.id).status, 'paused', 'the stored word stands — the resume machinery keys on it');
    assert.equal(rowOf(asleep.id).lifecycle.state, 'waiting');
    assert.equal(runStatusWord(rowOf(asleep.id)), 'waiting');
    assert.equal(runStatusWord(rowOf(held.id)), 'paused', "a person's pause is still a pause");
  } finally {
    svc.close();
  }
});

test('RB-4: the bare route is the slim list — the estate\'s answer under 1 MB; whole records are one plan\'s; ?view=full alone is 400; ?latest=1 unchanged (N-15)', async (t) => {
  const estate = buildEstate();
  t.after(() => estate.cleanup());
  const { invalidate } = await import('../server/engine.ts');
  const { Service } = await import('../server/service.ts');
  invalidate();
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, converge: false,
    scriptsDir: estate.scriptsDir, logFile: null,
  } as never);
  svc.push.announce = () => null;
  assert.equal(svc.open(estate.root).ok, true);
  t.after(() => svc.close());
  const onDisk = estate.runs.reduce((sum, run) => sum + run.bytes, 0);

  const bare = await call(svc, 'GET', '/api/runs');
  assert.equal(bare.status, 200);
  assert.equal(bare.body.length, estate.runs.length, 'every run of every plan');
  for (const row of bare.body) assert.deepEqual(Object.keys(row).sort(), [...SLIM_RUN_FIELDS].sort(), 'a slim row');
  assert.ok(bare.bytes < 1_000_000, `the bare list is ${bare.bytes} B for ${estate.runs.length} runs (${onDisk} B on disk)`);
  console.log(`# RB-4: GET /api/runs → ${bare.body.length} slim rows, ${bare.bytes} B (run files ${(onDisk / 1e6).toFixed(1)} MB)`);

  const alias = await call(svc, 'GET', '/api/runs?view=slim');
  assert.deepEqual(alias.body.map((row: { id: string }) => row.id), bare.body.map((row: { id: string }) => row.id), '?view=slim is its alias');

  const slug = estate.runs[0]!.slug;
  const mine = estate.runs.filter((run) => run.slug === slug);
  const whole = await call(svc, 'GET', `/api/runs?view=full&slug=${slug}`);
  assert.equal(whole.status, 200);
  assert.deepEqual(whole.body.map((run: { id: string }) => run.id).sort(), mine.map((run) => run.id).sort(), 'that plan\'s runs, and no other');
  for (const run of whole.body) {
    assert.equal(run.slug, slug);
    assert.ok(Array.isArray(run.undriven) && run.verifying && typeof run.verifying === 'object', 'the whole route\'s readings ride it');
    for (const record of Object.values(run.phases as Record<string, unknown>)) assert.equal(typeof record, 'object', 'a phase is its whole record');
  }

  const refused = await call(svc, 'GET', '/api/runs?view=full');
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, 'the whole records are one plan\'s: add &slug=<plan>');

  const latest = await call(svc, 'GET', `/api/runs?latest=1&slug=${slug}`);
  assert.equal(latest.status, 200);
  assert.equal(latest.body.length, 1, '?latest=1 is one plan\'s latest run, as before');
  assert.deepEqual(Object.keys(latest.body[0]).sort(), [...SLIM_RUN_FIELDS].sort());
});

test('RB-5 (#483): slimRun carries every open phase withdrawn from the queue — its phase, moment, author and reason — and nothing for a done one', async () => {
  const { slimRun } = await import('../server/runs-projection.ts');
  const run = newRun({ slug: 'demo', root: scratch(), autonomy: 'keep-going' } as never);
  phaseRecord(run, 2).queueControl = { withdrawn: { at: '2026-10-28T22:26:47.000Z', by: 'script', reason: 'docker is down' } };
  phaseRecord(run, 4).status = 'done';
  phaseRecord(run, 4).queueControl = { withdrawn: { at: '2026-10-28T22:26:47.000Z', by: 'operator' } };
  const slim = slimRun(run, []);
  assert.ok((SLIM_RUN_FIELDS as readonly string[]).includes('withdrawn'));
  assert.deepEqual(slim.withdrawn, [{ phase: 2, at: '2026-10-28T22:26:47.000Z', by: 'script', reason: 'docker is down' }]);
});

/**
 * RB-6 (steady-console phase 23, N-14): the slim row reads each record against
 * the board the service holds. Measured: the live list's P14 and P18 read
 * `failed` while phase-graph read both done. A record the reconcile would
 * close prints `done`; one this run's own §Verification proved red stays
 * `failed`, and says why.
 */
test('RB-6 (N-14): a failed no-handoff record the board reads done prints done; a red verification that ran stays failed with redOnDone', async () => {
  const { slimRun } = await import('../server/runs-projection.ts');
  const run = newRun({ slug: 'demo', root: scratch(), autonomy: 'keep-going' } as never);
  const at = '2026-12-06T05:10:00.000Z';
  const stale = phaseRecord(run, 14);
  stale.status = 'failed';
  stale.halt = { kind: 'no-handoff', reason: 'the session ended without a handoff', at };
  const proved = phaseRecord(run, 18);
  proved.status = 'failed';
  proved.halt = { kind: 'verify-failed', reason: 'phase 18 did not verify', at };
  proved.verification = { ok: false, ran: [{ command: 'pnpm test', ok: false, code: 1, ms: 9_000, output: 'FAIL' }] } as never;
  const open = phaseRecord(run, 20);
  open.status = 'failed';

  const slim = slimRun(run, [], Date.parse(at), new Set([14, 18]));
  assert.equal(slim.phases['14'], 'done', 'the board has moved on and the reconcile would close it: the row says so now');
  assert.equal(slim.records['14'], undefined, 'and carries no recovery facts for a phase settled well');
  assert.equal(slim.phases['18'], 'failed', 'its own verification ran red — the board is reading the handoff it contradicted');
  assert.equal(slim.records['18'].redOnDone, true);
  assert.equal(slim.phases['20'], 'failed', 'a phase the board does not read done keeps its word');
  assert.equal(slim.records['20'].redOnDone, undefined);

  const bare = slimRun(run, [], Date.parse(at));
  assert.equal(bare.phases['14'], 'failed', 'with no board held, the record\'s own word');
  assert.equal(bare.records['18'].redOnDone, undefined);
});
