/**
 * PG-1..4 (steady-console phase 9, N-2 / #580) — a push the plan's
 * `permission.destructive` row allows is answered by the row, in the words the
 * row is written in.
 *
 * fleet-zero-2026-12's row allowed "the exact run-branch push" in writing, and
 * every such push still raised a card: nineteen of them, and at 01:54Z on
 * 2026-12-06 the timeout decided one `deny` and parked the run (the regression
 * of #112). The reader answered `[]` for it in every phase, for two reasons
 * that compound. The row's exceptions are ONE comma-joined clause opened by
 * `deny, except what … names:`, so the phase lists of its OTHER items scoped
 * the whole clause — and, read after the opening `except`, as refused — and
 * the branch is written BEFORE the verb (`the exact run-branch push`,
 * `` the hub `main` push in Phases 24 and 28 ``), a shape the grammar never read.
 *
 * PG-1  The row verbatim: the run branch in every phase, `main` in phases 24
 *       and 28 alone.
 * PG-2  The verdicts in phase 13: each spelling a session uses answers `allow`;
 *       a force, a delete, a widening option, `--no-verify`, another remote,
 *       another branch and a trunk the row does not name for the phase answer
 *       nothing — a person's card that says why.
 * PG-3  Through the hook: answered from the manifest, journalled with the row,
 *       announced once per call, no card; `git push origin main` in phase 13
 *       is a card naming the row and why.
 * PG-4  The shapes: an opener that negates nothing, an item scoped by its own
 *       phases, a branch named before the verb; a leading phase list still
 *       scopes its clause (#205), and an item's own negation still refuses.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { SKILL_DIR } from '../server/config.ts';
import { Service } from '../server/service.ts';
import { manifestVerdict } from '../server/runner/manifest-verdict.ts';
import { destructivePushBranches, destructiveTrunkPushes } from '../shared/policy-model.js';

/** fleet-zero-2026-12's `permission.destructive` row, verbatim (the hub's plan, §Decisions). */
const FLEET_ZERO_ROW = 'deny, except what `**May publish:**` names: the exact run-branch push, `gh pr create --draft` in Phase 23, `gh pr ready` and the bare `gh pr merge --squash` in Phases 24–28, the hub `main` push in Phases 24 and 28, `gh pr close` on folded PRs, the D-16 tag annotation in Phase 26, the pe-hub pushes in Phase 29, and `delete-proven.py`\'s deletions in Phase 30';

const SLUG = 'fleet-zero-2026-12';
const RUN = `pe/${SLUG}`;
const PHASES = Array.from({ length: 30 }, (_, i) => i + 1);
const at = (phase: number) => ({ phase, runBranch: RUN });

/** Every spelling of the run-branch push a session of that plan used. */
const SPELLINGS = [
  `git -C /abs/repo push origin ${RUN}`,
  `git push origin ${RUN}`,
  `git -C /abs/repo push origin ${RUN} > /tmp/p.log 2>&1; echo "rc=$?"`,
];

test('PG-1 (N-2): fleet-zero\'s row verbatim names the run branch for every phase, and `main` for phases 24 and 28 alone', () => {
  for (const phase of PHASES) {
    assert.deepEqual(destructivePushBranches(FLEET_ZERO_ROW, at(phase)), [RUN], `phase ${phase}: the exact run-branch push names no phase of its own`);
    assert.deepEqual(destructiveTrunkPushes(FLEET_ZERO_ROW, at(phase)), [24, 28].includes(phase) ? ['main'] : [],
      `phase ${phase}: the hub \`main\` push is phases 24 and 28's`);
  }
  assert.deepEqual(destructivePushBranches(FLEET_ZERO_ROW, { phase: 13 }), [], 'no run branch known, none read');
  assert.deepEqual(destructivePushBranches(FLEET_ZERO_ROW, { runBranch: RUN }), [RUN], 'and with no phase known, the item every phase holds');
  assert.deepEqual(destructiveTrunkPushes(FLEET_ZERO_ROW, {}), [], 'a trunk is never read without a phase');
});

