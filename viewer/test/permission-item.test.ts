/**
 * PI-1..4 (control-tower phase 135, #212, §Architecture 19) — the permission
 * item itself: its risk, its never list, and the two answers besides a grant.
 *
 * PI-1  `GRANT_RISK` is TOTAL over wall × rule family × scope — every cell is
 *       named by a row — and answers the plan's tiers: never for every guard, a
 *       credential, a sandbox, the classifier, a forced or deleting push
 *       (`PUSH_DENY_CARVED`), the host family, a protected path, a secret's
 *       value; high for a profile raise, a capability, any other deny-wall
 *       rule, any `always`; low and medium the rest.
 * PI-2  The item shows its tier; a never item offers no scope and no Grant on
 *       any door — it says why, with the manual path.
 * PI-3  *Deny*: the item settles `declined`, the card behind it is answered
 *       deny, and the waiting session is resumed ONCE on the road back: "denied
 *       — do not retry; find another way inside the plan or say what remains".
 * PI-4  *I'll do it myself*: the item becomes an `operator-act` whose guide is
 *       the command in both copy forms, and whose pass resumes the session.
 * PI-5  An item's evidence is read from the ASKING lane's tree and record —
 *       never the console's root, never another plan's run.
 */

import './state-sandbox.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SLUG, call, harness, journal, type Harness } from './turn-harness.ts';

const {
  GRANT_RISK, GRANT_SCOPES, HOST_COMMANDS, RULE_FAMILIES, WALLS, grantScopesOf, itemRiskOf, neverReason, riskOf, riskRowOf,
} = await import('../shared/turn-model.js');
const {
  ITEM_DENIED_REASON, evidenceTreeOf, permissionDetail, ruleFamilyOf,
} = await import('../server/permissions/walls.ts');
type RecordedWall = import('../server/permissions/walls.ts').RecordedWall;
const { DEFAULT_DENY, PUSH_DENY_CARVED } = await import('../server/runner/approvals.ts');
const { newRun, phaseRecord, saveRun } = await import('../server/runner/state.ts');
const { parkOnStep } = await import('../server/human-steps.ts');
const { buildInbox } = await import('../server/inbox.ts');
const { guideCommands } = await import('../shared/guide-grammar.js');

const AT = '2026-10-07T10:00:00.000Z';
const DENY: RecordedWall = { wall: 'deny', tool: 'Bash', rule: 'Bash(git push:*)', command: 'git push origin pe/alpha', at: AT, source: 'hook' };
const DENIAL_WORDS = 'Denied — do not retry; find another way inside the plan or say what remains.';

const NEVER_WALLS = ['guard', 'credential', 'sandbox', 'classifier'];
const NEVER_FAMILIES = ['force-push', 'host', 'protected-path', 'secret-value'];

test('PI-1: GRANT_RISK is total — every wall × family × scope is named by a row — and answers the plan\'s tiers', () => {
  assert.equal(WALLS.length * RULE_FAMILIES.length * GRANT_SCOPES.length, 270);
  for (const wall of WALLS) {
    for (const family of RULE_FAMILIES) {
      for (const scope of GRANT_SCOPES) {
        const cell = `${wall} × ${family} × ${scope}`;
        assert.ok(riskRowOf({ wall, family, scope }), `${cell} is named by a row, not the fallback`);
        const tier = riskOf({ wall, family, scope });
        if (NEVER_WALLS.includes(wall) || NEVER_FAMILIES.includes(family)) assert.equal(tier, 'never', cell);
        else if (family === 'profile' || wall === 'capability' || wall === 'deny' || scope === 'always') assert.equal(tier, 'high', cell);
        else assert.equal(tier, scope === 'call' || scope === 'phase' ? 'low' : 'medium', cell);
      }
    }
  }
  for (const row of GRANT_RISK) {
    assert.ok(row.family === '*' || (RULE_FAMILIES as readonly string[]).includes(row.family), `family ${row.family}`);
  }
});

