/**
 * A waiver stored on a halted run is what the run view and every proof read
 * at once (steady-console phase 46, #694).
 *
 * The hub, 2026-12-11: run `fleet-zero-2026-12` halted, its phase 23 parked
 * on an errand whose proof was a `jq` over `run-<id>.json`. Three
 * `verify-waive` presses within two seconds took the stored path; between
 * full writes a save is one line of the run's delta log (`persistModel` 2),
 * so the base `run-<id>.json` held two of the run's four waivers and the
 * `.delta` the rest. The proof read the base and said "not yet", so
 * `errand-answered` refused Done 409 although every waiver was recorded —
 * for ten minutes, until a Retry made the runner write the record whole.
 *
 *   WH-1  the hub's shape — an idle runner holding a stale copy of the
 *         halted run, two waivers a second apart: the run view shows both
 *         at once, and the base file held them only in its delta log.
 *   WH-2  the errand's `jq` proof over the run's file reads both: *I've done
 *         this — check* passes, because the console folds the delta log
 *         into the record before it evaluates a proof — through the copy
 *         the runner holds, so its next save carries them too.
 *   WH-3  "Done — continue" on the errand answers Done, never "Not yet".
 *   WH-4  the fold is one path: a run with no delta is not written, and a
 *         stored run with no runner is folded from disk.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SLUG, call, harness, parked, saveRun, type Harness, type RunState } from './turn-harness.ts';

const { Runner } = await import('../server/runner/runner.ts');
const { newRun } = await import('../server/runner/state.ts');
const { runDeltaFile, runFile } = await import('../server/runner/run-paths.ts');

/** Phase 3 with three §Verification lines, so two can be waived. */
function threeLines(h: Harness): void {
  const file = join(h.root, 'docs', 'plans', `${SLUG}.md`);
  const text = readFileSync(file, 'utf8').replace(
    '### Phase 3 — three\n- **Verification:** `true`\n',
    '### Phase 3 — three\n- **Verification:**\n  - `true`\n  - `echo two`\n  - `echo three`\n',
  );
  writeFileSync(file, text);
  assert.equal(h.svc.open(h.root).ok, true);
}

/** The waivers phase 3's record holds, as the base file alone says them — what a `jq` over it reads. */
function baseWaivers(target: string): number {
  const base = JSON.parse(readFileSync(target, 'utf8')) as RunState;
  return (base.verifyWaivers ?? []).filter((waiver) => waiver.phase === 3).length;
}

/** A halted run, phase 3 parked on an errand proven by a `jq` over its own run file. */
function haltedRun(h: Harness, opts: { idleRunner: boolean }) {
  threeLines(h);
  const state = newRun({ slug: SLUG, root: h.root, onlyPhases: [3] } as never);
  const target = runFile(h.root, SLUG, state.id);
  const proof = `cmd:"jq -e '[.verifyWaivers[]? | select(.phase == 3) | .text] | length == 2' ${target}"`;
  const { step } = parked(h, { kind: 'operator-act', title: 'Waive the two lines this machine cannot run', proof, where: 'any' }, 3, { state });
  state.status = 'halted' as never;
  saveRun(state);
  let runner: InstanceType<typeof Runner> | null = null;
  if (opts.idleRunner) {
    // The runner holds the run, idle — and its copy is the one from before the waivers.
    runner = new Runner({
      scriptsDir: join(h.root, 'no-scripts'),
      spawn: async () => { throw new Error('nothing boards in this test'); },
      verificationText: () => '`true`',
      checkAuth: async () => ({ loggedIn: true, checkedAt: '' }),
      onEvent: () => {},
    } as never);
    (runner as unknown as { state: RunState }).state = structuredClone(state);
    (h.svc as unknown as { runners: Map<string, unknown> }).runners.set(SLUG, runner);
    assert.equal(runner.busy(), false, 'idle: holding the run, not driving it');
  }
  return { state, step, target, runner };
}

