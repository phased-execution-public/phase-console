/**
 * A hinted phase's why names its real holder (steady-console phase 47, #689).
 *
 * A phase a person re-boarded and the run has not boarded yet is listed on the
 * queue as hinted, with one sentence saying why. That sentence used to be a
 * default — "re-boarded, and waiting for one of its run's lanes" — whatever
 * held the phase, so an operator looked for a lane holder that did not exist
 * while the machine-load guard was the one holding it. One composer
 * (`hintedHolderOf` → `hintedHolderWords`, `shared/queue-model.js`) now picks
 * the holder from what the view knows and words it by its kind; no holder is
 * named by a default sentence.
 *
 *   QW-1  the load guard, with its reading — from the phase's own queue entry,
 *         and from the guard's reading when it has none yet.
 *   QW-2  the session cap: every session is busy, with the count.
 *   QW-3  a same-scope sibling: which phase, on which tree.
 *   QW-4  the run's own lane limit; a heavy seat; nothing at all.
 *   QW-5  the composer, word for word, and the boarding verdict reads it too.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { queueView } from '../server/queue-view.ts';
import type { SchedulerSnapshot } from '../server/runner/scheduler.ts';
import type { RunState } from '../server/runner/state.ts';
import { LOAD_HOLDER, loadReading, loadReason } from '../shared/orchestration-model.js';

const NOW = Date.parse('2026-12-10T23:12:00Z');
const DEFAULT = /waiting for one of its run's lanes/;

/** A snapshot with nothing in it but what a case sets. */
function snap(over: Partial<SchedulerSnapshot> = {}): SchedulerSnapshot {
  return {
    max: 10, live: 6, queued: 0, throttledUntil: null, throttledAccounts: [], grants: [], entries: [],
    guard: true, machine: null, capacity: [], reservations: [], load: null, ...over,
  } as SchedulerSnapshot;
}

const run = (over: Partial<RunState> = {}): RunState =>
  ({ id: 'run-gap', slug: 'gap-closure', status: 'running', phases: {}, maxParallel: 3, ...over }) as unknown as RunState;

const hinted = (over: Record<string, unknown> = {}) => ({
  slug: 'gap-closure', runId: 'run-gap', phase: 19, since: new Date(NOW - 44 * 60_000).toISOString(),
  rung: 're-board', brief: null, by: 'operator', ...over,
});

/** The one hinted row's why, from a view built over these facts. */
function whyOf(snapshot: SchedulerSnapshot, row = hinted(), runs = [run()]): string {
  const view = queueView({ snapshot, hinted: [row], runs, now: NOW });
  assert.equal(view.hinted.length, 1);
  return view.hinted[0]!.why;
}

/** The hub's reading on 2026-12-10 23:12Z: 5-min load 61.4 over its ceiling 56. */
const hot = loadReading({ avg5: 61.4, cores: 14, factor: 2, busy: null });

test('QW-1 (#689): a hinted phase the load guard holds says so, with the reading — never "waiting for one of its run\'s lanes"', () => {
  assert.equal(hot.holding, true, 'the fixture reads over its ceiling');
  // Its own entry is queued behind the guard: the scan's head holder is the truth.
  const entry = {
    id: 'e19', slug: 'gap-closure', runId: 'run-gap', phase: 19, scope: ['public-truth'], since: NOW - 60_000, order: 0,
    waitingOn: [{ kind: 'reserved', slug: LOAD_HOLDER, phase: null, owner: loadReason(hot), scope: ['all'], overlaps: ['all'], clock: true }],
  };
  const queued = whyOf(snap({ load: hot, entries: [entry] as never }));
  assert.match(queued, /held by the load guard/);
  assert.ok(queued.includes('5-min load 61.4'), `the reading is named: ${queued}`);
  assert.doesNotMatch(queued, DEFAULT);

  // No entry yet — the run's fill has not asked — and the guard holds: the reading still names it.
  const unasked = whyOf(snap({ load: hot }));
  assert.match(unasked, /held by the load guard/);
  assert.ok(unasked.includes('5-min load 61.4'));
  assert.doesNotMatch(unasked, DEFAULT);
});