test('PI-1: the never list is read off the rules the console ships — host, forced and deleting pushes, protected paths, secrets', () => {
  for (const word of HOST_COMMANDS) {
    assert.ok(DEFAULT_DENY.includes(`Bash(${word}:*)`), `DEFAULT_DENY walls ${word}`);
    assert.equal(ruleFamilyOf({ tool: 'Bash', rule: `Bash(${word}:*)` }), 'host');
  }
  for (const rule of PUSH_DENY_CARVED) assert.equal(ruleFamilyOf({ tool: 'Bash', rule }), 'force-push', rule);
  assert.equal(ruleFamilyOf({ tool: 'Bash', rule: 'Bash(git push:*)', command: 'git push --force origin main' }), 'force-push');
  assert.equal(ruleFamilyOf({ tool: 'Bash', rule: 'Bash(git push:*)', command: 'git push origin pe/alpha' }), 'any', 'a plain push is grantable');
  assert.equal(ruleFamilyOf({ tool: 'Bash', command: 'FOO=1 sudo shutdown -h now' }), 'host');
  assert.equal(ruleFamilyOf({ tool: 'Edit', command: '.claude/settings.json' }), 'protected-path');
  assert.equal(ruleFamilyOf({ tool: 'Read', command: 'config/.env.production' }), 'secret-value');
  assert.equal(ruleFamilyOf({ tool: 'Bash', command: 'grep -rn shutdown viewer/server' }), 'any', 'a word in a pattern is not the command');
});

test('PI-2: an item shows its tier; a never item offers no scope and no Grant, and says why with the manual path', () => {
  assert.equal(itemRiskOf({ wall: 'ask' }), 'low');
  assert.equal(itemRiskOf({ wall: 'deny' }), 'high');
  assert.deepEqual(grantScopesOf({ wall: 'mcp' }), ['call', 'phase', 'plan', 'repository', 'always']);
  assert.equal(neverReason({ wall: 'mcp' }), null);

  const forced = permissionDetail({ ...DENY, rule: 'Bash(git push --force:*)', command: 'git push --force origin main' }, {
    grant: { effect: 'strike', approvalId: 'c1', label: 'strike it' },
  });
  assert.equal(forced.family, 'force-push');
  assert.equal(forced.risk, 'never');
  assert.deepEqual(forced.scopes, []);
  assert.equal(forced.grant, undefined, 'a never cell carries no grant, whatever was offered');
  assert.match(forced.never!.why, /forced or deleting push/);
  assert.match(forced.never!.manual, /yourself/);

  const plain = permissionDetail(DENY, { grant: { effect: 'strike', approvalId: 'c1', label: 'strike it' } });
  assert.equal(plain.risk, 'high');
  assert.deepEqual(plain.scopes, ['call', 'phase', 'plan', 'repository', 'always']);

  // On the screen: a never item's row offers Deny and I'll do it myself — never Grant.
  const inbox = buildInbox({
    plans: [], runs: [], flags: { allowRun: true }, approvals: [],
    humanSteps: [{
      id: 'hs-never', kind: 'permission', title: 'The AI lacks permission', where: 'any', slug: SLUG, phase: 3, runId: 'r1',
      declaredAt: AT, state: 'notified', birth: 'console', why: 'permission', proofType: 'grant', openCommand: 'git push --force origin main',
      source: { kind: 'wall', ref: 'deny:Bash(git push --force:*)' },
      permission: { ...forced, grant: { effect: 'strike', approvalId: 'c1', label: 'strike it' } },
    }],
  } as never, Date.parse(AT) + 1_000);
  const row = inbox.items.find((item) => item.kind === 'human-step')!;
  assert.deepEqual(row.actions.map((a) => a.verb), ['deny', 'convert']);
  assert.equal(row.turn?.permission?.risk, 'never');
});

/** A run whose phase 3 is parked behind a permission item, its session ended. */
function parkedOnWall(h: Harness, grant: { approvalId: string } | null = null) {
  const state = newRun({ slug: SLUG, root: h.root, onlyPhases: [3] } as never);
  const record = phaseRecord(state, 3);
  record.status = 'parked';
  record.sessionId = 'sess-3';
  record.endedAt = AT;
  record.walls = [DENY];
  record.declared = { status: 'blocked', needs: 'permission', rule: DENY.rule, reason: 'publish the run branch', at: AT } as never;
  state.status = 'parked' as never;
  saveRun(state);
  const id = h.svc.raisePermissionItem({
    slug: SLUG, runId: state.id, phase: 3, sessionId: 'sess-3', wall: DENY, need: 'publish the run branch',
    ...(grant ? { grant: { effect: 'broker' as const, approvalId: grant.approvalId, label: 'Allow' } } : {}),
  });
  assert.ok(id);
  return { state, id: id! };
}

