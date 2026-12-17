/**
 * The run index (steady-console phase 6, N-56): which runs a plan has, and what
 * each ended as, without parsing a run file to find out.
 *
 *   RI-1  after its cold pass the index answers a plan's runs, its latest run
 *         and its generation with no file read;
 *   RI-2  a save in this process reaches it from memory — the summary moves,
 *         the generation moves, nothing is read;
 *   RI-3  a write by another process is seen within one restat, and only the
 *         file that moved is parsed again; a file that went is dropped;
 *   RI-4  `latestRun` parses exactly one file, and picks the run `listRuns`
 *         would have picked;
 *   RI-5  the index and the inbox agree on which runs hold a person to an
 *         errand (`isDueErrand`), so the inbox's narrowed run list keeps every
 *         run whose errand it raises.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readCounts, resetReadCounts } from '../server/read-meter.ts';
import {
  RUN_INDEX_RESTAT_MS, canRaise, forgetRunIndex, isDueErrand, latestRunId, runIndexGeneration, runSummaries, setRunIndexRestat,
} from '../server/runner/run-index.ts';
import { runFile } from '../server/runner/run-paths.ts';
import {
  clearRunFileCache, latestRun, listRuns, newRun, phaseRecord, saveRun, setPersistFullEvery, type RunState,
} from '../server/runner/state.ts';

process.env.PHASE_CONSOLE_LOG = '';
setPersistFullEvery(0); // every save a whole file: "another process" below rewrites the base alone

const SLUG = 'indexed';

/** Six runs of one plan: four finished, one halted, the newest finished — created a day apart. */
function estate(root: string): RunState[] {
  const runs: RunState[] = [];
  const statuses = ['finished', 'finished', 'halted', 'finished', 'finished', 'finished'] as const;
  statuses.forEach((status, i) => {
    const state = newRun({ slug: SLUG, root });
    state.createdAt = new Date(Date.parse('2026-11-01T00:00:00Z') + i * 86_400_000).toISOString();
    const rec = phaseRecord(state, 1);
    rec.status = 'done';
    rec.startedAt = state.createdAt;
    rec.endedAt = new Date(Date.parse(state.createdAt) + 3_600_000).toISOString();
    state.status = status;
    if (status === 'halted') state.halt = { at: state.createdAt, reason: 'stopped by the operator', kind: 'operator-stop' } as RunState['halt'];
    saveRun(state);
    runs.push(state);
  });
  return runs;
}

