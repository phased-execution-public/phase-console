/**
 * "Refresh every account" reads the logins back, as a row's own Refresh does.
 *
 * A profile's login is read back when its sign-in terminal ends, and when a
 * person presses Refresh on its row. The page's one button for every account
 * re-read the meters and nothing else — so a sign-in made anywhere the console
 * did not open (another console of this machine, the person's own terminal)
 * left the row without the address it signed in as until somebody found the
 * row's own button. Two buttons with one name did two different things.
 *
 * Every profile is asked, a few at a time: each read starts a `claude`, and a
 * machine with a dozen profiles must not start a dozen at once for one press.
 * A read never spends — no check is started by it.
 *
 * Every terminal and every `claude` here is a fake in this process.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Exec } from '../server/accounts/credentials.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { consoleWithFakeTerminals, signIn, sleep } = await import('./signin-harness.ts');
const { profileConfigDir } = await import('../server/accounts/store.ts');

type Console = ReturnType<typeof consoleWithFakeTerminals>;

/** Count the logins asked for, and how many were being asked at once. */
function countingCli(con: Console) {
  const seen = { asked: [] as string[], live: 0, most: 0 };
  const exec: Exec = async (_command, args, opts) => {
    if (args.join(' ') !== 'auth status') return { stdout: '' };
    seen.asked.push(String(opts?.env?.CLAUDE_CONFIG_DIR ?? ''));
    seen.live += 1;
    seen.most = Math.max(seen.most, seen.live);
    await sleep(15);
    seen.live -= 1;
    return { stdout: '' };
  };
  (con.svc.accounts as unknown as { exec: Exec }).exec = exec;
  return seen;
}

test('Refresh every account reads back a sign-in made outside the console — the row says who signed in', async () => {
  const con = consoleWithFakeTerminals();
  try {
    // Registered here and already on the page, signed out…
    const { id } = con.svc.accounts.beginProfile('night');
    const before = (await con.svc.listAccounts()).find((account) => account.id === id);
    assert.equal(before?.signedIn, false);
    assert.equal(before?.email, undefined);
    // …then signed in somewhere the console did not open.
    signIn(id);

    const views = await con.svc.refreshAllAccounts();
    const view = views.find((account) => account.id === id);
    assert.equal(view?.signedIn, true);
    assert.equal(view?.email, 'night@example.com', 'the address it signed in as, read back like the row\'s own Refresh reads it');
    assert.equal(con.checks.length, 0, 'a read never spends');
    assert.equal(con.said.length, 0, 'and a read announces nothing');
  } finally { con.cleanup(); }
});

test('Refresh every account asks every profile, a few at a time — and only profiles', async () => {
  const con = consoleWithFakeTerminals();
  try {
    const profiles = ['one', 'two', 'three', 'four', 'five', 'six'].map((name) => con.svc.accounts.beginProfile(name).id);
    for (const id of profiles) signIn(id, `${id}@example.com`);
    const token = await con.svc.accounts.addToken('ci', 'sk-ant-oat01-refreshall0000000000000');
    // The registry outlives one console in this process: count what this one lists.
    const registered = (await con.svc.listAccounts()).filter((account) => account.kind === 'profile').length;
    assert.ok(registered >= profiles.length);
    const seen = countingCli(con);

    await con.svc.refreshAllAccounts();

    assert.equal(seen.asked.length, registered, 'one read per profile — the machine login and a token have no profile to ask');
    for (const id of profiles) assert.ok(seen.asked.includes(profileConfigDir(id)), `asked under ${id}'s own directory`);
    assert.equal(seen.asked.includes(profileConfigDir(token.id)), false);
    assert.equal(new Set(seen.asked).size, seen.asked.length, 'and nobody twice');
    assert.ok(seen.most > 1, 'together, not one after another');
    assert.ok(seen.most <= 4, `never more than four at once (saw ${seen.most})`);
  } finally { con.cleanup(); }
});