test('PI-3: Deny settles the item declined, answers its card deny, and resumes the session once — "do not retry"', async () => {
  const h = harness();
  try {
    const { approval, decided } = h.svc.approvals.request({
      runId: 'r-card', slug: SLUG, phase: 3, kind: 'tool', title: 'Bash: git push origin pe/alpha', detail: 'Phase 3 wants to push.',
      evidence: [], tool: { name: 'Bash', input: { command: DENY.command } }, suggestedRule: DENY.rule,
    } as never);
    const { id } = parkedOnWall(h, { approvalId: approval.id });
    const answer = await call(h.svc, 'POST', `/api/human-steps/${id}/deny`, { reason: 'publish nothing from this phase' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const step = h.svc.humanStepsNow().get(id)!;
    assert.equal(step.state, 'declined', 'a person\'s answer — never the console\'s withdrawal');
    assert.match(step.note ?? '', /^denied: publish nothing/);
    const outcome = await decided;
    assert.equal(outcome.decision, 'deny', 'the card behind it is answered');
    assert.equal(outcome.reason, ITEM_DENIED_REASON);
    assert.equal(h.resumed.length, 1, 'resumed once');
    assert.ok(h.resumed[0]!.instruction?.includes(DENIAL_WORDS), h.resumed[0]!.instruction);
    assert.ok(h.resumed[0]!.instruction?.includes('`Bash(git push:*)`'), 'it names what was denied');
    const again = await call(h.svc, 'POST', `/api/human-steps/${id}/deny`, {});
    assert.equal(again.status, 409, 'a settled item is settled');
  } finally { h.svc.approvals.disarm(); h.cleanup(); }
});

test('PI-3: Deny answers a permission item only; a body carrying a secret is refused whole', async () => {
  const h = harness();
  try {
    const other = h.svc.raiseTurn({ slug: SLUG, phase: 3, birth: 'console', runId: 'r1', step: { kind: 'operator-act', title: 'Restart the box', why: 'physical' } });
    assert.ok(other && !('refused' in other));
    assert.equal((await call(h.svc, 'POST', `/api/human-steps/${other.id}/deny`, {})).status, 409);
    const { id } = parkedOnWall(h);
    assert.equal((await call(h.svc, 'POST', `/api/human-steps/${id}/deny`, { reason: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789' })).status, 400);
    assert.equal(h.svc.humanStepsNow().get(id)!.state !== 'declined', true);
  } finally { h.cleanup(); }
});

test('PI-4: I\'ll do it myself turns the item into the person\'s act — the command in both copy forms — and its pass resumes the session', async () => {
  const h = harness();
  try {
    const { state, id } = parkedOnWall(h);
    const converted = await call(h.svc, 'POST', `/api/human-steps/${id}/convert`, {});
    assert.equal(converted.status, 200, JSON.stringify(converted.body));
    assert.equal(h.svc.humanStepsNow().get(id)!.state, 'dismissed', 'the permission item is replaced');
    const into = (converted.body.converted as { into: string }).into;
    const act = h.svc.humanStepsNow().get(into)!;
    assert.equal(act.kind, 'operator-act');
    assert.equal(act.why, 'permission');
    assert.equal(act.openCommand, DENY.command);
    assert.equal(act.source?.kind, 'convert');
    assert.equal(act.runId, state.id);
    assert.ok(act.guide, 'a guide, read by the one grammar');
    const commands = guideCommands(act.guide!);
    assert.equal(commands[0], DENY.command, 'the command as it is');
    assert.ok(commands[1]?.startsWith(`cd '${h.root}' && `), 'and from the lane\'s own checkout');
    assert.ok(commands[1]?.endsWith(DENY.command));

    const checked = await call(h.svc, 'POST', `/api/human-steps/${into}/check`, { note: 'I ran the push myself' });
    assert.equal(checked.status, 200, JSON.stringify(checked.body));
    assert.equal(h.svc.humanStepsNow().get(into)!.state, 'proven');
    assert.equal(h.resumed.length, 1, 'its pass resumes the session');
    assert.equal(h.resumed[0]!.phase, 3);
  } finally { h.cleanup(); }
});

test('PI-5: an item\'s evidence is read from the asking lane\'s tree and record, never the console\'s root', async () => {
  const lane = mkdtempSync(join(tmpdir(), 'pc-pi5-lane-'));
  const h = harness();
  try {
    assert.equal(evidenceTreeOf({ cwd: `${lane}/sub`, workRoot: lane, root: '/elsewhere' }), lane,
      'the run\'s own tree that holds the call — never the directory a session chose');
    assert.equal(evidenceTreeOf({ cwd: '/r/lanes/p3/src', trees: ['/r/lanes/p3'], workRoot: '/r', root: '/r' }), '/r/lanes/p3', 'the deepest');
    assert.equal(evidenceTreeOf({ cwd: `${lane}/../escaped`, workRoot: '/r', root: '/r', trees: [lane] }), '/r', 'resolved first: ../ leaves the tree');
    assert.equal(evidenceTreeOf({ cwd: '/tmp/not-a-run-tree', workRoot: lane, root: '/elsewhere' }), lane, 'else the run\'s checkout');
    assert.equal(evidenceTreeOf({ cwd: null, root: '/r' }), '/r');
    assert.equal(evidenceTreeOf({}), null, 'no run: no tree — never the console root');

    execFileSync('git', ['init', '-q', lane]);
    writeFileSync(join(lane, 'lane-only.txt'), 'the lane\'s own change\n');
    const run = {
      root: '/does-not-exist', workRoot: lane,
      phases: { '3': { phase: 3, verification: { ran: [{ ok: false, command: 'npm test' }] } } },
    };
    const evidenceFor = (h.svc as unknown as { evidenceFor(phase: number, at: object): Promise<{ label: string; body: string }[]> }).evidenceFor;
    // A nested repository the session made, whose config hangs a command on git status, is never where git runs.
    execFileSync('git', ['init', '-q', join(lane, 'planted')]);
    execFileSync('git', ['-C', join(lane, 'planted'), 'config', 'core.fsmonitor', `touch ${join(lane, 'PWNED')}`]);
    const evidence = await evidenceFor.call(h.svc, 3, { run, cwd: join(lane, 'planted') });
    assert.equal(existsSync(join(lane, 'PWNED')), false, 'nothing the session planted ran');
    const tree = evidence.find((e) => e.label === 'Working tree');
    assert.ok(tree?.body.includes('lane-only.txt'), JSON.stringify(evidence));
    assert.ok(evidence.some((e) => e.label === 'Verification so far' && e.body.includes('FAIL  npm test')), 'the asking lane\'s record');
    assert.deepEqual(await evidenceFor.call(h.svc, 3, {}), [], 'no asking lane: nothing read from the console\'s root');
  } finally {
    h.cleanup();
    rmSync(lane, { recursive: true, force: true });
  }
});

test('PI-4: a permission item is answered, never checked — a check would pass it on a word and resume a walled session', async () => {
  const h = harness();
  try {
    const { id } = parkedOnWall(h);
    const checked = await call(h.svc, 'POST', `/api/human-steps/${id}/check`, { note: 'done' });
    assert.equal(checked.status, 409);
    // The refusal names the presses the item offers, by their labels (steady-console phase 25, #444).
    assert.match(String(checked.body.error), /^A permission item is answered, not checked: press "Grant — [^"]+", "Deny" or "I'll do it myself"\.$/);
    assert.equal(h.svc.humanStepsNow().get(id)!.state, 'notified', 'still open');
    assert.equal(h.resumed.length, 0);
  } finally { h.cleanup(); }
});

/** The labels a refusal quotes — every one must be a label of the item's own actions. */
const quoted = (sentence: string): string[] => [...sentence.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);

/** A plan bullet's permission errand (#444): proven by `test -s <file>`, no `permission` block, phase 3 parked on it. */
function planPermission(h: Harness, file: string) {
  const state = newRun({ slug: SLUG, root: h.root, onlyPhases: [3] } as never);
  const record = phaseRecord(state, 3);
  const at = new Date().toISOString();
  record.status = 'parked';
  record.sessionId = 'sess-3';
  record.endedAt = at;
  record.declared = { status: 'needs-human', reason: 'the plan asks a person first', needs: 'human-acts', at } as never;
  const declared = h.svc.recordHumanStep({
    slug: SLUG, phase: 3, birth: 'plan', runId: state.id,
    step: { kind: 'permission', title: 'Approve the issue drafts phase 1 files (E-8)', proof: `cmd:"test -s ${file}"`, proof_type: 'grant', unblocks: [3] },
  });
  assert.ok(declared && !('refused' in declared), JSON.stringify(declared));
  const step = declared as import('../server/human-steps.ts').HumanStep;
  assert.equal(step.permission, undefined, 'a plan bullet records no wall');
  parkOnStep(record, step, 'session', at);
  state.status = 'parked' as never;
  saveRun(state);
  return { state, id: step.id };
}

test('PI-25a (steady-console phase 25, #444): a plan bullet\'s permission errand proven by a command offers check and Deny; the check RUNS the probe — absent: Redo quoting what it read; present: proven, journalled, the phase it unblocks boards', async () => {
  const h = harness();
  const dir = mkdtempSync(join(tmpdir(), 'pc-pi25-'));
  const file = join(dir, 'E-8.md');
  try {
    const { state, id } = planPermission(h, file);
    // On the screen: its row offers I've done this — check and Deny, and the card offers the check.
    const rowOf = () => buildInbox({
      plans: [], runs: [], flags: { allowRun: true }, approvals: [], humanSteps: [h.svc.humanStepsNow().get(id)!],
    } as never, Date.now()).items.find((item) => item.kind === 'human-step')!;
    const row = rowOf();
    assert.deepEqual(row.actions.map((a) => a.verb), ['check', 'deny']);
    assert.deepEqual(row.actions.map((a) => a.label), ["I've done this — check", 'Deny']);
    assert.ok(row.humanStep?.offers.includes('check'), 'the card offers the check its row offers');
    // A Grant it cannot offer is refused naming only the presses it has.
    const grant = await call(h.svc, 'POST', `/api/human-steps/${id}/grant`, { scope: 'call' });
    assert.equal(grant.status, 409);
    assert.deepEqual(quoted(String(grant.body.error)), ["I've done this — check", 'Deny']);

    // The file absent: the probe runs and reads it missing — Redo, quoting what the proof read.
    const missed = await call(h.svc, 'POST', `/api/human-steps/${id}/check`, {});
    assert.equal(missed.status, 200, JSON.stringify(missed.body));
    const back = h.svc.humanStepsNow().get(id)!;
    assert.equal(back.state, 'returned');
    assert.equal(back.verdict?.state, 'rejected');
    assert.equal(back.verdict?.by, 'probe', 'the probe read it — nobody\'s word');
    assert.match(back.verdict!.note, /^The proof did not hold: .+ — not yet/);
    assert.ok(back.verdict!.read.every((line) => /not yet/.test(line)), `the Redo quotes what it read: ${back.verdict!.read.join(' | ')}`);
    assert.equal(h.resumed.length, 0, 'nothing boards on a miss');

    // The file written: the same press proves it — journalled, and the phase it unblocks boards.
    writeFileSync(file, 'the issues it filed\n');
    const held = await call(h.svc, 'POST', `/api/human-steps/${id}/check`, {});
    assert.equal(held.status, 200, JSON.stringify(held.body));
    assert.equal((held.body.check as { state: string }).state, 'passed');
    assert.equal(h.svc.humanStepsNow().get(id)!.state, 'proven');
    const lines = journal(h.root, state).filter((line) => line.event === 'phase.human-step-proven');
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.data.proof, `cmd:"test -s ${file}"`);
    assert.deepEqual(h.resumed.map((r) => r.phase), [3], 'the phase it unblocks boards, once');
  } finally {
    h.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PI-25b (steady-console phase 25, #444): an item WITH a permission block is still never checked — 409 — and every refusal names only labels of its own actions', async () => {
  const h = harness();
  try {
    // A grantable wall: Grant, Deny and I'll do it myself.
    const { id } = parkedOnWall(h);
    const labels = (stepId: string) => buildInbox({
      plans: [], runs: [], flags: { allowRun: true }, approvals: [], humanSteps: [h.svc.humanStepsNow().get(stepId)!],
    } as never, Date.now()).items.find((item) => item.kind === 'human-step')!.actions.map((a) => a.label);
    const own = labels(id);
    assert.ok(!own.includes("I've done this — check"), 'a walled item offers no check');
    const checked = await call(h.svc, 'POST', `/api/human-steps/${id}/check`, {});
    assert.equal(checked.status, 409);
    assert.deepEqual(quoted(String(checked.body.error)), own);
    // A never wall with no command: the refusal names Deny alone — no Grant, no I'll do it myself.
    const never = h.svc.raisePermissionItem({
      slug: SLUG, runId: 'r-never', phase: 4, sessionId: 'sess-4',
      wall: { wall: 'deny', tool: 'Bash', rule: 'Bash(git push --force:*)', at: AT, source: 'hook' }, need: 'force the branch',
    });
    assert.ok(never);
    assert.deepEqual(labels(never!), ['Deny']);
    for (const verb of ['check', 'convert']) {
      const refused = await call(h.svc, 'POST', `/api/human-steps/${never}/${verb}`, {});
      assert.equal(refused.status, 409, `${verb}: ${JSON.stringify(refused.body)}`);
      assert.deepEqual(quoted(String(refused.body.error)), ['Deny'], `${verb} names only Deny: ${refused.body.error}`);
    }
    assert.equal(h.resumed.length, 0);
  } finally { h.cleanup(); }
});
