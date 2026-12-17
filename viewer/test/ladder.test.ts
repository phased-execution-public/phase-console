/**
 * The remediation ladder — pure, and held to its promises: never the same
 * rung twice for one situation on one phase; refuses past the per-phase,
 * per-run and per-day caps by attempts AND dollars; skips what this console
 * cannot drive; an errand with a real `need` and `how` for every situation
 * (and every sub-kind that has a table); bookkeeping that old readers still
 * understand (`attempts`, `lastAt`, `lastOutcome` stay in step with `rungs`).
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SITUATIONS, SITUATION_ACTOR, SUB_KINDS, situationKey } from '../shared/situation-model.js';
import {
  MAX_RUNG_INTERRUPTIONS, RUNG_DRIVERS, RUNG_DRIVER_LABELS, RUNG_FAILURE_CAUSES, VEHICLE_DRIVERS, countedRungs, drivableBy, operatorOnlyTables,
  triedRungKeys, untriedRungs,
} from '../shared/ladder-model.js';
import {
  DEFAULT_LADDER_CAPS, LADDER_TIMED_PARK_MS, RUNGS_BY_SITUATION, RUNG_VEHICLES,
  accountRung, capRefusal, chargeRung, errandFor, errandSaid, ladderCaps, lastSettledRung, nextRung, openRunRungs, progressExtension, rungKey,
  rungSettledPayload, rungsFor, sameErrand, settleRung, settleRungRecord, undrivableSentence,
  type RecoverySlot,
} from '../server/runner/ladder.ts';
import type { RungRecord } from '../server/runner/state.ts';
import { keyedAsks, switchRungDecision } from '../server/runner/ladder.ts';
import { PERSON_SLOT_BY, accountPersonRung, boardInPersonSlot, personSituationOf } from '../server/runner/ladder.ts';
import { PERSON_SLOT_BY as SHARED_PERSON_SLOT_BY } from '../shared/ladder-model.js';
import type { PhaseRecord } from '../server/runner/state.ts';
import { DECISION_KEYS } from '../shared/decisions-model.js';
import { POLICY_DEFAULTS, decisionKeyOfSituation, isAutomaticAnswer, policyAnsweredPayload } from '../shared/policy-model.js';

const at = '2026-08-21T00:00:00.000Z';
const climbed = (situation: string, rung: string, costUsd = 0, params?: RungRecord['params']): RungRecord =>
  ({ situation, rung, at, costUsd, outcome: 'failed', ...(params ? { params } : {}) });

/* ------------------------------------------------------------------ *
 * Tables
 * ------------------------------------------------------------------ */

test('every rung names a known vehicle, a label and a blurb that states the cost', () => {
  for (const [key, rungs] of Object.entries(RUNGS_BY_SITUATION)) {
    for (const rung of rungs) {
      assert.ok((RUNG_VEHICLES as readonly string[]).includes(rung.vehicle), `${key}: ${rung.vehicle}`);
      assert.ok(rung.label.length > 3, key);
      assert.ok(rung.blurb.length > 40, `${key}/${rung.vehicle} must say what starts and what it costs`);
      assert.match(rung.blurb, /cost|free/i, `${key}/${rung.vehicle}`);
    }
  }
});

test('the measured specimens climb the right first rung', () => {
  assert.equal(rungsFor('never-started')[0].vehicle, 'reboard-fresh');
  assert.equal(rungsFor('work-in-progress')[0].vehicle, 'resume-own-session');
  assert.equal(rungsFor('work-in-progress')[0].params?.mode, 'continue');
  assert.equal(rungsFor('blocked-declared:unknown')[0].vehicle, 'unblock-session');
  assert.equal(rungsFor('done-unrecorded')[0].vehicle, 'closeout-own-session');
  assert.equal(rungsFor('verify-red')[0].vehicle, 'resume-own-session');
  assert.equal(rungsFor('verify-red')[1].vehicle, 'fix-agent');
  // QA climbs now. It used to be a person's — and a `pending` row that nothing
  // ever dispatches is not "a person's", it is a deadlock: the engine holds
  // every dependent behind a verdict no process will ever give. The independence
  // QA needs comes from the fresh-context SUBAGENT the session dispatches
  // (SKILL.md §QA), not from the session being a different one, so resuming the
  // phase's own session and asking it to run that subagent is the mechanism the
  // skill already prescribes.
  assert.equal(rungsFor('qa-pending')[0].vehicle, 'resume-own-session');
  assert.equal(rungsFor('qa-pending')[0].params?.mode, 'qa-verdict');
  assert.equal(rungsFor('qa-failed')[0].vehicle, 'resume-own-session');
  assert.equal(rungsFor('qa-failed')[0].params?.mode, 'qa-fix');
  // A login change is a person's (steady-console N-1): no rung at all, so the
  // healer cannot re-board a phase into the park it came from; the identity
  // park's errand names the two choices.
  assert.deepEqual(rungsFor('identity-changed'), []);
  assert.match(errandFor('identity-changed', []).how, /continue on the new login|profile of the identity/i);
  assert.equal(rungsFor('qa-failed')[1].vehicle, 'fix-agent', 'a fresh agent when the session is gone');
  // A sub-kind without its own table falls back to the id's.
  assert.equal(rungsFor('blocked-declared:nonsense').length, 0, 'blocked-declared itself has no generic rung');
  assert.equal(rungsFor('plan-broken:lint')[0].vehicle, 'plan-repair-script');
});

/* ------------------------------------------------------------------ *
 * nextRung
 * ------------------------------------------------------------------ */

test('never the same rung twice for one situation on one phase — then exhaustion', () => {
  const situation = 'work-in-progress';
  const first = nextRung({ situation, history: [] });
  assert.ok(first.ok && first.rung.vehicle === 'resume-own-session' && first.index === 0);
  const second = nextRung({ situation, history: [climbed(situation, 'resume-own-session', 4, { mode: 'continue' })] });
  assert.ok(second.ok && second.rung.vehicle === 'reboard-resume-brief' && second.index === 1);
  // The escalated step of the same vehicle is a DIFFERENT rung (params differ).
  const third = nextRung({ situation, history: [
    climbed(situation, 'resume-own-session', 4, { mode: 'continue' }),
    climbed(situation, 'reboard-resume-brief', 9),
  ] });
  assert.ok(third.ok && third.rung.vehicle === 'reboard-resume-brief' && third.rung.params?.escalate === 'model');
  const done = nextRung({ situation, history: [
    climbed(situation, 'resume-own-session', 4, { mode: 'continue' }),
    climbed(situation, 'reboard-resume-brief', 9),
    climbed(situation, 'reboard-resume-brief', 9, { escalate: 'model' }),
  ], caps: { perPhaseRungs: 10 } });
  assert.equal(done.ok, false);
  assert.equal(!done.ok && done.exhausted, true);
  assert.match(!done.ok ? done.reason : '', /every rung .* has been tried/);
  // A rung climbed for ANOTHER situation on this phase does not count as tried for this one.
  const other = nextRung({ situation, history: [climbed('verify-red', 'resume-own-session', 4, { mode: 'fix-verification' })] });
  assert.ok(other.ok && other.rung.vehicle === 'resume-own-session');
  assert.notEqual(rungKey('verify-red', { vehicle: 'resume-own-session', params: { mode: 'fix-verification' } }),
    rungKey('work-in-progress', { vehicle: 'resume-own-session', params: { mode: 'continue' } }));
});

