/**
 * Kept run trees are ONE Your-turn item with a Prune press (steady-console phase 7, N-61, #639).
 *
 * Retention used to warn `retention.oversized` per kept tree, every day, for
 * ever, and nothing the warning said could be pressed. Now the daily sweep
 * keeps the list, the inbox raises one item for it, and Prune removes the trees
 * the way every other sweep does — never forcing a tree that holds work.
 *
 *  - KT-1 the planner raises no `oversized` for run-worktrees and the report lists `keptTrees`
 *  - KT-2 three daily sweeps over one kept tree raise exactly one item and no `retention.oversized` line
 *  - KT-3 Prune removes a clean kept tree and holds a dirty one, naming it
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildInbox } from '../server/inbox.ts';
import {
  RETENTION_DEFAULTS, applyRetention, collectRetention, retentionReport,
} from '../server/retention.ts';
import { ensureMirror, laneNames, pruneKeptRuns, resolveMounts } from '../server/runner/worktree.ts';
import { log } from '../server/log.ts';
import { superRoot } from './lane-harness.ts';

const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 8, 12);

function keptTreeInventory() {
  const base = mkdtempSync(join(tmpdir(), 'n61-kt-'));
  const plan = join(base, 'runs', 'demo');
  const tree = join(plan, 'worktrees', 'aaaaaaaa');
  mkdirSync(join(tree, 'integration'), { recursive: true });
  mkdirSync(plan, { recursive: true });
  writeFileSync(join(plan, 'run-aaaaaaaa.json'), JSON.stringify({
    id: 'aaaaaaaa', status: 'finished', updatedAt: new Date(NOW - 15 * DAY).toISOString(),
  }));
  const at = (NOW - 15 * DAY) / 1000;
  utimesSync(tree, at, at);
  return { base, tree, inventory: collectRetention({
    instanceDir: join(base, 'state'), runsDir: join(base, 'runs'), treeBytes: () => undefined,
    tooLarge: () => true,
  }) };
}

test('KT-1 — a kept finished tree past 14 days is a keptTrees row, never an oversized action', () => {
  const { tree, inventory } = keptTreeInventory();
  const report = retentionReport(inventory, RETENTION_DEFAULTS, NOW);
  assert.deepEqual(report.actions.filter((one) => one.sink === 'run-worktrees'), []);
  assert.equal(report.keptTrees.length, 1);
  const row = report.keptTrees[0]!;
  assert.equal(row.slug, 'demo');
  assert.equal(row.runId, 'aaaaaaaa');
  assert.equal(row.path, tree);
  assert.equal(row.bytes, null, 'too large to measure is null, not zero');
  assert.equal(row.tooLarge, true);
  assert.equal(row.ageDays, 15);
  assert.match(row.why, /14 days/);
});

test('KT-2 — three daily sweeps raise exactly one item and no retention.oversized line', () => {
  const { inventory } = keptTreeInventory();
  const lines: string[] = [];
  const warn = log.warn;
  log.warn = ((name: string, ...rest: unknown[]) => { lines.push(name); return (warn as (...a: unknown[]) => unknown)(name, ...rest); }) as typeof log.warn;
  try {
    let report = retentionReport(inventory, RETENTION_DEFAULTS, NOW);
    for (let day = 0; day < 3; day += 1) {
      report = retentionReport(inventory, RETENTION_DEFAULTS, NOW + day * DAY);
      applyRetention(report.actions);
    }
    assert.deepEqual(lines.filter((name) => name === 'retention.oversized'), []);
    const view = buildInbox({ keptTrees: report.keptTrees, flags: { allowWrites: true } }, NOW + 2 * DAY);
    const items = view.items.filter((item) => item.id === 'health::::kept-run-trees');
    assert.equal(items.length, 1);
    assert.equal(items[0]!.actions.length, 1);
    assert.deepEqual(
      { verb: items[0]!.actions[0]!.verb, endpoint: items[0]!.actions[0]!.endpoint, method: items[0]!.actions[0]!.method },
      { verb: 'prune-trees', endpoint: '/api/retention/prune-trees', method: 'POST' },
    );
    assert.equal(items[0]!.actions[0]!.flag, undefined);
    assert.match(items[0]!.need, /too large to measure/);
    const off = buildInbox({ keptTrees: report.keptTrees, flags: { allowWrites: false } }, NOW)
      .items.find((item) => item.id === 'health::::kept-run-trees')!;
    assert.equal(off.actions[0]!.flag, 'writes', 'Prune needs --allow-writes');
    assert.equal(buildInbox({ keptTrees: [] }, NOW).items.some((item) => item.id === 'health::::kept-run-trees'), false);
  } finally {
    log.warn = warn;
  }
});

test('KT-3 — Prune removes a clean kept tree and holds a dirty one, naming it', async () => {
  const { base, root } = superRoot();
  const stateDir = join(base, 'state');
  const res = await resolveMounts(root, ['web', 'api']);
  assert.equal(res.ok, true);
  const mounts = (res as { mounts: { rel: string; source: string }[] }).mounts;
  // One run branch (`pe/<slug>`) per plan, so each kept tree belongs to its own plan.
  const clean = laneNames({ stateDir, runId: 'r-clean', slug: 'plan-a', phase: 0 });
  const dirty = laneNames({ stateDir, runId: 'r-dirty', slug: 'plan-b', phase: 0 });
  const other = laneNames({ stateDir, runId: 'r-other', slug: 'plan-c', phase: 0 });
  for (const [names, runId, slug] of [[clean, 'r-clean', 'plan-a'], [dirty, 'r-dirty', 'plan-b'], [other, 'r-other', 'plan-c']] as const) {
    const made = await ensureMirror({ names, runId, slug, mounts });
    assert.equal(made.ok, true, JSON.stringify(made));
  }
  appendFileSync(join(dirty.integration, 'web', 'index.html'), 'unsaved work\n');

  const common = { stateDir, liveRunIds: [], resumable: () => false };
  const first = await pruneKeptRuns(root, { ...common, slug: 'plan-a', runIds: ['r-clean'] });
  const second = await pruneKeptRuns(root, { ...common, slug: 'plan-b', runIds: ['r-dirty'] });
  assert.equal(existsSync(clean.integration), false, 'the clean kept tree is removed');
  assert.ok(first.removed.length > 0);
  assert.deepEqual(first.held, []);
  assert.equal(existsSync(join(dirty.integration, 'web', 'index.html')), true, 'a tree holding work is never forced');
  assert.ok(second.removed.every((dir) => !dir.endsWith('/web')), 'the mount holding work is not among those taken (a clean sibling mount may be)');
  assert.ok(second.held.length > 0 && second.held.every((one) => one.runId === 'r-dirty'), JSON.stringify(second.held));
  assert.ok(second.held.every((one) => one.why.length > 0), 'each held tree says why');

  // A run the list does not name is passed over even when its plan is swept.
  const third = await pruneKeptRuns(root, { ...common, slug: 'plan-c', runIds: ['r-nobody'] });
  assert.deepEqual(third.removed, []);
  assert.equal(existsSync(other.integration), true, 'a run that was not listed is not touched');
});
