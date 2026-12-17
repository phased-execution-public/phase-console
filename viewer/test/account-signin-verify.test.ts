/**
 * A sign-in finished on an account the breaker still sets aside is checked at
 * once, instead of held unusable for half an hour (#541).
 *
 * What the console learns about a credential is keyed by WHERE the credential
 * lives, so a fresh sign-in inherits whatever the old login earned — a
 * retirement the classifier wrote weeks ago included. A good usage read only
 * demotes that to `suspect`, and a suspect clears after thirty minutes of good
 * reads. For those thirty minutes the row of a login that works said
 * `unusable`, and its one button was "Sign in again".
 *
 * The question a sign-in asks is the one the one-turn check answers, and a
 * person's own Sign in press is the licence to ask it: an accepted check
 * clears the classifier's word, a refused one retires the credential on fresh
 * evidence. Only that press starts it. A cancelled sign-in, a Refresh, a
 * quarantine and a retirement a person or an earlier check wrote start nothing.
 *
 * Every terminal and every check here is a fake in this process.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.PHASE_CONSOLE_LOG = '';

const {
  CHECK_REFUSED, consoleWithFakeTerminals, signIn, signInMachine, sleep, until, viewOf,
} = await import('./signin-harness.ts');

/** The person whose press opens the sign-in — what the route derives from the request. */
const PERSON = { by: 'night-shift', via: 'api' as const, origin: 'local', remoteUser: null };
const POLICY = 'organization policy blocks this credential';

type Console = ReturnType<typeof consoleWithFakeTerminals>;

/** Open a sign-in for a new profile as a person, and set the account aside the way the classifier does. */
async function heldSignIn(con: Console, by: 'classifier' | 'operator' | 'probe' = 'classifier') {
  const started = await con.svc.beginAccountLogin({ name: 'night' }, PERSON);
  const id = started.accountId;
  con.svc.accounts.retire(id, undefined, POLICY, by, 'org-policy');
  assert.equal(con.svc.accounts.entitlementOf(id).state, 'retired');
  // The check's proof must post-date the retirement it answers.
  await sleep(5);
  return { id, sessionId: started.terminal!.sessionId };
}

test('#541: a sign-in that finishes on a set-aside account is checked at once — accepted, it is entitled within the same breath', async () => {
  const con = consoleWithFakeTerminals();
  const spent: number[] = [];
  const ceiling = con.svc.startCeiling as unknown as { spendUsd(usd: number): void };
  const spendUsd = ceiling.spendUsd.bind(ceiling);
  ceiling.spendUsd = (usd) => { spent.push(usd); spendUsd(usd); };
  try {
    const { id } = await heldSignIn(con);
    signIn(id);
    con.ptys[0]!.exit(0);
    await until('the sign-in is announced', () => con.said.length > 0);

    assert.equal(con.checks.length, 1, 'one check, for the one press');
    assert.equal(con.checks[0]!.id, id);
    assert.deepEqual(con.checks[0]!.actor, { ...PERSON, door: 'operator', trigger: 'sign-in' }, 'the person who pressed Sign in, through the press door');

    const view = await viewOf(con.svc, id);
    assert.equal(view?.entitlement.state, 'entitled');
    assert.equal(view?.entitlement.by, 'probe');
    assert.equal(view?.authState, 'ok', 'and the row no longer says unusable');
    assert.equal(con.svc.accounts.rankAccounts(null).includes(id), true, 'back in the rank');

    assert.deepEqual(con.said.map((notice) => notice.title), ['Account verified — night@example.com']);
    assert.match(con.said[0]!.body, /a one-turn check/);
    assert.match(con.said[0]!.body, /available to runs/);
    assert.deepEqual(spent, [0.0021], 'what the check spent reaches the start ceiling');
  } finally { con.cleanup(); }
});

test('#541: a suspect — the half-hour hold a good read leaves — is cleared by the same check', async () => {
  const con = consoleWithFakeTerminals();
  try {
    const { id } = await heldSignIn(con);
    // A usage read lands after the retirement: the breaker demotes it to `suspect`.
    const facade = con.svc.accounts as unknown as {
      learned: { noteRead(fingerprint: string, read: { successAt: string }): void };
    };
    facade.learned.noteRead(con.svc.accounts.fingerprintOf(id), { successAt: new Date().toISOString() });
    assert.equal(con.svc.accounts.entitlementOf(id).state, 'suspect');
    await sleep(5);

    signIn(id);
    con.ptys[0]!.exit(0);
    await until('the sign-in is announced', () => con.said.length > 0);
    assert.equal(con.checks.length, 1);
    assert.equal((await viewOf(con.svc, id))?.entitlement.state, 'entitled');
    assert.deepEqual(con.said.map((notice) => notice.title), ['Account verified — night@example.com']);
  } finally { con.cleanup(); }
});