test('PG-2 (N-2): in phase 13 every spelling of the run-branch push answers allow from the row; the rest answer nothing and say why', () => {
  for (const command of [...SPELLINGS, `git -C /abs/repo push -u origin ${RUN} 2>&1 | tail -3`]) {
    const verdict = manifestVerdict(command, FLEET_ZERO_ROW, at(13));
    assert.equal(verdict.answer, 'allow', `${command}: ${verdict.why}`);
    assert.equal(verdict.branch, RUN, command);
  }
  // `main`: answered in the two phases the row names it for, a card in every other.
  for (const phase of [24, 28]) {
    const main = manifestVerdict('git push origin main', FLEET_ZERO_ROW, at(phase));
    assert.equal(main.answer, 'allow', `phase ${phase}: ${main.why}`);
    assert.match(main.why, new RegExp(`main for phase ${phase}`));
  }
  for (const phase of [13, 23, 25, 27, 29]) {
    const main = manifestVerdict('git push origin main', FLEET_ZERO_ROW, at(phase));
    assert.equal(main.answer, null, `phase ${phase}: ${main.why}`);
    assert.match(main.why, /trunk/, `phase ${phase}: ${main.why}`);
  }
  const cards: [string, RegExp][] = [
    [`git push -f origin ${RUN}`, /force/],
    [`git push --force-with-lease origin ${RUN}`, /force/],
    [`git push origin +${RUN}`, /force/],
    [`git push origin --delete ${RUN}`, /delete/],
    [`git push origin :${RUN}`, /delete/],
    ['git push --all origin', /--all/],
    ['git push --mirror origin', /--mirror/],
    [`git push --tags origin ${RUN}`, /--tags/],
    [`git push --no-verify origin ${RUN}`, /--no-verify/],
    [`git push upstream ${RUN}`, /remote upstream/],
    ['git push origin pe/another-branch', /pe\/another-branch, which the row does not name/],
  ];
  for (const [command, why] of cards) {
    const verdict = manifestVerdict(command, FLEET_ZERO_ROW, at(13));
    assert.equal(verdict.answer, null, `${command} is a person's card: ${verdict.why}`);
    assert.match(verdict.why, why, `and says why: ${command} — ${verdict.why}`);
  }
});

type Noted = { event: string; data: Record<string, unknown>; phase?: number };

const flags = { port: 0, host: '127.0.0.1', open: false, allowWrites: false, scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null };

function serviceAt(phase: number) {
  const service = new Service(flags as never);
  const noted: Noted[] = [];
  const parked: string[] = [];
  const state = {
    id: 'r1', slug: SLUG, activePhase: phase, permissionProfile: 'guarded', gitMode: 'new-branch', openPr: true,
    manifest: { decisions: [{ key: 'permission.destructive', state: 'answered', source: 'plan', value: FLEET_ZERO_ROW }] },
  };
  (service as unknown as { runners: Map<string, unknown> }).runners.set(SLUG, {
    isSpending: () => false,
    busy: () => true,
    current: () => state,
    note: (event: string, data: Record<string, unknown>, at?: number) => noted.push({ event, data, phase: at }),
    park: (reason: string) => { parked.push(reason); },
    enterPersonWait: () => {},
    leavePersonWait: () => {},
  });
  const events: { name: string; data: unknown }[] = [];
  service.onEvent((name: string, data: unknown) => events.push({ name, data }));
  return { service, noted, events, parked };
}

const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });
type Reply = { permissionDecision: string; permissionDecisionReason: string };
const reply = (out: Record<string, unknown>) => (out as { hookSpecificOutput: Reply }).hookSpecificOutput;