function fresh(t: { after: (fn: () => void) => void }): { root: string; runs: RunState[] } {
  const root = mkdtempSync(join(tmpdir(), 'pc-run-index-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runs = estate(root);
  forgetRunIndex();
  clearRunFileCache();
  setRunIndexRestat(RUN_INDEX_RESTAT_MS);
  return { root, runs };
}

test('RI-1: after its cold pass the index answers runs, the latest and the generation with no file read', (t) => {
  const { root, runs } = fresh(t);
  resetReadCounts();
  const cold = runSummaries(root, SLUG);
  assert.equal(readCounts()['run-file'], 6, 'the cold pass parses each run file once');
  assert.deepEqual(cold.map((run) => run.id), [...runs].reverse().map((run) => run.id), 'newest first, as listRuns answers');
  assert.equal(cold.find((run) => run.status === 'halted')?.haltKind, 'operator-stop');
  assert.deepEqual(cold[0]!.phases['1'], { phase: 1, status: 'done', startedAt: runs[5]!.createdAt, endedAt: cold[0]!.phases['1']!.endedAt });

  resetReadCounts();
  const generation = runIndexGeneration(root, SLUG);
  for (let i = 0; i < 10; i++) {
    assert.equal(runSummaries(root, SLUG).length, 6);
    assert.equal(latestRunId(root, SLUG), runs[2]!.id, 'the newest run not finished');
    assert.equal(runIndexGeneration(root, SLUG), generation, 'nothing moved, so neither did the generation');
  }
  assert.equal(readCounts()['run-file'], 0, 'thirty questions, no file read');
  assert.equal(readCounts()['run-record'], 0, 'and no record handed out');
});

test('RI-2: a save reaches the index from memory — the summary and the generation move, nothing is read', (t) => {
  const { root, runs } = fresh(t);
  runSummaries(root, SLUG);
  const before = runIndexGeneration(root, SLUG);
  const halted = runs[2]!;
  halted.status = 'finished';
  halted.halt = null;
  resetReadCounts();
  saveRun(halted);
  const after = runSummaries(root, SLUG);
  assert.equal(readCounts()['run-file'], 0, 'a save is taken from memory');
  assert.equal(after.find((run) => run.id === halted.id)?.status, 'finished');
  assert.ok(runIndexGeneration(root, SLUG) > before, 'the generation moved');
  assert.equal(latestRunId(root, SLUG), runs[5]!.id, 'nothing unfinished now: the newest');
});

test('RI-3: another process\'s write is seen within one restat, only the moved file parsed; a removed file is dropped', async (t) => {
  const { root, runs } = fresh(t);
  runSummaries(root, SLUG);
  const target = runs[0]!;
  const file = runFile(root, SLUG, target.id);
  const record = JSON.parse(readFileSync(file, 'utf8')) as RunState;
  record.status = 'halted';
  record.updatedAt = new Date().toISOString();
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  resetReadCounts();
  assert.equal(runSummaries(root, SLUG).find((run) => run.id === target.id)?.status, 'finished', 'inside the minute, the index has not looked');
  assert.equal(readCounts()['run-file'], 0);

  setRunIndexRestat(40);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const generation = runIndexGeneration(root, SLUG);
  assert.equal(readCounts()['run-file'], 1, 'one restat parses the one file that moved');
  assert.equal(runSummaries(root, SLUG).find((run) => run.id === target.id)?.status, 'halted', 'the other process\'s write is seen');

  rmSync(runFile(root, SLUG, runs[1]!.id));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(runSummaries(root, SLUG).length, 5, 'a removed run is dropped at the next restat');
  assert.ok(runIndexGeneration(root, SLUG) > generation);
  assert.equal(RUN_INDEX_RESTAT_MS, 60_000, 'the index restats once a minute');
  setRunIndexRestat(RUN_INDEX_RESTAT_MS);
});

test('RI-4: latestRun parses exactly one file and picks what listRuns would pick', (t) => {
  const { root, runs } = fresh(t);
  runSummaries(root, SLUG); // the cold pass — opening the console
  clearRunFileCache();
  resetReadCounts();
  const latest = latestRun(root, SLUG, null);
  assert.equal(readCounts()['run-file'], 1, 'one file parsed');
  assert.equal(latest?.id, runs[2]!.id);
  const listed = listRuns(root, SLUG, null);
  assert.equal(latest?.id, (listed.find((run) => run.status !== 'finished') ?? listed[0])?.id, 'the pick listRuns makes');
});

test('RI-5: the index and the inbox agree on a due errand', () => {
  assert.equal(isDueErrand('3', { errand: { phase: 3 } as never }), true, 'a phase errand, due');
  assert.equal(isDueErrand('3', { errand: { phase: 3, upcoming: true } as never }), false, 'not due yet: the ledger\'s Coming up row');
  assert.equal(isDueErrand('run', { errand: { phase: 0 } as never }), false, 'a non-phase key');
  assert.equal(isDueErrand('3', { errand: null }), false);
  assert.equal(canRaise({ status: 'finished', resolved: false, errand: false }), false, 'finished, no errand: nothing to raise');
  assert.equal(canRaise({ status: 'finished', resolved: true, errand: true }), true, 'an errand raises whatever the run says');
  assert.equal(canRaise({ status: 'halted', resolved: false, errand: false }), true, 'stopped and not dealt with');
  assert.equal(canRaise({ status: 'halted', resolved: true, errand: false }), false, 'resolved');
});