test('#541: a check the API refuses retires the credential on fresh evidence, and the notice says so — never "available to runs"', async () => {
  const con = consoleWithFakeTerminals();
  con.check.lines = CHECK_REFUSED;
  try {
    const { id } = await heldSignIn(con);
    signIn(id);
    con.ptys[0]!.exit(0);
    await until('the sign-in is announced', () => con.said.length > 0);

    assert.equal(con.checks.length, 1);
    const view = await viewOf(con.svc, id);
    assert.equal(view?.entitlement.state, 'retired');
    assert.equal(view?.entitlement.by, 'probe', 'the check\'s own retirement now — a person clears it');
    assert.equal(view?.signedIn, true);

    assert.deepEqual(con.said.map((notice) => notice.title), ['Still refused — night@example.com']);
    assert.match(con.said[0]!.body, /a one-turn check was refused/);
    assert.match(con.said[0]!.body, /The API said: “Your organization has disabled Claude subscription access\.”/,
      'the API\'s own sentence, kept beside the kind it returned (#455)');
    assert.equal(view?.entitlement.evidence?.matched, 'oauth_org_not_allowed');
    assert.doesNotMatch(con.said[0]!.body, /is now available to runs/);
  } finally { con.cleanup(); }
});

test('#541: only a finished sign-in a person pressed starts a check — a cancelled one, a failed one and a press nobody made start none', async () => {
  const con = consoleWithFakeTerminals();
  try {
    // Closed with its ✕: read back (#543), never checked.
    const cancelled = await heldSignIn(con);
    signIn(cancelled.id);
    con.inner.terminals.kill(cancelled.sessionId);
    await until('the cancelled sign-in is read back', async () => (await viewOf(con.svc, cancelled.id))?.signedIn === true);
    await sleep(60);
    assert.equal(con.checks.length, 0, 'a cancelled sign-in spends nothing');
    assert.equal(con.svc.accounts.entitlementOf(cancelled.id).state, 'retired');
    assert.equal(con.said.length, 0, 'and a terminal a person closed is not announced');

    // The CLI exited non-zero.
    const failed = await heldSignIn(con);
    signIn(failed.id, 'day@example.com');
    con.ptys[1]!.exit(1);
    await until('the failed sign-in is announced', () => con.said.length > 0);
    assert.equal(con.checks.length, 0, 'a sign-in that did not end well is not proof of a press to act on');

    // A sign-in nobody is recorded as pressing (a harness, an older caller) — on
    // the account whose sign-in was cancelled above, so that press is proven
    // spent with its terminal rather than left as a licence for the next one.
    await con.svc.beginAccountLogin({ accountId: cancelled.id });
    con.ptys[2]!.exit(0);
    await until('the unattributed sign-in is announced', () => con.said.length > 1);
    assert.equal(con.checks.length, 0, 'no person, no spend');

    // A set-aside account that signed in is never called available.
    assert.deepEqual(con.said.map((notice) => notice.title), [
      'Signed in, still set aside — day@example.com',
      'Signed in, still set aside — night@example.com',
    ]);
    for (const notice of con.said) {
      assert.doesNotMatch(notice.body, /is now available to runs/);
      assert.match(notice.body, /Settings → Claude accounts/);
    }
  } finally { con.cleanup(); }
});

test('#541: a retirement a person or an earlier check wrote, and a quarantine, are not argued with by a sign-in', async () => {
  const con = consoleWithFakeTerminals();
  try {
    const person = await heldSignIn(con, 'operator');
    signIn(person.id);
    con.ptys[0]!.exit(0);
    await until('the first sign-in is announced', () => con.said.length > 0);
    assert.equal(con.checks.length, 0, 'a person retired it; a person clears it');
    assert.equal(con.svc.accounts.entitlementOf(person.id).by, 'operator');

    const checked = await heldSignIn(con, 'probe');
    signIn(checked.id, 'day@example.com');
    con.ptys[1]!.exit(0);
    await until('the second sign-in is announced', () => con.said.length > 1);
    assert.equal(con.checks.length, 0, 'a check already refused it');

    // Two classifier refusals in a day quarantine the credential: only a person ends that.
    const quarantined = await heldSignIn(con);
    con.svc.accounts.retire(quarantined.id, undefined, POLICY, 'classifier', 'org-policy');
    await sleep(5);
    signIn(quarantined.id, 'dusk@example.com');
    con.ptys[2]!.exit(0);
    await until('the third sign-in is announced', () => con.said.length > 2);
    assert.equal(con.checks.length, 0, 'a quarantine is not argued with');
    assert.equal(con.svc.accounts.entitlementOf(quarantined.id).state, 'retired');

    assert.deepEqual(con.said.map((notice) => notice.title), [
      'Signed in, still set aside — night@example.com',
      'Signed in, still set aside — day@example.com',
      'Signed in, still set aside — dusk@example.com',
    ]);
  } finally { con.cleanup(); }
});