test('QW-2 (#689): a hinted phase the session cap holds says every session is busy, with the count', () => {
  const full = whyOf(snap({ live: 10, max: 10 }));
  assert.match(full, /every session is busy: 10 of 10 lanes/);
  assert.doesNotMatch(full, DEFAULT);
  // …and from its own entry's head holder, the same words.
  const entry = {
    id: 'e19', slug: 'gap-closure', runId: 'run-gap', phase: 19, scope: ['public-truth'], since: NOW, order: 0,
    waitingOn: [{ kind: 'reserved', slug: 'session cap', phase: null, owner: '10 of 10 lanes', scope: ['all'], overlaps: ['all'] }],
  };
  assert.match(whyOf(snap({ live: 10, max: 10, entries: [entry] as never })), /every session is busy: 10 of 10 lanes/);
});

test('QW-3 (#689): a hinted phase behind a same-scope sibling names the sibling and its tree', () => {
  const sibling = { id: 'g7', slug: 'gap-closure', phase: 7, runId: 'run-gap', scope: ['public-truth'], tree: 'pe/gap-closure-p7', at: NOW - 3_600_000 };
  const why = whyOf(snap({ grants: [sibling] }), hinted({ serialBehind: 7 }));
  assert.equal(why, "re-boarded; waiting behind its own run's P7 on the same tree (pe/gap-closure-p7)");
  // A sibling on the run's own checkout: its scope is the tree's name.
  const bare = whyOf(snap({ grants: [{ ...sibling, tree: undefined }] }), hinted({ serialBehind: 7 }));
  assert.equal(bare, "re-boarded; waiting behind its own run's P7 on the same tree (public-truth)");
});

test('QW-4 (#689): the run\'s own lane limit, a heavy seat, and nothing at all — each in its own words', () => {
  const lanes = [1, 2, 3].map((phase) => ({ id: `g${phase}`, slug: 'gap-closure', phase, runId: 'run-gap', scope: [`r${phase}`], at: NOW }));
  assert.equal(whyOf(snap({ grants: lanes })), "re-boarded; all 3 of its run's lanes are busy (3 in flight)");

  const jobs = {
    budget: 2,
    running: [],
    waiting: [{ instance: 'pe-hub', slug: 'gap-closure', phase: 19, purpose: 'baseline', command: 'task verify:local', since: NOW, urgent: false, reason: 'budget' as const, own: true }],
  };
  assert.equal(whyOf(snap({ jobs })), 're-boarded; waiting for a heavy seat: 0 of 2 running, for `task verify:local`');

  const none = whyOf(snap());
  assert.equal(none, "re-boarded; nothing holds it now: it boards at its run's next fill");
  assert.doesNotMatch(none, DEFAULT, 'no holder is named by a default sentence');
});

test('QW-5 (#689): one composer — every kind has words, and the boarding verdict reads the same ones', async () => {
  const model = await import('../shared/queue-model.js');
  const { HINTED_HOLDER_KINDS, hintedHolderWords } = model;
  const samples = {
    load: { kind: 'load', reading: 'the machine is loaded' },
    cap: { kind: 'cap', live: 4, max: 4 },
    machine: { kind: 'machine', words: 'hub (demo P2)' },
    lanes: { kind: 'lanes', busy: 2, max: 2 },
    sibling: { kind: 'sibling', phase: 4, tree: 'pe/demo-p4' },
    heavy: { kind: 'heavy', running: 2, budget: 2 },
    queue: { kind: 'queue', words: 'demo P3 — a live lane' },
    none: { kind: 'none' },
  } as const;
  assert.deepEqual([...HINTED_HOLDER_KINDS].sort(), Object.keys(samples).sort(), 'every kind has a sample here');
  const said = new Set<string>();
  for (const kind of HINTED_HOLDER_KINDS) {
    const words = hintedHolderWords(samples[kind] as never);
    assert.ok(words.length > 10, `${kind} has words`);
    assert.doesNotMatch(words, DEFAULT);
    said.add(words);
  }
  assert.equal(said.size, HINTED_HOLDER_KINDS.length, 'no two kinds read alike');

  // `boardingVerdict` names its serial and lanes holders through the composer.
  const { readFileSync } = await import('node:fs');
  const base = readFileSync(new URL('../server/runner/runner-base.ts', import.meta.url), 'utf8');
  assert.match(base, /owner: hintedHolderWords\(\{ kind: 'sibling'/);
  assert.match(base, /owner: hintedHolderWords\(\{ kind: 'lanes'/);
  assert.doesNotMatch(base, /of this run's lanes are busy`/, 'no second sentence for the same holder');
});