/** The hook's answer, or `asking` when a card is up instead — a card waits an hour, a test does not. */
async function answerOf(service: InstanceType<typeof Service>, command: string, ms = 2_000): Promise<Reply | 'asking'> {
  const asking = Symbol('asking');
  const outcome = await Promise.race([
    service.decideToolUse(bash(command), 'r1'),
    new Promise((resolve) => { setTimeout(() => resolve(asking), ms).unref(); }),
  ]);
  return outcome === asking ? 'asking' : reply(outcome as Record<string, unknown>);
}

test('PG-3 (N-2): through the hook — answered from the manifest, journalled with the row, announced once per call, no card; `main` in phase 13 is a card', async () => {
  const { service, noted, events } = serviceAt(13);
  try {
    for (const command of SPELLINGS) {
      const answer = await answerOf(service, command);
      assert.notEqual(answer, 'asking', `${command} raised a card: ${service.approvals.pending().at(-1)?.manifest?.why}`);
      assert.equal((answer as Reply).permissionDecision, 'allow', `${command}: ${(answer as Reply).permissionDecisionReason}`);
      assert.match((answer as Reply).permissionDecisionReason, /permission\.destructive/);
    }
    assert.equal(service.approvals.pending().length, 0, 'no card waits on a question the plan answered');
    const granted = noted.filter((n) => n.event === 'phase.approval-auto-granted');
    assert.equal(granted.length, SPELLINGS.length, 'one journal line per call');
    for (const line of granted) {
      assert.equal(line.data.answeredBy, 'permission.destructive');
      assert.equal((line.data.exception as { branch?: string }).branch, RUN);
      assert.equal(line.phase, 13);
    }
    const announced = events.filter((e) => e.name === 'notification' && (e.data as { category?: string }).category === 'approval');
    assert.equal(announced.length, SPELLINGS.length, 'each push under the manifest is announced, once');

    // `main` is phases 24 and 28's: in phase 13 a person's card that names the row and why.
    assert.equal(await answerOf(service, 'git push origin main', 300), 'asking', 'the trunk push asks a person');
    const card = service.approvals.pending()[0];
    assert.equal(card?.manifest?.key, 'permission.destructive');
    assert.equal(card?.manifest?.answer, null);
    assert.match(card?.manifest?.why ?? '', /main, a trunk/);
  } finally {
    service.approvals.disarm();
    service.close();
  }
});