test('#541: a check the API accepted on an account something else still holds says so — never "could not get an answer"', async () => {
  // Two words can hold one account: its organisation's, written by the
  // classifier, and its own, written by a person. The sign-in's check answers
  // the first and is not the second's to overrule — and the notice read "a
  // one-turn check could not get an answer (a one-turn session completed)".
  const con = consoleWithFakeTerminals();
  try {
    const started = await con.svc.beginAccountLogin({ name: 'night' }, PERSON);
    const id = started.accountId;
    const facade = con.svc.accounts as unknown as {
      fingerprintOf(id: string): string;
      learned: { noteIdentity(fingerprint: string, who: { label: string; orgId: string }): void };
    };
    // A person set this login aside…
    con.svc.accounts.retire(id, undefined, 'set aside by hand until the invoice is settled', 'operator', 'org-policy');
    // …and a sibling login's refusal then closed their organisation.
    const sibling = con.svc.accounts.beginProfile('day').id;
    facade.learned.noteIdentity(facade.fingerprintOf(id), { label: id, orgId: 'org-shared' });
    con.svc.accounts.retire(sibling, 'org-shared', POLICY, 'classifier', 'org-policy');
    assert.equal(con.svc.accounts.entitlementOf(id).via, 'org', 'the organisation\'s word is the one that shows');
    await sleep(5);

    signIn(id);
    con.ptys[0]!.exit(0);
    await until('the sign-in is announced', () => con.said.length > 0);

    assert.equal(con.checks.length, 1, 'the classifier\'s word is argued with, once');
    const after = con.svc.accounts.entitlementOf(id);
    assert.equal(after.state, 'retired', 'the person\'s own retirement stands');
    assert.equal(after.by, 'operator');
    assert.equal(con.said[0]!.title, 'Signed in, still set aside — night@example.com');
    assert.match(con.said[0]!.body, /a one-turn check was accepted/);
    assert.match(con.said[0]!.body, /set aside by hand until the invoice is settled/, 'with what still holds it');
    assert.doesNotMatch(con.said[0]!.body, /could not get an answer/);
  } finally { con.cleanup(); }
});

test('#541: the machine login signed in from the console is checked and announced like any other', async () => {
  // `signedIn` is a profile's field. The sign-in's end read it for every
  // kind, so the machine login's — the one login every console has — was read
  // back and then dropped: no check, and no notice of any kind.
  const con = consoleWithFakeTerminals();
  try {
    con.svc.accounts.retire('default', undefined, POLICY, 'classifier', 'org-policy');
    const started = await con.svc.beginAccountLogin({ accountId: 'default' }, PERSON);
    assert.equal(started.mode, 'embedded', 'the machine login signs in with the CLI\'s own `claude auth login`');
    signInMachine(con.home);
    con.ptys[0]!.exit(0);
    await until('the sign-in is announced', () => con.said.length > 0);

    assert.deepEqual(con.checks.map((check) => check.id), ['default'], 'one check, under the machine login');
    assert.equal(con.svc.accounts.entitlementOf('default').state, 'entitled');
    assert.equal(con.said[0]!.title, 'Account verified — night@example.com');
  } finally { con.cleanup(); }
});

test('#541: a machine login nothing holds is announced as signed in, and one nobody signed into says nothing', async () => {
  const con = consoleWithFakeTerminals();
  try {
    // A terminal that ended well with no login written: nothing to say.
    await con.svc.beginAccountLogin({ accountId: 'default' }, PERSON);
    con.ptys[0]!.exit(0);
    await sleep(60);
    assert.equal(con.said.length, 0);
    assert.equal(con.checks.length, 0);

    await con.svc.beginAccountLogin({ accountId: 'default' }, PERSON);
    signInMachine(con.home);
    con.ptys[1]!.exit(0);
    await until('the sign-in is announced', () => con.said.length > 0);
    assert.equal(con.said[0]!.title, 'Account signed in');
    assert.match(con.said[0]!.body, /night@example\.com is now available to runs/);
    assert.equal(con.checks.length, 0, 'nothing held it, so nothing is spent');
  } finally { con.cleanup(); }
});

test('#541: Refresh never starts a check — a read does not spend', async () => {
  const con = consoleWithFakeTerminals();
  try {
    const { id, sessionId } = await heldSignIn(con);
    signIn(id);
    // The person signs in and then presses Refresh on the row, and Refresh every account.
    await con.svc.refreshAccount(id);
    await con.svc.refreshAllAccounts();
    await sleep(60);
    assert.equal(con.checks.length, 0);
    assert.equal(con.svc.accounts.entitlementOf(id).state, 'retired');
    assert.equal((await viewOf(con.svc, id))?.signedIn, true, 'the read-back is all a Refresh does');
    con.inner.terminals.kill(sessionId);
  } finally { con.cleanup(); }
});

test('#541: an account nothing holds is announced as before, with no check', async () => {
  const con = consoleWithFakeTerminals();
  try {
    const started = await con.svc.beginAccountLogin({ name: 'night' }, PERSON);
    signIn(started.accountId);
    con.ptys[0]!.exit(0);
    await until('the sign-in is announced', () => con.said.length > 0);
    assert.equal(con.checks.length, 0, 'nothing to verify, nothing spent');
    assert.deepEqual(con.said, [{
      title: 'Account signed in', body: 'night@example.com is now available to runs on this console.',
    }]);
  } finally { con.cleanup(); }
});
