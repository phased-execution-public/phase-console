/**
 * An account's ONE word (steady-console phase 27, #545) — `shared/account-standing.js`.
 *
 * The launch pickers offered a login the account row called signed out, and a
 * row could say "Ready" over a login the breaker had retired: each surface
 * judged an account by its own subset of the facts. Held here: every row of the
 * signed design's table (`docs/plans/steady-console-design/design-spec.md` §2)
 * — its badge words, its paint, its group and its door — from an account in
 * that standing; the precedence when causes overlap; `refusesStart` true for
 * exactly the seven a start may not be put on; and Rule 1, a login nobody read
 * is never "signed out".
 */

import './state-sandbox.ts';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ACCOUNT_DOORS,
  ACCOUNT_GROUPS,
  ACCOUNT_STANDINGS,
  STANDING_META,
  loginEndWarning,
  standingOf,
  type StandingFacts,
} from '../shared/account-standing.js';
import { LOGIN_END_WARN_MS, WALL_PCT } from '../shared/ops-vocab.js';
import { LOGIN_END_WARN_MS as KEEP_ALIVE_LEAD } from '../server/accounts/keep-alive.ts';
import { UI_STATES } from '../shared/status-vocab.js';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const HOUR = 3_600_000;
const at = (ms: number) => new Date(ms).toISOString();
const ctx = { now: NOW };

/** A login-backed profile that reads fine — each case changes one thing. */
const fine = (over: Partial<StandingFacts> = {}): StandingFacts => ({
  id: 'account-b',
  name: 'Work',
  kind: 'profile',
  builtIn: false,
  loginState: 'ok',
  authState: 'ok',
  loginEndsAt: at(NOW + 20 * 24 * HOUR),
  entitlement: { state: 'entitled' },
  ...over,
});

/** The design's row: words, paint, group, door label. */
function row(view: ReturnType<typeof standingOf>) {
  return { words: view.words, state: view.state, group: view.group, door: view.door.label };
}

test('the vocabulary is the design table, top to bottom, and every paint is a UI state', () => {
  assert.deepEqual([...ACCOUNT_STANDINGS], [
    'in-use', 'ready', 'has-room', 'at-limit', 'cap-reached', 'set-aside', 'signed-out',
    'login-ending', 'same-login', 'signing-in', 'retired', 'paused', 'not-used',
  ]);
  assert.deepEqual([...ACCOUNT_GROUPS], ['needs-you', 'can-take-work', 'waits-on-clock', 'set-aside']);
  for (const standing of ACCOUNT_STANDINGS) {
    const meta = STANDING_META[standing];
    assert.ok((UI_STATES as readonly string[]).includes(meta.state), `${standing} paints ${meta.state}`);
    assert.ok(meta.door in ACCOUNT_DOORS, `${standing} opens ${meta.door}`);
  }
  assert.equal(LOGIN_END_WARN_MS, KEEP_ALIVE_LEAD, 'the keep-alive re-exports the one lead');
});

test('every row of design-spec §2 answers its badge words, state, group and door', () => {
  const twin = fine({ id: 'account-c', name: 'Work again', credential: 'fp-1' });
  const rows: [string, StandingFacts, Parameters<typeof standingOf>[1], ReturnType<typeof row>][] = [
    ['in use', fine({ sessions: 2 }), ctx,
      { words: 'In use', state: 'running', group: 'can-take-work', door: 'Refresh' }],
    ['ready', fine(), ctx,
      { words: 'Ready', state: 'done', group: 'can-take-work', door: 'Refresh' }],
    ['at its limit', fine({ usage: { buckets: { five_hour: { utilization: WALL_PCT, resetsAt: at(NOW + 2 * HOUR) } } } }), ctx,
      { words: 'At its limit until 14:00Z', state: 'waiting', group: 'waits-on-clock', door: 'Refresh' }],
    ['set aside', fine({ entitlement: { state: 'suspect', clearsAt: at(NOW + 2 * HOUR + 20 * 60_000) } }), ctx,
      { words: 'Set aside, clears 14:20Z', state: 'waiting', group: 'waits-on-clock', door: 'Probe entitlement' }],
    ['signed out', fine({ loginState: 'signed-out', authState: 'signed-out' }), ctx,
      { words: 'Signed out', state: 'needs-you', group: 'needs-you', door: 'Sign in again' }],
    ['login ending', fine({ loginEndsAt: at(NOW + 3 * 24 * HOUR), loginState: 'expiring', authState: 'expiring' }), ctx,
      { words: 'Login ends Dec 17', state: 'needs-you', group: 'needs-you', door: 'Sign in again' }],
    ['same login', fine({ id: 'account-d', name: 'Work twice', credential: 'fp-1' }), { now: NOW, accounts: [twin, fine({ id: 'account-d', name: 'Work twice', credential: 'fp-1' })] },
      { words: 'Same login as Work again', state: 'needs-you', group: 'needs-you', door: 'Remove Work twice' }],
    ['signing in', fine({ loginState: 'signed-out', signingIn: { sessionId: 's-1', since: at(NOW - 60_000) } }), ctx,
      { words: 'Signing in', state: 'running', group: 'needs-you', door: 'Continue' }],
    ['retired', fine({ entitlement: { state: 'retired', reason: 'organization disabled' } }), ctx,
      { words: 'Retired', state: 'failed', group: 'set-aside', door: 'Probe entitlement' }],
    ['not used', fine({ notUsed: { at: at(NOW - HOUR), by: 'operator' } }), ctx,
      { words: 'Not used', state: 'skipped', group: 'set-aside', door: 'Use it again' }],
  ];
  for (const [name, account, context, expected] of rows) {
    assert.deepEqual(row(standingOf(account, context)), expected, name);
  }
});