/** Two waivers a second apart, through the real door. */
async function twoWaivers(h: Harness): Promise<void> {
  for (const line of ['echo two', 'echo three']) {
    const waived = await call(h.svc, 'POST', `/api/run/${SLUG}/verify-waive`, { phase: 3, line, reason: `${line} cannot run on this machine` });
    assert.equal(waived.status, 200, JSON.stringify(waived.body));
  }
}

test('WH-1 — the hub\'s shape: two waivers on a halted run held idle, and the run view shows both at once', async () => {
  const h = harness();
  try {
    const { target } = haltedRun(h, { idleRunner: true });
    await twoWaivers(h);
    const delta = statSync(runDeltaFile(target), { throwIfNoEntry: false });
    assert.ok(delta && delta.size > 0, 'the second save went to the delta log');
    assert.notEqual(baseWaivers(target), 2, 'the base file alone does not hold both — the shape the proof met');
    const view = await call(h.svc, 'GET', `/api/run/${SLUG}`);
    assert.equal(view.status, 200, JSON.stringify(view.body).slice(0, 300));
    const run = (view.body.run ?? view.body) as RunState;
    assert.equal((run.verifyWaivers ?? []).filter((waiver) => waiver.phase === 3).length, 2, 'the run view shows both waivers at once');
  } finally { h.cleanup(); }
});

test('WH-2 — the errand\'s jq proof over the run\'s file reads both waivers: the check passes', async () => {
  const h = harness();
  try {
    const { step, target, runner } = haltedRun(h, { idleRunner: true });
    await twoWaivers(h);
    const checked = await call(h.svc, 'POST', `/api/human-steps/${step.id}/check`, {});
    assert.equal(checked.status, 200, JSON.stringify(checked.body));
    const check = checked.body.check as { state?: string; read?: string } | undefined;
    assert.equal(check?.state, 'passed', JSON.stringify(checked.body));
    assert.equal(h.svc.humanStepsNow().get(step.id)!.state, 'proven');
    // Folded: the base alone holds the record whole — what any later `jq` reads.
    assert.equal(baseWaivers(target), 2);
    // …through the copy the runner holds, so its next save carries both too.
    assert.equal((runner!.current()!.verifyWaivers ?? []).filter((waiver) => waiver.phase === 3).length, 2);
  } finally { h.cleanup(); }
});

test('WH-3 — "Done — continue" on the errand answers Done, never "Not yet"', async () => {
  const h = harness();
  try {
    haltedRun(h, { idleRunner: true });
    await twoWaivers(h);
    const done = await call(h.svc, 'POST', `/api/run/${SLUG}/phase/3/errand-answered`, { note: 'both lines are waived' });
    assert.ok(done.status === 200 || done.status === 202, JSON.stringify(done.body));
    assert.doesNotMatch(String(done.body.error ?? ''), /Not yet/);
  } finally { h.cleanup(); }
});

test('WH-4 — one path: a stored run with no runner is folded from disk, and a run with no delta is not written', async () => {
  const h = harness();
  try {
    const { step, target } = haltedRun(h, { idleRunner: false });
    await twoWaivers(h);
    const checked = await call(h.svc, 'POST', `/api/human-steps/${step.id}/check`, {});
    assert.equal((checked.body.check as { state?: string } | undefined)?.state, 'passed', JSON.stringify(checked.body));
    assert.equal(baseWaivers(target), 2);
    // Fold what the check's own saves left; then nothing is left, and a fold writes nothing.
    const fold = (h.svc as unknown as { foldStoredRuns: (slug: string, door: string) => number }).foldStoredRuns.bind(h.svc);
    fold(SLUG, 'test');
    assert.equal(existsSync(runDeltaFile(target)), false, 'a fold leaves no delta log');
    const before = statSync(target).mtimeMs;
    assert.equal(fold(SLUG, 'test'), 0);
    assert.equal(statSync(target).mtimeMs, before, 'a run with no delta log is not written');
  } finally { h.cleanup(); }
});
