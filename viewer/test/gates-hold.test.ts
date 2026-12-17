/**
 * The release gate's hold (steady-console phase 21, #434): a `--drain` hold that names its owner, its
 * kind and its ceiling. `holdBinds` is the ONE reading, so the table below is the whole rule: a `gates`
 * hold never binds its owner's phase, a `paperwork` or a `check` start; it binds `lane` and `heavy`
 * starts while quiet and before `until`, and after that only a plan whose repositories share `repo`;
 * every other hold reads as it always did.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { holdBinds, holdLapsed, readMachineHold, writeMachineHold, clearMachineHold } = await import('../server/fleet-hold.ts');
const { ServiceBase } = await import('../server/service-base.ts');
const { recent } = await import('../server/log.ts');
const { gatesHoldReason, fleetFreezeReason } = await import('../shared/orchestration-model.js');

const REPO = '/work/pe-hub/.git/modules/phased-execution';
const OTHER = '/work/pe-hub/.git/modules/phase-console-site';
const AT = '2026-12-12T10:00:00.000Z';
const UNTIL = '2026-12-12T15:00:00.000Z';
const BEFORE = Date.parse('2026-12-12T12:00:00Z');
const AFTER = Date.parse('2026-12-12T15:00:01Z');

const gates = {
  kind: 'gates' as const, owner: { slug: 'demo', phase: 3 }, until: UNTIL, repo: REPO,
};

test('holdBinds: a gates hold never binds its owner’s phase, a paperwork start or a check', () => {
  const at = { now: BEFORE, repos: [OTHER] };
  assert.equal(holdBinds(gates, 'demo', { ...at, phase: 3, start: 'lane' }), false, 'the owner’s phase boards');
  assert.equal(holdBinds(gates, 'demo', { ...at, phase: 3, start: 'heavy' }), false, 'and keeps its heavy seats');
  assert.equal(holdBinds(gates, 'other', { ...at, phase: 1, start: 'paperwork' }), false, 'paperwork is not held');
  assert.equal(holdBinds(gates, 'other', { ...at, phase: null, start: 'check' }), false, 'a judgement answer is not held');
  assert.equal(holdBinds(gates, 'demo', { ...at, phase: 4, start: 'lane' }), true, 'another phase of the owner’s plan is held');
  assert.equal(holdBinds(gates, 'demo', { ...at, start: 'lane' }), true, 'an unknown phase is not the owner’s');
});

test('holdBinds: while quiet and before until it binds another plan’s lane and heavy starts, whatever it reaches', () => {
  for (const start of ['lane', 'heavy'] as const) {
    assert.equal(holdBinds(gates, 'other', { phase: 1, start, now: BEFORE, repos: [OTHER] }), true, `${start} of a plan reaching another repository`);
    assert.equal(holdBinds(gates, 'other', { phase: 1, start, now: BEFORE, repos: [REPO] }), true, `${start} of a plan reaching the gated one`);
  }
  assert.equal(holdBinds(gates, 'other', { phase: 1, now: BEFORE }), true, 'no start named reads as a lane');
});

test('holdBinds: after until, and with quiet: false, it binds only a plan whose repositories share repo', () => {
  const scopeOnly = { ...gates, until: undefined, quiet: false as const };
  for (const hold of [gates, scopeOnly]) {
    const now = hold === scopeOnly ? BEFORE : AFTER;
    assert.equal(holdBinds(hold, 'other', { phase: 1, start: 'lane', now, repos: [OTHER] }), false, 'a plan reaching another repository boards');
    assert.equal(holdBinds(hold, 'other', { phase: 1, start: 'heavy', now, repos: [OTHER] }), false, 'and keeps its heavy seats');
    assert.equal(holdBinds(hold, 'other', { phase: 1, start: 'lane', now, repos: [OTHER, REPO] }), true, 'a plan that reaches the gated one waits');
    assert.equal(holdBinds(hold, 'other', { phase: 1, start: 'heavy', now, repos: [REPO] }), true);
    assert.equal(holdBinds(hold, 'other', { phase: 1, start: 'lane', now }), true, 'a reader that cannot say what a plan reaches is answered as the conservative one');
    assert.equal(holdBinds(hold, 'demo', { phase: 3, start: 'lane', now, repos: [REPO] }), false, 'the owner stays exempt');
    assert.equal(holdBinds(hold, 'other', { phase: 1, start: 'paperwork', now, repos: [REPO] }), false);
  }
  assert.equal(holdLapsed(gates, BEFORE), false);
  assert.equal(holdLapsed(gates, AFTER), true);
  assert.equal(holdLapsed({ kind: 'gates', quiet: false }, BEFORE), true);
  assert.equal(holdLapsed({}, AFTER), false, 'a hold without kind never lapses');
});

test('holdBinds: a hold without kind binds as it always did, whatever is asked', () => {
  const plain = { at: AT, by: 'mo' };
  for (const start of ['lane', 'paperwork', 'check', 'heavy'] as const) {
    assert.equal(holdBinds(plain, 'demo', { phase: 3, start, now: AFTER, repos: [OTHER] }), true, start);
  }
  assert.equal(holdBinds(plain, null), true);
  assert.equal(holdBinds(null, 'demo'), false);
  assert.equal(holdBinds({ plans: ['a'] }, 'a'), true);
  assert.equal(holdBinds({ plans: ['a'] }, 'b'), false);
  assert.equal(holdBinds({ plans: ['a'] }, null), true);
  assert.equal(holdBinds({ ...gates, plans: ['a'] }, 'b', { phase: 1, now: BEFORE }), false, 'a named list still limits a gates hold');
});


test('the words: the sentence a held entry shows names the gate’s plan and phase', () => {
  assert.equal(
    gatesHoldReason({ owner: { slug: 'demo', phase: 3 }, until: UNTIL, lapsed: false }),
    `the release gate of demo phase 3 holds new lanes and heavy jobs for a quiet machine until ${UNTIL}`,
  );
  assert.equal(
    gatesHoldReason({ owner: { slug: 'demo', phase: 3 }, lapsed: true }),
    'the release gate of demo phase 3 holds plans that reach its repository',
  );
  assert.match(fleetFreezeReason('gates', 'machine', { owner: { slug: 'demo', phase: 3 }, lapsed: false }), /demo phase 3/);
  assert.equal(fleetFreezeReason('mo'), 'the console is frozen by mo', 'every other hold reads as it did');
});