test('when causes overlap, the first standing in the precedence holds', () => {
  const signedOut = { loginState: 'signed-out', authState: 'signed-out' } as const;
  assert.equal(standingOf(fine({ ...signedOut, entitlement: { state: 'retired' } }), ctx).standing, 'retired');
  // A login the CLI emptied and whose end has passed is one thing: signed out.
  assert.equal(standingOf(fine({ ...signedOut, loginEndsAt: at(NOW - 6 * 24 * HOUR) }), ctx).standing, 'signed-out');
  // An end that has passed under a login still reading `ok` is signed out too, and says when.
  const ended = standingOf(fine({ loginEndsAt: at(NOW - 24 * HOUR) }), ctx);
  assert.equal(ended.standing, 'signed-out');
  assert.match(ended.why ?? '', /ended Dec 13/);
  // The mark outranks everything: a person said this console does not use it.
  assert.equal(standingOf(fine({ ...signedOut, entitlement: { state: 'retired' }, notUsed: { at: at(NOW) } }), ctx).standing, 'not-used');
  // A walled login that is also signed out needs a sign-in before its clock matters.
  const walled = { usage: { buckets: { seven_day: { utilization: 100, resetsAt: at(NOW + 30 * HOUR) } } } };
  assert.equal(standingOf(fine({ ...signedOut, ...walled }), ctx).standing, 'signed-out');
  // A learned limit still ahead walls it even with no live bucket, until the latest one ends.
  const learned = standingOf(fine({ ...walled, limitedUntil: { five_hour: at(NOW + 40 * HOUR) } }), ctx);
  assert.equal(learned.standing, 'at-limit');
  assert.equal(learned.until, at(NOW + 40 * HOUR));
  // A quarantine is retired, and its words name the strikes.
  const quarantined = standingOf(fine({ entitlement: { state: 'entitled', quarantine: { at: at(NOW), strikes: 3, reason: 'refused 3 times' } } }), ctx);
  assert.equal(quarantined.standing, 'retired');
  assert.equal(quarantined.words, 'Retired — quarantined after 3 credential refusals in a day');
});

test('refusesStart is true for exactly the seven a start may not be put on', () => {
  assert.deepEqual(
    ACCOUNT_STANDINGS.filter((s) => STANDING_META[s].refusesStart).sort(),
    ['cap-reached', 'not-used', 'paused', 'retired', 'set-aside', 'signed-out', 'signing-in'],
  );
  assert.equal(standingOf(fine({ loginState: 'signed-out' }), ctx).refusesStart, true);
  assert.equal(standingOf(fine({ sessions: 1 }), ctx).refusesStart, false);
  assert.equal(standingOf(fine({ loginEndsAt: at(NOW + 2 * 24 * HOUR) }), ctx).refusesStart, false);
});

test('a login nobody could read is never signed out (Rule 1)', () => {
  for (const unread of [{}, { loginState: 'unknown', authState: 'unknown' }, { authState: 'unknown' }] as Partial<StandingFacts>[]) {
    const view = standingOf(fine({ loginState: undefined, authState: undefined, ...unread, loginEndsAt: at(NOW - 24 * HOUR) }), ctx);
    assert.notEqual(view.standing, 'signed-out', JSON.stringify(unread));
    assert.equal(view.standing, 'ready');
    assert.equal(view.why, 'its login could not be read');
  }
  // `loginState` is the login's own word: `ok` under the breaker's `unusable` is not a sign-in's to mend.
  assert.notEqual(standingOf(fine({ loginState: 'ok', authState: 'unusable', entitlement: { state: 'suspect' } }), ctx).standing, 'signed-out');
});

test('the machine login answering as a named registration is its alias, never "same login"', () => {
  const machine: StandingFacts = { id: 'default', builtIn: true, kind: 'machine', loginState: 'ok', credential: 'fp-9', email: 'me@example.com' };
  const profile = fine({ id: 'account-b', credential: 'fp-9', email: 'Me@Example.com' });
  const accounts = [machine, profile];
  assert.equal(standingOf(machine, { now: NOW, accounts }).standing, 'ready');
  assert.equal(standingOf(profile, { now: NOW, accounts }).standing, 'ready');
  // The EARLIER of two named registrations is never the one summoned.
  const later = fine({ id: 'account-c', name: 'Later', credential: 'fp-9' });
  assert.equal(standingOf(profile, { now: NOW, accounts: [...accounts, later] }).standing, 'ready');
  const view = standingOf(later, { now: NOW, accounts: [...accounts, later] });
  assert.equal(view.standing, 'same-login');
  assert.equal(view.sameAs, 'account-b');
  assert.deepEqual(view.door, { id: 'remove', label: 'Remove Later' });
});

test('the picker\'s warning names the date when the work outlives the login, and is silent otherwise', () => {
  const ends = fine({ loginEndsAt: at(NOW + 10 * HOUR) });
  assert.match(loginEndWarning(ends, { now: NOW, spanMs: 12 * HOUR }) ?? '', /^Its login ends Dec 14, before this work is likely to finish/);
  assert.equal(loginEndWarning(ends, { now: NOW, spanMs: 8 * HOUR }), null);
  assert.equal(loginEndWarning(ends, { now: NOW, spanMs: null }), null);
  assert.equal(loginEndWarning(fine({ loginEndsAt: undefined }), { now: NOW, spanMs: 99 * HOUR }), null);
});