test('PG-4 (N-2): the shapes — an opener that negates nothing, an item scoped by its own phases, a branch written before the verb; a leading list and an item\'s own negation keep their meaning', () => {
  // The openers introduce the granted items: none of them refuses what follows.
  for (const opener of ['deny, except', 'deny except', 'deny; except what `May publish:` names:', 'except what the plan names:']) {
    const row = `${opener} the run branch pushes, \`gh pr create\` in Phase 3`;
    assert.deepEqual(destructivePushBranches(row, { phase: 7, runBranch: RUN }), [RUN], row);
  }
  // A branch named before the verb: the run branch, a backticked branch, a trunk with its phases.
  for (const item of ['the exact run-branch push', 'the run-branch pushes', 'the run branch push']) {
    assert.deepEqual(destructivePushBranches(`deny, except ${item}`, { phase: 2, runBranch: RUN }), [RUN], item);
  }
  assert.deepEqual(destructivePushBranches('deny, except the `pe/x` push and `gh pr ready`', { phase: 2 }), ['pe/x']);
  assert.deepEqual(destructivePushBranches('deny, except `pe/x` pushes in phase 4, `gh pr ready` in phase 5', { phase: 4 }), ['pe/x']);
  assert.deepEqual(destructivePushBranches('deny, except `pe/x` pushes in phase 4, `gh pr ready` in phase 5', { phase: 5 }), [], 'its own phase, not the next item\'s');
  assert.deepEqual(destructivePushBranches('deny, except the `main` push in phase 4', { phase: 4 }), [], 'a trunk is never read as a branch');
  assert.deepEqual(destructiveTrunkPushes('deny, except the `main` push in phase 4', { phase: 4 }), ['main'], 'it is a trunk for its phases');
  assert.deepEqual(destructiveTrunkPushes('deny, except the `main` push in phase 4', { phase: 5 }), []);
  assert.deepEqual(destructiveTrunkPushes('deny, except the `main` push', { phase: 4 }), [], 'never a trunk without its phases');
  assert.deepEqual(destructiveTrunkPushes('deny, except the hub `main` pathspec pushes in phase 4', { phase: 4 }), [],
    'a word between the name and the verb is not the shape');
  // An item's own phases scope it alone; a LEADING list still scopes every item of its clause (#205).
  const row = 'deny, except the run-branch push, `gh pr create` in Phase 23, the `rel/x` push in Phases 24–28';
  assert.deepEqual(destructivePushBranches(row, { phase: 2, runBranch: RUN }), [RUN]);
  assert.deepEqual(destructivePushBranches(row, { phase: 25, runBranch: RUN }).sort(), [RUN, 'rel/x'].sort());
  // The verb-first shape too: tamagui-upgrade's branch push was read for Phase 6 alone, the merge's phase.
  const tamagui = 'deny; may publish: branch pushes to `pe/tamagui-upgrade`, hub `main` pathspec pushes, `gh pr merge --squash --delete-branch` in Phase 6 after its gate, close #84/#35 as superseded; never tag / force-push / `eas`';
  for (const phase of [2, 6]) assert.deepEqual(destructivePushBranches(tamagui, { phase }), ['pe/tamagui-upgrade'], `phase ${phase}`);
  assert.deepEqual(destructiveTrunkPushes(tamagui, { phase: 6 }), [], 'and its other repository\'s trunk is still not read');
  // A comma inside a phase list does not end an item.
  const listed = 'deny by default, never force; allow push `main` in phases 13, 30, 38, 39, 40, 41 and 42 (the tap\'s in 39)';
  for (const phase of [13, 30, 38, 39, 40, 41, 42]) assert.deepEqual(destructiveTrunkPushes(listed, { phase }), ['main'], `phase ${phase}`);
  assert.deepEqual(destructiveTrunkPushes(listed, { phase: 14 }), []);
  const led = 'deny; Phases 4/17 — push to `rel/x`, the run-branch push';
  assert.deepEqual(destructivePushBranches(led, { phase: 9, runBranch: RUN }), [], 'a leading list scopes the whole clause');
  assert.deepEqual(destructivePushBranches(led, { phase: 17, runBranch: RUN }).sort(), [RUN, 'rel/x'].sort());
  // An item's own negation still refuses.
  for (const refusal of [
    'deny, except the run-branch push, never push to `pe/y`',
    'deny, except the run-branch push, and no `pe/y` push',
    'deny, except never the `pe/y` push',
    'deny, except the run-branch push, not the `pe/y` pushes',
  ]) {
    assert.deepEqual(destructivePushBranches(refusal, { phase: 3, runBranch: 'pe/z' }).filter((b) => b === 'pe/y'), [], refusal);
  }
  const except = 'deny; push to `pe/x` in phases 4–33, except phases 30 and 31';
  assert.deepEqual(destructivePushBranches(except, { phase: 29 }), ['pe/x']);
  assert.deepEqual(destructivePushBranches(except, { phase: 30 }), [], 'the item\'s own exception refuses phase 30');
  const trunkExcept = 'deny; push `main` in phases 4–33, except phases 30 and 31';
  assert.deepEqual(destructiveTrunkPushes(trunkExcept, { phase: 29 }), ['main']);
  assert.deepEqual(destructiveTrunkPushes(trunkExcept, { phase: 30 }), [], 'a trunk\'s own exception refuses phase 30 too');
  // The command reader keeps its own opener: the row's `gh pr` items stay cards (not this item).
  assert.equal(manifestVerdict('gh pr create --draft --title t --body b', FLEET_ZERO_ROW, at(23)).answer, null);
});