test('caps refuse by attempts AND dollars — per phase, per run, per day', () => {
  const situation = 'never-started';
  // Per-phase rungs: three climbed (on any situation) is the default cap.
  const phaseRungs = nextRung({ situation, history: [climbed('a', 'x'), climbed('b', 'y'), climbed('c', 'z')] });
  assert.equal(phaseRungs.ok, false);
  assert.match(!phaseRungs.ok ? phaseRungs.reason : '', /phase's ladder budget is spent \(3 of 3 rungs\)/);
  // Per-phase dollars.
  const phaseUsd = nextRung({ situation, history: [climbed('a', 'x', 100)] });
  assert.match(!phaseUsd.ok ? phaseUsd.reason : '', /phase's ladder budget is spent \(\$100\.00 of \$100\)/);
  // Per-run rungs count every OPEN phase's rungs together (`openRunRungs`, #14).
  const tenRungs = { 1: { rungs: Array.from({ length: 10 }, (_, i) => climbed('a', `r${i}`)) } };
  const runRungs = nextRung({ situation, history: [], run: openRunRungs(tenRungs, () => false) });
  assert.match(!runRungs.ok ? runRungs.reason : '', /run's ladder budget is spent \(10 of 10 rungs\)/);
  // …and not the rungs of a phase the board reads done.
  assert.ok(nextRung({ situation, history: [], run: openRunRungs(tenRungs, (phase) => phase === 1) }).ok);
  // Per-run dollars count every phase, done or not: money spent was spent.
  const spent = { 1: { rungs: [climbed('a', 'x', 250)] }, 2: { rungs: [climbed('b', 'y', 150)] } };
  const runUsd = nextRung({ situation, history: [], run: openRunRungs(spent, (phase) => phase === 1) });
  assert.match(!runUsd.ok ? runUsd.reason : '', /run's ladder budget is spent \(\$400\.00 of \$400\)/);
  // Per-day dollars, when the caller knows the day.
  const dayUsd = nextRung({ situation, history: [], dayHistory: [climbed('a', 'x', 600)] });
  assert.match(!dayUsd.ok ? dayUsd.reason : '', /today's ladder budget is spent/);
  // Under every cap it climbs; the caps are prefs.
  assert.ok(nextRung({ situation, history: [climbed('a', 'x', 99.99)], run: openRunRungs({ 1: { rungs: [climbed('a', 'x', 99.99)] } }, () => false), dayHistory: [] }).ok);
  assert.ok(nextRung({ situation, history: [climbed('a', 'x'), climbed('b', 'y'), climbed('c', 'z')], caps: { perPhaseRungs: 4 } }).ok);
  // Unknown costs count as zero — a cap is never tripped by a missing number.
  assert.ok(nextRung({ situation, history: [{ situation: 'a', rung: 'x', at }] }).ok);
});

test('an environment record re-arms its rung and spends no rung cap — until the fifth (#36)', () => {
  const situation = 'resource-wall:auth';
  const outage = (n: number) => Array.from({ length: n }, () => ({ ...climbed(situation, 'switch-account'), cause: 'environment' as const }));
  const back = nextRung({ situation, history: outage(3) });
  assert.ok(back.ok && back.rung.vehicle === 'switch-account', 'the outage is over when the accounts say so, not when the table ran out');
  assert.ok(nextRung({ situation: 'never-started', history: outage(4) }).ok, 'four records spend none of the three-rung phase cap');
  const spent = nextRung({ situation, history: outage(5), caps: { perPhaseRungs: 10 } });
  assert.equal(spent.ok, false);
  assert.match(!spent.ok ? spent.reason : '', /every rung for resource-wall:auth has been tried/);
});

test('a vehicle this console cannot drive is skipped, and the reason says so when nothing else is left', () => {
  const situation = 'plan-broken:verification';
  const only = nextRung({ situation, history: [], available: (rung) => rung.vehicle !== 'plan-repair-script' });
  assert.ok(only.ok && only.rung.vehicle === 'plan-repair-agent');
  const none = nextRung({ situation, history: [], available: () => false });
  assert.equal(none.ok, false);
  assert.match(!none.ok ? none.reason : '', /no rung for plan-broken:verification is available on this console yet/);
  assert.equal(!none.ok && none.exhausted, true);
});

test('a person\'s situation and a wait are refused without being "exhausted"; nothing-wrong says so', () => {
  const person = nextRung({ situation: 'gated-manual', history: [] });
  assert.equal(person.ok, false);
  assert.equal(!person.ok && person.exhausted, false);
  assert.match(!person.ok ? person.reason : '', /person's to settle/);
  const wait = nextRung({ situation: 'foreign-live', history: [] });
  assert.equal(!wait.ok && wait.exhausted, false);
  assert.match(!wait.ok ? wait.reason : '', /settles itself/);
  const none = nextRung({ situation: 'superseded', history: [] });
  assert.match(!none.ok ? none.reason : '', /nothing is wrong/);
  // The four empty sub-tables are a PERSON's since phase 9 (LFC-3): the parent
  // climbs, the sub-kind does not, and `nextRung` says so in the same words
  // the classifier's actor and `loop.md` use — not "exhausted", which read as
  // a machine that ran out of ideas about a credential nobody had asked it for.
  for (const key of ['blocked-declared:credential', 'blocked-declared:gate', 'never-started:refusal', 'never-started:skill-missing']) {
    const sub = nextRung({ situation: key, history: [] });
    assert.equal(sub.ok, false, key);
    assert.equal(!sub.ok && sub.exhausted, false, key);
    assert.match(!sub.ok ? sub.reason : '', /person's to settle/, key);
  }
  // …while a machine's sub-kind that HAS a table climbs it, and one whose
  // table is merely undrivable on this console is exhausted.
  const widen = nextRung({ situation: 'blocked-declared:permission', history: [] });
  assert.equal(widen.ok && widen.rung.vehicle, 'widen-rule');
  const undrivable = nextRung({ situation: 'blocked-declared:permission', history: [], available: () => false });
  assert.equal(!undrivable.ok && undrivable.exhausted, true);
});

/* ------------------------------------------------------------------ *
 * Caps from prefs
 * ------------------------------------------------------------------ */

test('ladderCaps reads the five prefs and defaults anything unusable', () => {
  assert.deepEqual(ladderCaps(undefined), DEFAULT_LADDER_CAPS);
  assert.deepEqual(ladderCaps({ ladderPerPhaseUsd: 25, ladderPerRunRungs: -3, ladderPerDayUsd: Number.NaN }), {
    ...DEFAULT_LADDER_CAPS, perPhaseUsd: 25,
  });
  assert.equal(ladderCaps({ ladderPerPhaseRungs: 0 }).perPhaseRungs, 0, 'zero is a legal cap: nothing climbs');
  assert.equal(nextRung({ situation: 'never-started', history: [], caps: ladderCaps({ ladderPerPhaseRungs: 0 }) }).ok, false);
});

/* ------------------------------------------------------------------ *
 * Bookkeeping
 * ------------------------------------------------------------------ */

test('accountRung records BEFORE the climb and keeps the legacy counters in step; settleRung closes it', () => {
  const slot: RecoverySlot = { attempts: 0, lastAt: 'old', errand: { phase: 2, situation: 'x', tried: [], need: 'n', how: 'h', at } };
  const rung = accountRung(slot, { situation: 'work-in-progress', rung: 'resume-own-session', params: { mode: 'continue' }, at });
  assert.equal(slot.attempts, 1);
  assert.equal(slot.lastAt, at);
  assert.equal(slot.errand, undefined, 'a climb clears the standing errand');
  assert.deepEqual(slot.rungs, [{ situation: 'work-in-progress', rung: 'resume-own-session', at, outcome: 'running', params: { mode: 'continue' } }]);
  assert.equal(rung, slot.rungs![0]);
  // Settling the open rung: outcome, cost, and the old-reader fields.
  const settled = settleRung(slot, 'fixed', 12.5, 'the board reads done');
  assert.equal(settled, rung);
  assert.equal(rung.outcome, 'fixed');
  assert.equal(rung.costUsd, 12.5);
  assert.equal(slot.fixed, true);
  assert.equal(slot.lastOutcome, 'fixed');
  // Nothing open: null, and nothing changes.
  assert.equal(settleRung(slot, 'failed'), null);
  // The next climb is a new entry; a failed settle marks lastOutcome without claiming fixed.
  accountRung(slot, { situation: 'work-in-progress', rung: 'reboard-resume-brief', at });
  settleRung(slot, 'failed', 3);
  assert.equal(slot.rungs!.length, 2);
  assert.equal(slot.lastOutcome, 'failed');
  assert.equal(slot.attempts, 2);
  // The next rung for the situation now skips both.
  const next = nextRung({ situation: 'work-in-progress', history: slot.rungs! });
  assert.ok(next.ok && next.rung.params?.escalate === 'model');
});

/* ------------------------------------------------------------------ *
 * Errands
 * ------------------------------------------------------------------ */

test('ACC-3.2: resource-wall:auth climbs nothing under the same account — its one rung unavailable, the ladder is exhausted and the errand carries the sign-off', () => {
  // `rankAccounts` excludes the retired account, so `switch-account` is the
  // only rung that could ever spawn — and with no other account registered
  // the healer refuses it (phase 10 made it drivable when one IS), so nothing
  // paid happens: one exhausted ladder, one errand.
  const table = rungsFor('resource-wall:auth');
  assert.deepEqual(table.map((r) => r.vehicle), ['switch-account']);
  assert.ok(table.every((r) => r.spends === false), 'no rung on this table spends');
  const next = nextRung({ situation: 'resource-wall:auth', history: [], available: () => false });
  assert.equal(next.ok, false);
  assert.equal(!next.ok && next.exhausted, true);
  const said = 'Your organization has disabled Claude subscription access for Claude Code';
  const errand = errandFor('resource-wall:auth', [], 7, at, said);
  assert.equal(errand.situation, 'resource-wall:auth');
  assert.equal(errand.said, said, 'the organisation that said no, in its own words');
  assert.deepEqual(errand.tried, []);
});

test('ACC-8.12: blocked-declared:permission climbs widen-rule — free — and its errand names the rule and the command the console refused', () => {
  const next = nextRung({ situation: 'blocked-declared:permission', history: [] });
  assert.ok(next.ok);
  assert.equal(next.ok && next.rung.vehicle, 'widen-rule');
  assert.equal(next.ok && next.rung.spends, false, 'nothing spends until a person answers the card');
  // Climbed once and denied: the same-rung-once rule holds and the table is exhausted.
  const after = nextRung({
    situation: 'blocked-declared:permission',
    history: [{ situation: 'blocked-declared:permission', rung: 'widen-rule', at, outcome: 'failed' }],
  });
  assert.equal(after.ok, false);
  assert.equal(!after.ok && after.exhausted, true);
  const errand = errandFor('blocked-declared:permission', [], 8, at, null, null, null, {
    tool: 'Bash', rule: 'Bash(git push --force-with-lease=*)', command: 'git push --force-with-lease origin pe/demo',
  });
  assert.match(errand.need, /`Bash\(git push --force-with-lease=\*\)`/, 'the rule, verbatim');
  assert.match(errand.need, /`git push --force-with-lease origin pe\/demo`/, 'the command, verbatim');
  assert.match(errand.how, /widen/);
  // Without the console's own denial the table's sentence stands, unchanged.
  const bare = errandFor('blocked-declared:permission', [], 8, at);
  assert.match(bare.need, /the session named the act/);
});

test('errandFor yields {situation, tried, need, how} with non-empty need/how for EVERY situation and sub-kind', () => {
  for (const id of SITUATIONS) {
    const keys = [id, ...((SUB_KINDS[id] ?? []).map((sub) => situationKey(id, sub)))];
    for (const key of keys) {
      const errand = errandFor(key, [], 4, at);
      assert.equal(errand.phase, 4);
      assert.equal(errand.situation, key);
      assert.deepEqual(errand.tried, []);
      assert.ok(errand.need.trim().length > 10, `${key} need`);
      assert.ok(errand.how.trim().length > 10, `${key} how`);
      assert.equal(errand.at, at);
    }
  }
  // `tried` names the rungs already climbed so nobody repeats them by hand.
  const errand = errandFor('work-in-progress', [
    climbed('work-in-progress', 'resume-own-session', 4, { mode: 'continue' }),
    'reboard-resume-brief',
  ], 2, at);
  assert.deepEqual(errand.tried, ['resume-own-session (continue) → failed', 'reboard-resume-brief']);
  // An unknown key reads as unknown — never throws.
  assert.equal(errandFor('whatever').situation, 'unknown');
});

/* ------------------------------------------------------------------ *
 * The policy table (phase 11, ZTD-10 / QRL-3, gate ACC-1.10)
 * ------------------------------------------------------------------ */

test('every RUNGS_BY_SITUATION key and every ask carries a decisionKey from the manifest vocabulary', () => {
  const keys = new Set<string>([...Object.keys(RUNGS_BY_SITUATION), ...Object.keys(keyedAsks())]);
  for (const id of SITUATIONS) {
    keys.add(id);
    for (const sub of SUB_KINDS[id] ?? []) keys.add(situationKey(id, sub));
  }
  assert.ok(keys.size >= 28, `expected the whole situation vocabulary, saw ${keys.size}`);
  for (const key of keys) {
    const errand = errandFor(key, [], 4, at);
    assert.ok(errand.decisionKey, `${key} carries no decisionKey`);
    assert.ok((DECISION_KEYS as readonly string[]).includes(errand.decisionKey), `${key} → ${errand.decisionKey} is not a manifest key`);
    assert.equal(errand.decisionKey, decisionKeyOfSituation(key), `${key} disagrees with the policy table`);
    // No policy given: the errand is a person's, exactly as before.
    assert.equal(errand.policy, undefined, `${key} answered by policy with no policy given`);
  }
  // Every ask names its row and the shipped word for it (or null for a free-text row).
  for (const [key, ask] of Object.entries(keyedAsks())) {
    assert.ok((DECISION_KEYS as readonly string[]).includes(ask.decisionKey), `${key} ask`);
    assert.equal(ask.defaultAnswer, POLICY_DEFAULTS[ask.decisionKey as keyof typeof POLICY_DEFAULTS] ?? null);
  }
  // The keys the audit named, by name.
  assert.equal(decisionKeyOfSituation('blocked-declared:credential'), 'credentials');
  assert.equal(decisionKeyOfSituation('blocked-declared:permission'), 'permission.policy');
  assert.equal(decisionKeyOfSituation('gated-manual'), 'gates');
  assert.equal(decisionKeyOfSituation('qa-failed'), 'qa.exhausted');
  assert.equal(decisionKeyOfSituation('resource-wall:budget'), 'budgets');
  assert.equal(decisionKeyOfSituation('resource-wall:usage'), 'accounts');
  assert.equal(decisionKeyOfSituation('waiting-external'), 'waits');
  assert.equal(decisionKeyOfSituation('mcp-unavailable'), 'mcp');
  assert.equal(decisionKeyOfSituation('blocked-declared:unknown'), 'ambiguity');
});

test('a configured automatic answer suppresses the errand; a pinned class never is', () => {
  // `qa.exhausted: waive` — the shipped default — answers a spent QA budget
  // without a person: the errand carries the answer and its source, and the
  // caller journals `phase.policy-answered` in place of `phase.errand`.
  const waived = errandFor('qa-failed', [], 4, at, null, null, { rounds: 3, max: 3, report: 'r.md' }, null,
    { decisionKey: 'qa.exhausted', answer: 'waive', source: 'default' });
  assert.deepEqual(waived.policy, { answer: 'waive', source: 'default' });
  assert.deepEqual(policyAnsweredPayload({ ...waived, decisionKey: waived.decisionKey! }),
    { phase: 4, situation: 'qa-failed', decisionKey: 'qa.exhausted', answer: 'waive', source: 'default' });
  // The plan said `halt`: the errand is a person's.
  const halted = errandFor('qa-failed', [], 4, at, null, null, null, null,
    { decisionKey: 'qa.exhausted', answer: 'halt', source: 'plan' });
  assert.equal(halted.policy, undefined);
  assert.equal(halted.decisionKey, 'qa.exhausted');
  // An answer for a DIFFERENT row never leaks onto this situation.
  const wrongRow = errandFor('qa-failed', [], 4, at, null, null, null, null,
    { decisionKey: 'gates', answer: 'delegated', source: 'default' });
  assert.equal(wrongRow.policy, undefined);
  // A peer holding the scope under `waits: window` is nobody's errand — the
  // scheduler queues; the ruling is recorded and no card is raised.
  const queued = errandFor('foreign-live', [], 4, at, null, null, null, null,
    { decisionKey: 'waits', answer: 'window', source: 'default' });
  assert.deepEqual(queued.policy, { answer: 'window', source: 'default' });
  // …but an EXTERNAL clock that ran out is a person's under the same word.
  const external = errandFor('blocked-declared:external', [], 4, at, null, null, null, null,
    { decisionKey: 'waits', answer: 'window', source: 'default' });
  assert.equal(external.policy, undefined);
  // The pinned class: a block whose key the manifest lacks is a defect report,
  // whatever any row says.
  for (const answer of ['ruling', 'ask', 'halt']) {
    const unknown = errandFor('blocked-declared:unknown', [], 4, at, null, null, null, null,
      { decisionKey: 'ambiguity', answer, source: 'plan' });
    assert.equal(unknown.policy, undefined, `unknown-block answered by ${answer}`);
    assert.equal(unknown.decisionKey, 'ambiguity');
  }
  assert.equal(isAutomaticAnswer('blocked-declared:unknown', 'ruling'), false);
  assert.equal(isAutomaticAnswer('qa-pending', 'waive'), true);
  assert.equal(isAutomaticAnswer('gated-manual', 'delegated'), false, 'a delegated gate that still stopped is a person\'s');
});

/* ------------------------------------------------------------------ *
 * One table, three readers
 * ------------------------------------------------------------------ */

import * as SHARED_LADDER from '../shared/ladder-model.js';
import * as CLIENT_LADDER from '../client/src/lib/ladder.ts';

test('server, client and the shared module hold the SAME rung table and vehicle list — by identity', () => {
  assert.equal(RUNGS_BY_SITUATION, SHARED_LADDER.RUNGS_BY_SITUATION, 'server table is the shared object');
  assert.equal(CLIENT_LADDER.RUNGS_BY_SITUATION, SHARED_LADDER.RUNGS_BY_SITUATION, 'client table is the shared object');
  assert.equal(RUNG_VEHICLES, SHARED_LADDER.RUNG_VEHICLES);
  assert.equal(CLIENT_LADDER.RUNG_VEHICLES, SHARED_LADDER.RUNG_VEHICLES);
  assert.equal(DEFAULT_LADDER_CAPS, SHARED_LADDER.DEFAULT_LADDER_CAPS);
  // Every rung names a vehicle the vocabulary lists; every situation has a row.
  for (const [key, rungs] of Object.entries(SHARED_LADDER.RUNGS_BY_SITUATION)) {
    for (const rung of rungs) assert.ok(SHARED_LADDER.RUNG_VEHICLES.includes(rung.vehicle), `${key}: ${rung.vehicle}`);
  }
  // Every situation has a table — by its id, or by every one of its sub-kinds
  // (`resource-wall` and `blocked-declared` branch per sub-kind and have no bare row).
  for (const id of SITUATIONS) {
    const keys = Object.keys(SHARED_LADDER.RUNGS_BY_SITUATION);
    assert.ok(keys.includes(id) || keys.some((k) => k.startsWith(`${id}:`)), `${id} has a rung table (possibly empty)`);
  }
});

test('the shared helpers say what a climbed rung is called and what comes next', () => {
  assert.equal(SHARED_LADDER.rungLabel('resume-own-session', { mode: 'continue' }), 'Continue in its own session');
  assert.equal(SHARED_LADDER.rungLabel('reboard-resume-brief', { escalate: 'model' }), 'Board fresh, stronger');
  assert.equal(SHARED_LADDER.rungLabel('no-such-vehicle'), 'no such vehicle');
  const next = SHARED_LADDER.untriedRungs('work-in-progress', [
    { situation: 'work-in-progress', rung: 'resume-own-session', params: { mode: 'continue' } },
  ]);
  assert.equal(next[0].label, 'Board fresh with a resume brief');
  // QA has rungs now (see the deadlock note above): the phase's own session
  // first, a fresh review when that session is gone — and once both are
  // climbed the walk is empty, which is when the errand is written.
  assert.equal(SHARED_LADDER.untriedRungs('qa-pending', [])[0]?.params?.mode, 'qa-verdict');
  const afterResume = SHARED_LADDER.untriedRungs('qa-pending', [
    { situation: 'qa-pending', rung: 'resume-own-session', params: { mode: 'qa-verdict' } },
  ]);
  assert.equal(afterResume[0]?.params?.mode, 'qa-review');
  assert.deepEqual(
    SHARED_LADDER.untriedRungs('qa-pending', [
      { situation: 'qa-pending', rung: 'resume-own-session', params: { mode: 'qa-verdict' } },
      { situation: 'qa-pending', rung: 'fix-agent', params: { mode: 'qa-review' } },
    ]),
    [],
  );
  // And `nextRung` (caps and all) agrees with the shared walk on what is next.
  const chosen = nextRung({ situation: 'work-in-progress', history: [
    { situation: 'work-in-progress', rung: 'resume-own-session', params: { mode: 'continue' }, at: 'x', outcome: 'failed' },
  ] });
  assert.ok(chosen.ok && chosen.rung.label === 'Board fresh with a resume brief');
});

test('QA situations are the ladder\'s to climb, and only then a person\'s', () => {
  // The measured deadlock: a plan with QA on finishes a phase, `new-handoff.sh`
  // writes `| N | pending | - |`, `_is_verified` accepts only pass|waived, and
  // NOTHING in the system ever dispatches QA. Six phases were held behind a
  // verdict no process would ever give, for ever, with no defect recorded
  // anywhere. "A person's to settle" is the right word for a decision; it is the
  // wrong word for a chore nobody scheduled.
  assert.equal(SITUATION_ACTOR['qa-pending'], 'machine');
  assert.equal(SITUATION_ACTOR['qa-failed'], 'machine');

  // And the errand still exists for when the climb runs out — a verdict the
  // ladder could not produce is genuinely a person's.
  for (const key of ['qa-pending', 'qa-failed']) {
    const errand = errandFor(key, [], 3);
    assert.match(errand.need, /QA verdict/);
    assert.equal(errand.phase, 3);
  }
});

test('QA has a round budget of its own, which the generic caps could never express', () => {
  // Issue #7 §3. `state.consecutiveFailures` counts phase ATTEMPT failures and a
  // `fail` VERDICT never touched it; the `ladder*` caps count rungs and dollars,
  // and a round driven from inside a phase's own session is neither. So nothing
  // bounded rounds at all — one phase on the run that issue was written from
  // reached five, under a table with two rungs.
  const failed = (n: number) => Array.from({ length: n }, (_, i) => ({
    situation: 'qa-failed', rung: 'resume-own-session', params: { mode: 'qa-fix' },
    at: `t${i}`, outcome: 'failed' as const,
  }));

  // Under budget: the ladder still climbs.
  const under = nextRung({ situation: 'qa-failed', history: [], qaRounds: 1, qaMaxRounds: 2 });
  assert.ok(under.ok, `a phase inside its round budget still climbs: ${JSON.stringify(under)}`);

  // At budget: exhausted, and the reason names QA rather than a generic total —
  // "the phase's ladder budget is spent" would send a reader to the wrong knob.
  const spent = nextRung({ situation: 'qa-failed', history: [], qaRounds: 2, qaMaxRounds: 2 });
  assert.equal(spent.ok, false);
  assert.ok(!spent.ok && spent.exhausted, 'exhausted, so the phase parks with an errand');
  assert.ok(!spent.ok && /QA has failed 2 of the 2 rounds/.test(spent.reason), spent.ok ? '' : spent.reason);

  // It bounds `qa-failed` alone. `qa-pending` is a verdict that was never given,
  // and refusing to ask for one because earlier rounds failed would leave the
  // phase held by a row nobody will ever fill.
  const pending = nextRung({ situation: 'qa-pending', history: [], qaRounds: 9, qaMaxRounds: 2 });
  assert.ok(pending.ok, 'a pending verdict is still chased');

  // Absent — every run file written before the budget existed — means uncounted.
  const uncounted = nextRung({ situation: 'qa-failed', history: [], qaRounds: 9 });
  assert.ok(uncounted.ok, 'no budget stated, so the old behaviour stands');

  // And it does not displace the generic caps: a phase out of RUNGS is still out.
  const outOfRungs = nextRung({
    situation: 'qa-failed', history: failed(3), qaRounds: 0, qaMaxRounds: 99,
  });
  assert.equal(outOfRungs.ok, false);
});

test('the QA budget counts FAILED rounds, and the errand names the budget in force', () => {
  // QA round 1 of this phase found both halves. The setting is "QA may FAIL N
  // rounds", and the caller was spending it on `qa[].length` — which counts
  // passes, waivers and the synthetic entry pushed when a reviewer records
  // nothing. Because `qa[]` survives `resetForRetry`, a phase could park on its
  // FIRST real fail under a message claiming three had failed (F3). And the
  // errand only quoted a budget the run had EXPLICITLY stored, so on every run
  // that took the default — most of them — the headline fell back to the
  // generic ask (F4).
  const spent = nextRung({ situation: 'qa-failed', history: [], qaRounds: 2, qaMaxRounds: 2 });
  assert.ok(!spent.ok && /QA has failed 2 of the 2 rounds/.test(spent.reason), spent.ok ? '' : spent.reason);

  const errand = errandFor('qa-failed', [], 5, undefined, undefined, null, {
    rounds: 2, max: 2, report: 'reports/phase-05-qa-round2.md',
  });
  assert.match(errand.need, /failed 2 of the 2 rounds/);
  assert.match(errand.how, /reports\/phase-05-qa-round2\.md/);

  // Below the budget the ask stays the table's own sentence — a phase with one
  // recorded fail is not a phase the run has given up on.
  const early = errandFor('qa-failed', [], 5, undefined, undefined, null, {
    rounds: 1, max: 3, report: 'reports/phase-05-qa.md',
  });
  assert.match(early.need, /QA verdict/);
  assert.match(early.how, /reports\/phase-05-qa\.md/, 'but it still names the report to open');
});

test('a spent QA budget asks for the report that describes the code as it stands', () => {
  // The static ask says "fix what the QA report names", and after three rounds
  // there are three of them with only the newest still describing the code.
  const errand = errandFor('qa-failed', [], 7, undefined, undefined, null, {
    rounds: 3, max: 3, report: 'reports/phase-07-qa-round3.md',
  });
  assert.match(errand.need, /failed 3 of the 3 rounds/);
  assert.match(errand.how, /reports\/phase-07-qa-round3\.md/);
  assert.equal(errand.phase, 7);

  // With no rounds recorded it is the table's own sentence, unchanged.
  assert.match(errandFor('qa-failed', [], 7).need, /QA verdict/);
});

test('a machine situation always has something to climb', () => {
  // The invariant the QA gap broke, in the one direction that is actually an
  // invariant: an actor of `machine` PROMISES the ladder will try something, and
  // an empty rung list under that promise is a silent dead end — the console
  // refuses, writes nothing (a machine's exhaustion is not a person's ask), and
  // the run sits. `qa-pending` was exactly that for months.
  //
  // The converse is deliberately NOT asserted: `waiting-external` carries a free
  // `recheck-watch` rung while remaining a `wait`, which is correct — re-reading
  // a watch ref spends nothing and settles the wait sooner.
  for (const id of SITUATIONS) {
    if (SITUATION_ACTOR[id] !== 'machine') continue;
    if (rungsFor(id).length) continue;
    const subs = SUB_KINDS[id] ?? [];
    assert.ok(
      subs.length > 0 && subs.some((sub) => rungsFor(`${id}:${sub}`).length > 0),
      `${id} promises the ladder will act and offers it nothing to climb`,
    );
  }
});

test('a rung label belongs to the situation it was climbed for', () => {
  // `verify-red` and `qa-failed` both climb `fix-agent`, and only the first
  // carries params. Resolving the exact-params pass across every table before
  // the loose one let the paramless one — earlier in the object — answer for
  // both, so the Pulse read "Fix what QA found" about a red verification.
  assert.equal(SHARED_LADDER.rungLabel('fix-agent', undefined, 'verify-red'), 'Fix with a stronger new agent');
  assert.equal(SHARED_LADDER.rungLabel('fix-agent', { escalate: 'model' }, 'verify-red'), 'Fix with a stronger new agent');
  assert.equal(SHARED_LADDER.rungLabel('fix-agent', undefined, 'qa-failed'), 'Fix what QA found with a new agent');
  // The same rule for the vehicle two QA situations share with work-in-progress.
  assert.equal(SHARED_LADDER.rungLabel('resume-own-session', { mode: 'qa-fix' }, 'qa-failed'), 'Fix what QA found, then re-record');
  assert.equal(SHARED_LADDER.rungLabel('resume-own-session', { mode: 'continue' }, 'work-in-progress'), 'Continue in its own session');
  // With no situation at all it still beats the raw id.
  assert.notEqual(SHARED_LADDER.rungLabel('fix-agent'), 'fix agent');
});

/* ------------------------------------------------------------------ *
 * Standing errands, and the one extension (console-parallel-repaint P12)
 * ------------------------------------------------------------------ */

test('sameErrand: a fresh clock or a quoted exit is the same ask; changed words, phase, situation or tried are not', () => {
  const base = errandFor('gated-manual', [], 4, at);
  assert.equal(sameErrand(undefined, base), false, 'nothing stands yet');
  assert.equal(sameErrand(null, base), false);
  assert.equal(sameErrand(base, { ...base, at: '2026-08-22T00:00:00.000Z' }), true, 'a fresh clock is the same ask');
  assert.equal(sameErrand(base, { ...base, said: 'quoted' }), true, 'the quoted exit rides the errand it arrived on');
  assert.equal(sameErrand(base, { ...base, need: 'something else' }), false);
  assert.equal(sameErrand(base, { ...base, how: 'another door' }), false);
  assert.equal(sameErrand(base, { ...base, situation: 'qa-pending' }), false);
  assert.equal(sameErrand(base, { ...base, phase: 5 }), false);
  assert.equal(sameErrand(base, { ...base, tried: ['reboard-fresh → failed'] }), false, 'a rung climbed since is news');
  assert.equal(sameErrand({ ...base, tried: ['a', 'b'] }, { ...base, tried: ['a', 'b'] }), true);
  assert.equal(sameErrand({ ...base, tried: ['a', 'b'] }, { ...base, tried: ['b', 'a'] }), false, 'order is the climb order');
  assert.equal(sameErrand({ ...base, earlier: ['x'] }, { ...base }), false);
  assert.equal(sameErrand({ ...base, earlier: ['x'] }, { ...base, earlier: ['x'] }), true);
});

test('progressExtension: one more rung against the RUNG cap alone — once per phase, only with commits, only when switched on', () => {
  const caps = { ...DEFAULT_LADDER_CAPS };
  // Three rungs on this phase across two situations: the count is spent while
  // work-in-progress still has untried rungs in its table.
  const history = [
    climbed('verify-red', 'resume-own-session', 4, { mode: 'fix-verification' }),
    climbed('verify-red', 'fix-agent', 9, { escalate: 'model' }),
    climbed('work-in-progress', 'resume-own-session', 3, { mode: 'continue' }),
  ];
  const spent = nextRung({ situation: 'work-in-progress', history, caps });
  assert.equal(spent.ok, false);
  assert.match(spent.ok ? '' : spent.reason, /3 of 3 rungs/);
  assert.deepEqual(progressExtension(spent, {}, caps, true, true), { perPhaseRungs: 4 });
  assert.equal(progressExtension(spent, {}, caps, true, false), null, 'off by default');
  assert.equal(progressExtension(spent, {}, caps, false, true), null, 'nothing landed — the count is the count');
  assert.equal(
    progressExtension(spent, { extended: { at, commits: 1, since: at, situation: 'work-in-progress' } }, caps, true, true),
    null, 'once per phase',
  );
  // The widened caps hand the ladder its next untried rung.
  const again = nextRung({ situation: 'work-in-progress', history, caps: { ...caps, perPhaseRungs: 4 } });
  assert.equal(again.ok, true);
  assert.equal(again.ok ? again.rung.vehicle : null, 'reboard-resume-brief');
  // A spent DOLLAR cap stands: money that was spent was spent.
  const usd = nextRung({ situation: 'work-in-progress', history: [climbed('work-in-progress', 'resume-own-session', 100)], caps });
  assert.match(usd.ok ? '' : usd.reason, /\$100\.00 of \$100/);
  assert.equal(progressExtension(usd, {}, caps, true, true), null, 'a spent DOLLAR cap stands');
  // Nothing to extend while a rung is still climbable, or when the table is simply exhausted.
  const open = nextRung({ situation: 'work-in-progress', history: [], caps });
  assert.equal(open.ok, true);
  assert.equal(progressExtension(open, {}, caps, true, true), null);
  const table = nextRung({ situation: 'blocked-declared:unknown', history: [climbed('blocked-declared:unknown', 'unblock-session')], caps });
  assert.match(table.ok ? '' : table.reason, /every rung/);
  assert.equal(progressExtension(table, {}, caps, true, true), null, 'a table with nothing left is not a count to widen');
});

test('lastSettledRung: the newest rung that ran and ended — never one still running or one the console died under', () => {
  const settled: RungRecord = { situation: 'verify-red', rung: 'resume-own-session', at: '2026-08-21T01:00:00.000Z', outcome: 'failed' };
  const interrupted: RungRecord = { situation: 'verify-red', rung: 'fix-agent', at: '2026-08-21T02:00:00.000Z', outcome: 'interrupted' };
  const running: RungRecord = { situation: 'verify-red', rung: 'fix-agent', at: '2026-08-21T03:00:00.000Z', outcome: 'running' };
  assert.equal(lastSettledRung(undefined), null);
  assert.equal(lastSettledRung({ rungs: [] }), null);
  assert.equal(lastSettledRung({ rungs: [settled, interrupted, running] }), settled);
  assert.equal(lastSettledRung({ rungs: [settled, { ...interrupted, outcome: 'fixed' }] })?.at, interrupted.at);
});

/* ------------------------------------------------------------------ *
 * Interruptions are bounded
 * ------------------------------------------------------------------ */

test('a rung cut short climbs again ONCE — a streak of interruptions counts as tried, and as spend', () => {
  // Measured (run 31285928, phase 3): nineteen `resume-own-session {qa-fix}`
  // rungs in 47 minutes, every one settled `interrupted` at zero turns because
  // `--resume` could not find the session's transcript. `interrupted` was
  // exempt from the same-rung-once rule AND from every numeric cap, so the
  // ladder offered the identical rung for ever. "Cut short — it can run again"
  // must mean once, not without limit.
  const situation = 'qa-failed';
  const cut = (n: number): RungRecord[] => Array.from({ length: n }, (_, i) => ({
    situation, rung: 'resume-own-session', params: { mode: 'qa-fix' },
    at: `2026-09-06T05:${String(15 + i).padStart(2, '0')}:00.000Z`, outcome: 'interrupted' as const, turns: 0,
  }));
  const key = rungKey(situation, { vehicle: 'resume-own-session', params: { mode: 'qa-fix' } });

  // One interruption: the console died under it, or it was restarted — the
  // same rung runs again, and it costs no rung of the caps.
  assert.equal(MAX_RUNG_INTERRUPTIONS, 2);
  assert.deepEqual([...triedRungKeys(cut(1))], []);
  assert.equal(countedRungs(cut(1)).length, 0);
  const once = nextRung({ situation, history: cut(1) });
  assert.ok(once.ok && once.rung.vehicle === 'resume-own-session', 'one interruption re-climbs the same rung');

  // Two in a row: the rung has been TRIED — the ladder moves to the next one.
  assert.deepEqual([...triedRungKeys(cut(2))], [key]);
  assert.equal(countedRungs(cut(2)).length, 2, 'the streak that consumed the rung counts toward the caps');
  const twice = nextRung({ situation, history: cut(2) });
  assert.ok(twice.ok && twice.rung.vehicle === 'fix-agent', `two interruptions move on: ${JSON.stringify(twice)}`);

  // Three: the phase's ladder budget (3 rungs) is spent — a person is asked.
  const thrice = nextRung({ situation, history: cut(3) });
  assert.equal(thrice.ok, false);
  assert.match(!thrice.ok ? thrice.reason : '', /ladder budget is spent \(3 of 3 rungs\)/);

  // The specimen itself: nineteen, never the twentieth.
  const specimen = nextRung({ situation, history: cut(19) });
  assert.equal(specimen.ok, false);
  assert.equal(!specimen.ok && specimen.exhausted, true);

  // A streak broken by a rung that RAN is not a streak: interrupted, failed,
  // interrupted is one tried rung (the failure) and one free interruption.
  const broken = [cut(1)[0], { ...cut(1)[0], outcome: 'failed' as const, turns: 12 }, cut(1)[0]];
  assert.equal(countedRungs(broken).length, 1);
  assert.deepEqual([...triedRungKeys(broken)], [key]);

  // The card's "next: …" reads the same helper, so it never promises a rung
  // the runner then refuses.
  assert.deepEqual(untriedRungs(situation, cut(1)).map((r) => r.vehicle), ['resume-own-session', 'fix-agent']);
  assert.deepEqual(untriedRungs(situation, cut(2)).map((r) => r.vehicle), ['fix-agent']);
});

test('qa-pending has a second rung — a fresh review — for a phase whose own session is gone', () => {
  // One-rung tables end in an errand the moment their rung cannot run. For
  // `qa-pending` that rung is "resume the phase's own session", and the
  // measured way it cannot run is a transcript the account paying cannot see:
  // the plan then parked on "run QA from the phase page" for a review the
  // console could have boarded itself, fresh, from the boot prompt.
  const table = rungsFor('qa-pending');
  assert.equal(table.length, 2);
  assert.equal(table[0].vehicle, 'resume-own-session', 'the cheap rung first: the session that has the context');
  assert.equal(table[1].vehicle, 'fix-agent');
  assert.equal(table[1].params?.mode, 'qa-review');
  assert.match(table[1].blurb, /cost/i);
  // Its params keep it a DIFFERENT rung from `qa-failed`'s paramless
  // `fix-agent`, so a label lookup never crosses the tables.
  assert.notEqual(rungKey('qa-pending', table[1]), rungKey('qa-failed', rungsFor('qa-failed')[1]));
  // Once the own-session rung has been tried, it is what comes next.
  const next = nextRung({
    situation: 'qa-pending',
    history: [climbed('qa-pending', 'resume-own-session', 0, { mode: 'qa-verdict' })],
  });
  assert.ok(next.ok && next.rung.vehicle === 'fix-agent' && next.rung.params?.mode === 'qa-review', JSON.stringify(next));
});

/* ------------------------------------------------------------------ *
 * Drivability, settlement and the errand's voice (zero-touch-console phase 10)
 * ------------------------------------------------------------------ */

test('LFC-2/RCV-10: every vehicle states its driver, every table is drivable or exhausted or operator-only with a reason, and the wait row names the clock', () => {
  // The column is total over the vocabulary, in both directions: a vehicle
  // with no driver row is a rung no surface can describe, and a driver row for
  // a vehicle that is not one is a promise about nothing.
  assert.deepEqual([...Object.keys(VEHICLE_DRIVERS)].sort(), [...RUNG_VEHICLES].sort());
  for (const [vehicle, row] of Object.entries(VEHICLE_DRIVERS)) {
    assert.ok((RUNG_DRIVERS as readonly string[]).includes(row.by), `${vehicle}: ${row.by}`);
    assert.ok(row.how.length > 20, `${vehicle} says how it is driven`);
    assert.equal(drivableBy(vehicle), row.by);
  }
  assert.deepEqual([...RUNG_DRIVERS], ['console', 'writes', 'agent', 'never']);
  for (const word of RUNG_DRIVERS) assert.ok(RUNG_DRIVER_LABELS[word].length > 5, word);
  assert.equal(drivableBy('no-such-vehicle'), 'never', 'a rung written by a newer console is nobody\'s, never free');
  // The exit criterion, key by key: some rung drivable (a driver other than
  // `never`), or the available-filtered walk is EXHAUSTED (so it escalates,
  // never defers), or the key is operator-only with its reason on record.
  const operatorOnly = operatorOnlyTables();
  for (const [key, rungs] of Object.entries(RUNGS_BY_SITUATION)) {
    if (!rungs.length) continue;
    const drivable = rungs.some((rung) => drivableBy(rung.vehicle) !== 'never');
    const undrivable = nextRung({ situation: key, history: [], available: () => false });
    const exhausted = !undrivable.ok && undrivable.exhausted;
    const listed = typeof operatorOnly[key] === 'string' && operatorOnly[key].length > 10;
    assert.ok(drivable || exhausted || listed, `${key}: no driver, not exhausted when undrivable, not listed operator-only`);
    if (!drivable) assert.ok(listed, `${key} is nobody's and says nothing about why`);
  }
  // The six tables the audit found wholly undrivable each have a console-driven row now.
  for (const key of ['resource-wall:usage', 'resource-wall:auth', 'resource-wall:budget', 'resource-wall:model', 'waiting-external', 'blocked-declared:external']) {
    assert.ok(rungsFor(key).some((rung) => drivableBy(rung.vehicle) === 'console'), `${key} has a console-driven rung`);
  }
  // …and nothing is operator-only today: the registry exists for the day one is.
  assert.deepEqual(operatorOnly, {});
  // The wait row names the mechanism that does the work — the watch clock —
  // not a rung nothing owned (0 `recheck-watch` climbs against 222 checks).
  assert.deepEqual(rungsFor('waiting-external').map((rung) => rung.vehicle), ['watch-clock']);
  assert.ok(!(RUNG_VEHICLES as readonly string[]).includes('recheck-watch'));
  assert.equal(SITUATION_ACTOR['waiting-external'], 'wait', 'still a wait: the healer climbs nothing for it');
  assert.equal(LADDER_TIMED_PARK_MS, 30 * 60 * 1000);
});

test('RCV-6: a settlement journals situation, params and a numeric cost; two consecutive rungs never share a total; an older open rung settles by name', () => {
  const slot: RecoverySlot = { attempts: 0, lastAt: 'old' };
  // Rung A climbs, its attempt spends $4, it settles: the payload is the whole row.
  const a = accountRung(slot, { situation: 'work-in-progress', rung: 'resume-own-session', params: { mode: 'continue' }, at: '2026-09-14T10:00:00.000Z' });
  assert.equal(chargeRung(slot, 4), a);
  const settledA = settleRung(slot, 'failed', undefined, 'the record reads failed');
  assert.equal(settledA, a);
  assert.deepEqual(rungSettledPayload(a), {
    rung: 'resume-own-session', outcome: 'failed', situation: 'work-in-progress', params: { mode: 'continue' }, costUsd: 4,
    // Every settlement says WHY since control-tower phase 5 (#36): nothing
    // stamped another cause, so this one is a verdict on the remedy.
    cause: 'merit', note: 'the record reads failed',
  });
  // Rung B climbs; ITS attempt's $9 is booked on B alone — A stays $4 (the
  // audit's 21 open rungs absorbed every later charge).
  const b = accountRung(slot, { situation: 'work-in-progress', rung: 'reboard-resume-brief', at: '2026-09-14T11:00:00.000Z' });
  assert.equal(chargeRung(slot, 9), b);
  assert.equal(a.costUsd, 4);
  assert.equal(b.costUsd, 9);
  settleRung(slot, 'fixed', undefined, 'the record reads done');
  assert.equal(rungSettledPayload(b).costUsd, 9);
  assert.notEqual(rungSettledPayload(a).costUsd, rungSettledPayload(b).costUsd);
  // A cost never booked is a numeric zero on the line, not an absent field.
  const c = accountRung(slot, { situation: 'never-started', rung: 'reboard-fresh', at: '2026-09-14T12:00:00.000Z' });
  assert.equal(rungSettledPayload(c).costUsd, 0);
  assert.equal(rungSettledPayload(c).params, null);
  assert.equal(rungSettledPayload(c).outcome, 'running');
  // Two open rungs: `settleRung` takes the NEWEST; `settleRungRecord` settles
  // the older one by name and leaves the younger open — what the runner's
  // attempt-end backstop needs.
  const d = accountRung(slot, { situation: 'never-started', rung: 'resume-own-session', params: { mode: 'continue' }, at: '2026-09-14T13:00:00.000Z' });
  assert.equal(settleRungRecord(slot, c, 'interrupted', undefined, 'a later climb overtook it'), c);
  assert.equal(c.outcome, 'interrupted');
  assert.equal(d.outcome, 'running', 'the younger rung is still open');
  assert.equal(slot.lastOutcome, 'interrupted');
  assert.equal(settleRung(slot, 'fixed'), d);
});

test('RCV-6: a cap refusal carries its numbers for the journal line; an exhausted table does not', () => {
  const rungs = nextRung({ situation: 'never-started', history: [climbed('a', 'x'), climbed('b', 'y'), climbed('c', 'z')] });
  assert.deepEqual(capRefusal(rungs), {
    cap: 'phase-rungs', spent: 3, limit: 3, reason: "the phase's ladder budget is spent (3 of 3 rungs)",
  });
  const usd = nextRung({ situation: 'never-started', history: [climbed('a', 'x', 100)] });
  assert.deepEqual(capRefusal(usd), {
    cap: 'phase-usd', spent: 100, limit: 100, reason: "the phase's ladder budget is spent ($100.00 of $100)",
  });
  const day = nextRung({ situation: 'never-started', history: [], dayHistory: [climbed('a', 'x', 650)] });
  assert.equal(capRefusal(day)?.cap, 'day-usd');
  assert.equal(capRefusal(day)?.spent, 650);
  assert.equal(capRefusal(day)?.limit, 600);
  // Not a cap: a table walked to its end, a person's situation, an open climb.
  assert.equal(capRefusal(nextRung({ situation: 'blocked-declared:unknown', history: [climbed('blocked-declared:unknown', 'unblock-session')] })), null);
  assert.equal(capRefusal(nextRung({ situation: 'gated-manual', history: [] })), null);
  assert.equal(capRefusal(nextRung({ situation: 'never-started', history: [] })), null);
});

test('RCV-7: `said` rides the errand exactly when the situation was decided from it — one rule for both paths', () => {
  const said = 'Your organization has disabled Claude subscription access for Claude Code';
  // The classifier's own flag decides.
  assert.equal(errandSaid({ id: 'blocked-declared', sub: 'unknown', key: 'blocked-declared:unknown', fromSaid: true }, said), said);
  assert.equal(errandSaid({ id: 'work-in-progress', key: 'work-in-progress' }, said), undefined, 'a sign-off that decided nothing is not evidence');
  // The two keys the flag was written for still answer without it — a
  // `Situation` built by hand, or a record classified by an older build.
  assert.equal(errandSaid({ id: 'never-started', sub: 'refusal', key: 'never-started:refusal' }, said), said);
  assert.equal(errandSaid({ id: 'never-started', key: 'never-started' }, said), undefined, 'the bare situation read nothing off the words');
  assert.equal(errandSaid({ id: 'resource-wall', sub: 'auth', key: 'resource-wall:auth' }, said), said);
  assert.equal(errandSaid({ id: 'resource-wall', sub: 'auth', key: 'resource-wall:auth' }, '   '), undefined);
  assert.equal(errandSaid({ id: 'resource-wall', sub: 'auth', key: 'resource-wall:auth' }, null), undefined);
  // …and the errand quotes it verbatim.
  const errand = errandFor('never-started:refusal', [], 3, at, errandSaid({ id: 'never-started', sub: 'refusal', key: 'never-started:refusal', fromSaid: true }, said));
  assert.equal(errand.said, said);
});

test('RCV-7: the undrivable sentence names each rung, its driver and what is in the way — null when nothing was refused', () => {
  const table = rungsFor('resource-wall:budget');
  const sentence = undrivableSentence('resource-wall:budget', [
    { rung: table[0], why: 'the budget was already raised once, $20 → $25 (25%), and spent again' },
  ]);
  assert.ok(sentence);
  assert.match(sentence!, /No rung of resource-wall:budget's ladder can be driven here/);
  assert.match(sentence!, /\*\*Raise the budget once\*\* \(raise-budget, console\): the budget was already raised once/);
  const two = undrivableSentence('blocked-declared:external', [
    { rung: rungsFor('blocked-declared:external')[0], why: 'the session named no machine-checkable watch ref' },
    { rung: rungsFor('blocked-declared:external')[1], why: 'the run is not to hand' },
  ]);
  assert.match(two!, /Park and poll the refs.*; \*\*Park for a while\*\*/);
  assert.equal(undrivableSentence('never-started', []), null);
});

/* ------------------------------------------------------------------ *
 * The person slot (control-tower phase 53, #56 and #36's comment)
 * ------------------------------------------------------------------ */

test('PR-4: a person-slot rung counts toward no rung cap and marks no remedy tried — its dollars still count (#56)', () => {
  assert.equal(PERSON_SLOT_BY, SHARED_PERSON_SLOT_BY, 'one word, owned by the shared model and re-exported by identity');
  assert.equal(PERSON_SLOT_BY, 'operator');
  const machine = [
    climbed('work-in-progress', 'resume-own-session', 4, { mode: 'continue' }),
    climbed('work-in-progress', 'reboard-resume-brief', 5),
    climbed('work-in-progress', 'unblock-session', 6),
  ];
  const press: RungRecord = { situation: 'work-in-progress', rung: 'reboard-fresh', at, costUsd: 7, outcome: 'failed', by: PERSON_SLOT_BY };
  const history = [...machine, press];
  assert.equal(countedRungs(history).length, 3, 'the press is not one of the machine\'s three');
  assert.ok(!triedRungKeys(history).has(rungKey('work-in-progress', { vehicle: 'reboard-fresh' })),
    'a person boarding it fresh is not the ladder having tried reboard-fresh');
  // The machine's own cap reads only the machine's rungs: 3 of 4 leaves one.
  assert.equal(nextRung({ situation: 'work-in-progress', history, caps: { perPhaseRungs: 4 } }).ok, true);
  // …and the run-wide counter agrees (one counter for the climb and the heal gate).
  assert.equal(openRunRungs({ 9: { attempts: 4, rungs: history } }, () => false).open, 3);
  // Money that was spent was spent: $4 + $5 + $6 + $7 = $22 is over a $20 cap.
  const usd = nextRung({ situation: 'work-in-progress', history, caps: { perPhaseRungs: 10, perPhaseUsd: 20 } });
  assert.equal(usd.ok, false);
  assert.equal(!usd.ok && usd.cap, 'phase-usd');
  assert.equal(!usd.ok && usd.spent, 22);
});

test('PR-5: a person\'s Retry boards in the person slot — a fresh hint, a rung recorded by: operator, no cap read (#56)', () => {
  const machine = [
    climbed('work-in-progress', 'resume-own-session', 4, { mode: 'continue' }),
    climbed('work-in-progress', 'reboard-resume-brief', 5),
    climbed('work-in-progress', 'unblock-session', 6),
  ];
  const recoveries: Record<string, RecoverySlot> = {
    9: {
      attempts: 3, lastAt: at, rungs: [...machine],
      errand: { phase: 9, situation: 'work-in-progress', tried: [], need: 'someone to finish the phase', how: 'Retry', at },
    },
  };
  // The automatic ladder is spent — exactly the refusal #56 met a second after the press.
  const spent = nextRung({ situation: 'work-in-progress', history: recoveries[9].rungs!, caps: { perPhaseRungs: 3 } });
  assert.equal(!spent.ok && spent.cap, 'phase-rungs');

  const record = { phase: 9, status: 'pending', attempts: 3, situation: { key: 'work-in-progress', at, why: [] } } as unknown as PhaseRecord;
  assert.equal(personSituationOf(record), 'work-in-progress', 'the classifier\'s last word labels the press');
  const { rung, hint } = boardInPersonSlot(recoveries, record, { situation: personSituationOf(record), at });
  assert.equal(rung.by, PERSON_SLOT_BY);
  assert.equal(rung.rung, 'reboard-fresh');
  assert.equal(rung.outcome, 'running', 'open until its attempt ends, and settled like any rung');
  assert.deepEqual(record.boardingHint, hint, 'the hint is what keeps the loop\'s own ladder pass off the phase');
  assert.equal(hint.brief, 'fresh');
  assert.equal(hint.rung, 'reboard-fresh');
  assert.equal(hint.by, PERSON_SLOT_BY);
  assert.equal(recoveries[9].errand, undefined, 'the standing errand goes: a person is working the phase again');
  assert.equal(recoveries[9].attempts, 4, 'attempts and rungs stay in step for old readers');
  // Settled either way, the press stays out of every count the caps read.
  settleRung(recoveries[9], 'failed', 12);
  assert.equal(countedRungs(recoveries[9].rungs!).length, 3);
  const after = nextRung({ situation: 'work-in-progress', history: recoveries[9].rungs!, caps: { perPhaseRungs: 3 } });
  assert.equal(!after.ok && after.spent, 3, 'the machine is still at three of three — the person slot spent none of them');

  // A phase the classifier never read: labelled by what the record says.
  assert.equal(personSituationOf({ attempts: 0 } as PhaseRecord), 'never-started');
  assert.equal(personSituationOf({ attempts: 2 } as PhaseRecord), 'work-in-progress');
  // The resume a person asked for, boarded fresh, sits in the same slot.
  const fresh = accountPersonRung(recoveries, 11, { situation: 'work-in-progress', rung: 'reboard-resume-brief', at });
  assert.equal(fresh.by, PERSON_SLOT_BY);
  assert.equal(countedRungs(recoveries[11]!.rungs!).length, 0);
});

/* ------------------------------------------------------------------ *
 * SH-4..6 — the `switch-account` rung judges LIVE meters and a person's
 * choice (control-tower phase 78, #106)
 * ------------------------------------------------------------------ */

// A person moved the run off a 42 % account onto a fresh one; an hour later
// converge read a STALE `resource-wall:usage` off a checkpoint and the rung
// moved it back — from 5 % onto 64 % — then ping-ponged three times.
const choice = { accountId: 'acct-5398', from: 'acct-84b6', at: '2026-09-24T17:49:32.000Z', by: 'operator' };

test('SH-4: a usage wall re-judged on the run\'s CURRENT account — headroom now means a plain resume there, whoever is ranked higher', () => {
  const stay = switchRungDecision({
    from: 'acct-5398', wall: 'usage',
    current: { ok: true, headroomPct: 95 },
    candidates: [{ id: 'acct-84b6', headroomPct: 36 }],
    choice,
  });
  assert.equal(stay.act, 'stay');
  assert.equal(stay.act === 'stay' && stay.accountId, 'acct-5398');
  assert.match(stay.act === 'stay' ? stay.why : '', /95 %/, 'the resume says what it read');
  // The same with no person in the picture: live headroom is a resume, full stop.
  assert.equal(switchRungDecision({ from: 'default', wall: 'usage', current: { ok: true, headroomPct: null }, candidates: [{ id: 'x', headroomPct: 90 }] }).act, 'stay');
  // A live wall on it: now the rung moves.
  const moved = switchRungDecision({ from: 'default', wall: 'usage', current: { ok: false, headroomPct: 0 }, candidates: [{ id: 'x', headroomPct: 90 }] });
  assert.deepEqual(moved, { act: 'switch', accountId: 'x', reverts: null });
  // A sign-in wall keeps its own rule (#36): the run's own account signed in
  // again is a resume there, and only on that evidence.
  assert.equal(switchRungDecision({ from: 'a', wall: 'auth', current: { ok: true, headroomPct: 80 }, candidates: [], cleared: true }).act, 'stay');
  assert.equal(switchRungDecision({ from: 'a', wall: 'auth', current: { ok: true, headroomPct: 80 }, candidates: [] }).act, 'refuse');
});

test('SH-5: the rung never moves to an account with less headroom than the one the run is on', () => {
  // 97 % five-hour is past the quota door (spent) but still 3 % of room; a
  // candidate at 2 % is no improvement.
  const worse = switchRungDecision({
    from: 'a', wall: 'usage', current: { ok: false, headroomPct: 3 }, candidates: [{ id: 'b', headroomPct: 2 }],
  });
  assert.equal(worse.act, 'refuse');
  assert.match(worse.act === 'refuse' ? worse.why : '', /less headroom/);
  // The first candidate with MORE room is taken, whatever the order it came in.
  const better = switchRungDecision({
    from: 'a', wall: 'usage', current: { ok: false, headroomPct: 3 }, candidates: [{ id: 'b', headroomPct: 2 }, { id: 'c', headroomPct: 40 }],
  });
  assert.deepEqual(better, { act: 'switch', accountId: 'c', reverts: null });
  // A candidate never read is not known to be worse — the rank's own rule for the unknown.
  assert.equal(switchRungDecision({ from: 'a', wall: 'usage', current: { ok: false, headroomPct: 3 }, candidates: [{ id: 'n', headroomPct: null }] }).act, 'switch');
  // Nothing to move to at all.
  assert.equal(switchRungDecision({ from: 'a', wall: 'usage', current: { ok: false, headroomPct: 0 }, candidates: [] }).act, 'refuse');
});

test('SH-6: a person\'s switch is never reverted without a live wall on their choice — and a reversal is named, so it can be announced', () => {
  // No live wall on the person's choice: stays, however stale the classifier's wall.
  assert.equal(switchRungDecision({ from: choice.accountId, wall: 'usage', current: { ok: true, headroomPct: 90 }, candidates: [{ id: choice.from, headroomPct: 36 }], choice }).act, 'stay');
  // A live wall on it: the rung may move — back to where the person moved it
  // away from, when that is the account with room — and says it is a reversal.
  const back = switchRungDecision({ from: choice.accountId, wall: 'usage', current: { ok: false, headroomPct: 0 }, candidates: [{ id: choice.from, headroomPct: 36 }], choice });
  assert.deepEqual(back, { act: 'switch', accountId: choice.from, reverts: choice });
  // Moving somewhere ELSE is not a reversal of the person.
  const elsewhere = switchRungDecision({ from: choice.accountId, wall: 'usage', current: { ok: false, headroomPct: 0 }, candidates: [{ id: 'acct-346a', headroomPct: 90 }], choice });
  assert.deepEqual(elsewhere, { act: 'switch', accountId: 'acct-346a', reverts: null });
});

test('turn-by-turn phase 6: a run request climbs nothing — its errand at once, Approve and Deny bound to the run-request verb', async () => {
  const { RUNGS_BY_SITUATION } = await import('../shared/ladder-model.js');
  const { askFor, askOptionsFor } = await import('../server/runner/ladder.ts');
  assert.deepEqual([...RUNGS_BY_SITUATION['blocked-declared:run']!], [], 'no session can take a run act, so nothing spends');
  assert.ok(askFor('blocked-declared:run'), 'a person receives it, with card words');
  const options = askOptionsFor('blocked-declared:run', { slug: 'demo', phase: 4, live: true });
  assert.deepEqual(options.map((o) => [o.id, o.verb.endpoint, (o.verb.body as Record<string, unknown>).answer, (o.verb.body as Record<string, unknown>).phase]), [
    ['run-request-approve', '/api/run/demo/run-request', 'approve', 4],
    ['run-request-deny', '/api/run/demo/run-request', 'deny', 4],
  ]);
  assert.equal(options.filter((o) => o.recommended).length, 1);
  assert.equal(decisionKeyOfSituation('blocked-declared:run'), 'stop');
});

/* ------------------------------------------------------------------ *
 * The resume-owner rung (measured-console phase 25)
 * ------------------------------------------------------------------ */

import { OWNER_SOURCES, ownerClaimOf } from '../shared/situation-model.js';
import { ownerInstruction, ownerRung, routesToOwner } from '../server/runner/ladder.ts';

const inheritedRed = { command: 'npm test', failures: ['server/test/plan.test.ts › parses'], owner: 7, how: 'commit' as const };

test('phase 25: a sibling\'s inherited red names its owner, and an owner whose session is resumable is resumed first, with the failure carried', () => {
  const claim = ownerClaimOf({ phase: 9, inherited: [inheritedRed] });
  assert.ok(claim);
  assert.equal(claim.owner, 7);
  assert.equal(claim.from, 9);
  assert.equal(claim.source, 'inherited-red');
  assert.ok((OWNER_SOURCES as readonly string[]).includes(claim.source));
  assert.match(claim.failure, /npm test/);
  assert.deepEqual(claim.evidence, ['server/test/plan.test.ts › parses']);

  const next = nextRung({ situation: 'verify-red', history: [], owner: { phase: 7, from: 9, resumable: true } });
  assert.ok(next.ok && next.rung.vehicle === 'resume-owner', JSON.stringify(next));
  assert.equal(next.ok && next.rung.params?.owner, 7);
  assert.equal(next.ok && next.rung.params?.from, 9);
  // The vehicle is in the vocabulary, has a driver, and a label for the card.
  assert.ok((RUNG_VEHICLES as readonly string[]).includes('resume-owner'));
  assert.equal(drivableBy('resume-owner'), 'console');
  assert.match(SHARED_LADDER.rungLabel('resume-owner', { owner: 7 }), /phase 7/);
  // The brief carries what failed and the evidence lines, and keeps the failing phase's files out of it.
  const brief = ownerInstruction(claim);
  assert.match(brief, /YOUR phase \(7\), not to phase 9/);
  assert.match(brief, /server\/test\/plan\.test\.ts › parses/);
  assert.match(brief, /Do not edit phase 9's files/);
  // QA and a reopened phase may route to an owner too; a wait or a block never does.
  assert.ok(routesToOwner('qa-failed') && routesToOwner('verify-red:reopened'));
  assert.ok(!routesToOwner('work-in-progress') && !routesToOwner('blocked-declared:gate'));
  const qa = nextRung({ situation: 'qa-failed', history: [], owner: { phase: 7, from: 9, resumable: true } });
  assert.ok(qa.ok && qa.rung.vehicle === 'resume-owner');
  const wip = nextRung({ situation: 'work-in-progress', history: [], owner: { phase: 7, from: 9, resumable: true } });
  assert.ok(wip.ok && wip.rung.vehicle === 'resume-own-session', 'no owner rung outside the owned situations');
});

test('phase 25: an owner that cannot be resumed — or none named — leaves the table exactly as it was', () => {
  const cold = nextRung({ situation: 'verify-red', history: [], owner: { phase: 7, from: 9, resumable: false } });
  assert.ok(cold.ok && cold.rung.vehicle === 'resume-own-session' && cold.index === 0, JSON.stringify(cold));
  const none = nextRung({ situation: 'verify-red', history: [] });
  assert.ok(none.ok && none.rung.vehicle === 'resume-own-session' && none.index === 0);
  // The available predicate is still the last word: a console that cannot drive it skips it.
  const skipped = nextRung({
    situation: 'verify-red', history: [], owner: { phase: 7, from: 9, resumable: true },
    available: (rung) => rung.vehicle !== 'resume-owner',
  });
  assert.ok(skipped.ok && skipped.rung.vehicle === 'resume-own-session');
  // Claims read what the console knows and never guess.
  assert.equal(ownerClaimOf({ phase: 9, inherited: [{ command: 'npm test', failures: ['x'], candidates: [3, 4] }] }), null, 'several candidates name no one');
  assert.equal(ownerClaimOf({ phase: 7, inherited: [inheritedRed] }), null, 'a failure naming the failing phase is its own');
  assert.equal(ownerClaimOf({ phase: 9 }), null);
  const evaluator = ownerClaimOf({ phase: 9, notMet: [{ phase: 5, id: 'E2', evidence: 'no row for the rung', dimension: 'spec' }] });
  assert.ok(evaluator && evaluator.owner === 5 && evaluator.source === 'evaluator');
  assert.match(evaluator.evidence[0], /E2.*no row for the rung/);
});

test('phase 25: the owner rung is taken once per failure, then the ladder climbs — and a second owner is a different failure', () => {
  const owner = { phase: 7, from: 9, resumable: true };
  const first = nextRung({ situation: 'verify-red', history: [], owner });
  assert.ok(first.ok && first.rung.vehicle === 'resume-owner');
  const routed = climbed('verify-red', 'resume-owner', 3, ownerRung(7, 9).params);
  routed.outcome = 'work-in-progress';
  const second = nextRung({ situation: 'verify-red', history: [routed], owner });
  assert.ok(second.ok && second.rung.vehicle === 'resume-own-session' && second.index === 0, `climbs to the table: ${JSON.stringify(second)}`);
  const third = nextRung({
    situation: 'verify-red', history: [routed, climbed('verify-red', 'resume-own-session', 4, { mode: 'fix-verification' })], owner,
  });
  assert.ok(third.ok && third.rung.vehicle === 'fix-agent', 'the fixer boards only after the owner and the own session');
  // A different owner for the same situation is a different rung.
  const other = nextRung({ situation: 'verify-red', history: [routed], owner: { phase: 4, from: 9, resumable: true } });
  assert.ok(other.ok && other.rung.vehicle === 'resume-owner' && other.rung.params?.owner === 4);
  // The ladder's caps still bind: a spent phase climbs nothing, owner or not.
  const spent = nextRung({
    situation: 'verify-red',
    history: [routed, climbed('verify-red', 'resume-own-session', 0), climbed('verify-red', 'fix-agent', 0)],
    owner: { phase: 2, resumable: true },
  });
  assert.ok(!spent.ok && spent.exhausted && spent.refusal === 'ladder-budget-spent');
  // The table itself is untouched by the owner rung.
  assert.equal(rungsFor('verify-red')[0].vehicle, 'resume-own-session');
  assert.ok(!Object.values(RUNGS_BY_SITUATION).some((rungs) => rungs.some((rung) => rung.vehicle === 'resume-owner')));
});

test('N-34: withdrawals one run-level halt caused are a streak per rung key and halt kind, counted like interruptions — with no halt behind them, or refused by a guard, they count nothing', () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 6, 12, m)).toISOString();
  const w = (m: number, haltKind?: string, cause = 'never-ran') => ({
    situation: 'never-started', rung: 'reboard-fresh', at: at(m), outcome: 'withdrawn', cause, ...(haltKind ? { haltKind } : {}),
  }) as unknown as RungRecord;
  assert.equal(MAX_RUNG_INTERRUPTIONS, 2);
  assert.equal(countedRungs([w(1, 'plan-unreadable')]).length, 0, 'one withdrawal is a restart under the rung, not a streak');
  assert.equal(countedRungs([w(1, 'plan-unreadable'), w(2, 'plan-unreadable')]).length, 2, 'two in a row under one halt: both count');
  assert.equal(countedRungs([w(1, 'plan-unreadable'), w(2, 'mcp-preflight')]).length, 0, 'a streak is per halt kind');
  assert.equal(countedRungs([w(1), w(2), w(3)]).length, 0, 'with no halt behind them they count nothing');
  assert.equal(countedRungs([w(1, 'plan-unreadable', 'guard'), w(2, 'plan-unreadable', 'guard')]).length, 0, 'a guard\'s refusal never counts (#514)');
  const ran = { situation: 'never-started', rung: 'reboard-fresh', at: at(2), outcome: 'failed', cause: 'merit' } as unknown as RungRecord;
  assert.deepEqual(countedRungs([w(1, 'plan-unreadable'), ran, w(3, 'plan-unreadable')]), [ran], 'a record of the rung that ran ends the streak');

  // The cap binds: three withdrawn under one halt, and the next climb is refused on the budget.
  const three = [w(1, 'plan-unreadable'), w(2, 'plan-unreadable'), w(3, 'plan-unreadable')];
  const spent = nextRung({ situation: 'never-started', history: three });
  assert.equal(spent.ok, false);
  assert.equal(!spent.ok && spent.refusal, 'ladder-budget-spent');
  assert.match(!spent.ok ? spent.reason ?? '' : '', /3 of 3 rungs/);
  // Two count too — the rung is tried, the one-rung table exhausted.
  const tried = nextRung({ situation: 'never-started', history: three.slice(0, 2) });
  assert.equal(tried.ok, false);
  assert.equal(!tried.ok && tried.exhausted, true);
  // With no halt behind them, the rung is still there to climb.
  const free = nextRung({ situation: 'never-started', history: [w(1), w(2), w(3)] });
  assert.equal(free.ok && free.rung.vehicle, 'reboard-fresh');
  assert.ok(RUNG_FAILURE_CAUSES.includes('guard'));
});
