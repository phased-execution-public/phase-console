/**
 * ONE rule for "one login" (steady-console phase 27, #547, N-26) —
 * `shared/account-standing.js` `sameLogin`, `loginGroups`, `primaryOf`.
 *
 * Three readers judged it three ways: the pool by person (e-mail and
 * organisation), the duplicate banner by fingerprint, the launch form by its
 * own `sameLogin`. So the pool could hold one login under two names and spend
 * two admissions of three on it (#604's evidence), while the banner said
 * nothing. Held here: equal fingerprints are one login; one e-mail in one
 * organisation is one login under two fingerprints; one e-mail in two
 * organisations is two; equal fingerprints with no e-mail read are one; the
 * relation closes transitively; and the machine login answering as a
 * registered profile is one group whose primary is the profile. The three
 * readers' agreement is held where each lives: `hot-account-one-pool.test.ts`
 * (`Accounts.poolOf`), `settings/accounts.test.tsx` (the banner) and
 * `launch/account-offer.test.tsx` (the form).
 */

import './state-sandbox.ts';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loginGroups, primaryOf, sameLogin } from '../shared/account-standing.js';

const ids = (groups: { id: string }[][]) => groups.map((g) => g.map((a) => a.id));

test('equal fingerprints are one login', () => {
  assert.equal(sameLogin({ id: 'a', credential: 'fp-1' }, { id: 'b', credential: 'fp-1' }), true);
  assert.equal(sameLogin({ id: 'a', credential: 'fp-1' }, { id: 'b', credential: 'fp-2' }), false);
});

test('one e-mail in one organisation is one login under two fingerprints, case folded', () => {
  assert.equal(
    sameLogin(
      { id: 'a', credential: 'fp-1', email: 'Zed@Example.com', orgId: 'org-1' },
      { id: 'b', credential: 'fp-2', email: 'zed@example.com ', orgId: 'org-1' },
    ),
    true,
  );
  // Both organisations absent is one organisation.
  assert.equal(sameLogin({ id: 'a', email: 'zed@example.com' }, { id: 'b', email: 'ZED@example.com' }), true);
});

test('one e-mail in two organisations is two logins', () => {
  assert.equal(
    sameLogin({ id: 'a', email: 'zed@example.com', orgId: 'org-1' }, { id: 'b', email: 'zed@example.com', orgId: 'org-2' }),
    false,
  );
  assert.equal(sameLogin({ id: 'a', email: 'zed@example.com', orgId: 'org-1' }, { id: 'b', email: 'zed@example.com' }), false);
});

test('equal fingerprints with no e-mail read are one; nothing read is one with nothing', () => {
  assert.equal(sameLogin({ id: 'a', credential: 'fp-1' }, { id: 'b', credential: 'fp-1', email: 'zed@example.com' }), true);
  assert.equal(sameLogin({ id: 'a' }, { id: 'b' }), false, 'two unread registrations are not one login');
  assert.equal(sameLogin({ id: 'a', email: '' }, { id: 'b', email: '' }), false);
});

test('the relation closes transitively, in registration order', () => {
  const accounts = [
    { id: 'a', credential: 'fp-1', email: 'zed@example.com', orgId: 'org-1' },
    { id: 'x', credential: 'fp-7', email: 'other@example.com' },
    { id: 'b', credential: 'fp-2', email: 'zed@example.com', orgId: 'org-1' },
    { id: 'c', credential: 'fp-2' },
  ];
  // `a` and `c` share nothing directly; `b` joins them.
  assert.deepEqual(ids(loginGroups(accounts)), [['a', 'b', 'c'], ['x']]);
  assert.deepEqual(ids(loginGroups([])), []);
});

test('the machine login answering as a registered profile is one group whose primary is the profile', () => {
  const accounts = [
    { id: 'default', builtIn: true, credential: 'fp-9', email: 'me@example.com' },
    { id: 'account-b', builtIn: false, credential: 'fp-9', email: 'me@example.com' },
    { id: 'account-c', builtIn: false, credential: 'fp-3' },
  ];
  const groups = loginGroups(accounts);
  assert.deepEqual(ids(groups), [['default', 'account-b'], ['account-c']]);
  assert.equal(primaryOf(groups[0]!)?.id, 'account-b');
  assert.equal(primaryOf(groups[1]!)?.id, 'account-c');
  // A group of the machine login alone is known by it.
  assert.equal(primaryOf([accounts[0]!])?.id, 'default');
});
