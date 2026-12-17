/**
 * The CLI's login is read from the keychain item filed under the OS user (#462).
 *
 * macOS keys a generic password by service AND account. The CLI files a login
 * under the user's name, and can file a second item of the SAME service under
 * another account name — its sign-ins for MCP servers, with no login in it. A
 * lookup by service alone answers whichever the keychain lists first, so a
 * machine that was signed in read "signed out" on every console.
 *
 * Held here: the user's item is asked for first; a login filed under any other
 * name is still found by its service; a profile reads its own hashed item and
 * never the plain one; and every call stays a lookup — the CLI's store is read,
 * never written.
 */

// Redirects the state dirs before `credentials.ts` resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Credentials, KEYCHAIN_READS, claudeKeychainService, type Exec } from '../server/accounts/credentials.ts';

type Item = { service: string; account: string; secret: string };

/**
 * A keychain of items, answered the way `security find-generic-password` does:
 * by service, and by account when one is named — the first match wins, and no
 * match is an error.
 */
function keychain(items: Item[]) {
  const calls: string[][] = [];
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args]);
    if (file !== 'security' || args[0] !== 'find-generic-password') throw new Error(`unexpected: ${file} ${args[0]}`);
    const service = args[args.indexOf('-s') + 1];
    const account = args.includes('-a') ? args[args.indexOf('-a') + 1] : undefined;
    const hit = items.find((item) => item.service === service && (account === undefined || item.account === account));
    if (!hit) throw new Error('The specified item could not be found in the keychain.');
    return { stdout: `${hit.secret}\n` };
  };
  return { exec, calls };
}

const MACHINE = claudeKeychainService(null);

/** A login blob as the CLI writes it. */
const login = (accessToken: string) =>
  JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: 'renews-it', expiresAt: 1_900_000_000_000 } });

/** What the CLI files beside the login under another account name: MCP sign-ins, and no login. */
const MCP_ONLY = JSON.stringify({ mcpOAuth: { 'a-server|0123abcd': { accessToken: 'an-mcp-token' } } });

const credentials = (exec: Exec, user: string) => new Credentials(exec, 'darwin', undefined, undefined, user);

test('#462: the machine login is read from the item under the OS user, though another item of the same name is listed first', async () => {
  const { exec, calls } = keychain([
    { service: MACHINE, account: 'unknown', secret: MCP_ONLY },
    { service: MACHINE, account: 'ada', secret: login('the-login-of-ada') },
  ]);
  const oauth = await credentials(exec, 'ada').readClaudeOauth(null);
  assert.equal(oauth?.accessToken, 'the-login-of-ada', 'the login, not the item that holds none');
  assert.equal(oauth?.canRefresh, true);
  assert.deepEqual(calls[0], ['security', 'find-generic-password', '-s', MACHINE, '-a', 'ada', '-w'], 'asked by account first');
  assert.equal(calls.length, 1, 'and answered at once — no second lookup');
});

test('#462: a login filed under any other account name is still found by its service alone', async () => {
  const { exec, calls } = keychain([{ service: MACHINE, account: 'an-older-name', secret: login('filed-elsewhere') }]);
  const oauth = await credentials(exec, 'ada').readClaudeOauth(null);
  assert.equal(oauth?.accessToken, 'filed-elsewhere');
  assert.deepEqual(calls.map((call) => call.includes('-a')), [true, false], 'the user\'s item, then the service');
});

test('#462: no login anywhere answers null — an item that holds none is not a login', async () => {
  const none = keychain([]);
  assert.equal(await credentials(none.exec, 'ada').readClaudeOauth(null), null);
  const mcpOnly = keychain([{ service: MACHINE, account: 'unknown', secret: MCP_ONLY }]);
  assert.equal(await credentials(mcpOnly.exec, 'ada').readClaudeOauth(null), null);
});

test('#462: a profile reads its own hashed item by the same account name, and never the plain one', async () => {
  const one = claudeKeychainService('/profiles/one/config');
  const { exec } = keychain([
    { service: MACHINE, account: 'ada', secret: login('the-machine-login') },
    { service: one, account: 'unknown', secret: MCP_ONLY },
    { service: one, account: 'ada', secret: login('the-login-of-profile-one') },
  ]);
  const creds = credentials(exec, 'ada');
  assert.equal((await creds.readClaudeOauth('/profiles/one/config'))?.accessToken, 'the-login-of-profile-one');
  assert.equal(
    await creds.readClaudeOauth('/profiles/two/config'), null,
    'a profile with no item of its own is signed out — the machine login is another account\'s credential',
  );
});

test('#462: an emptied login under the user says when it ended, and a live one filed elsewhere still wins', async () => {
  const ended = Date.now() - 5 * 24 * 3_600_000;
  const emptied = JSON.stringify({ claudeAiOauth: { accessToken: '', refreshToken: '', refreshTokenExpiresAt: ended } });
  const only = keychain([
    { service: MACHINE, account: 'unknown', secret: MCP_ONLY },
    { service: MACHINE, account: 'ada', secret: emptied },
  ]);
  assert.deepEqual(await credentials(only.exec, 'ada').readClaudeLogin(null), { oauth: null, endedAt: ended });
  assert.equal(await credentials(only.exec, 'ada').readClaudeOauth(null), null, 'an emptied login is no login');

  const both = keychain([
    { service: MACHINE, account: 'an-older-name', secret: login('still-live') },
    { service: MACHINE, account: 'ada', secret: emptied },
  ]);
  const read = await credentials(both.exec, 'ada').readClaudeLogin(null);
  assert.equal(read.oauth?.accessToken, 'still-live');
  assert.equal(read.endedAt, undefined, 'a login that reads is not an ended one');
});

test('#462: with no user name to ask by, the lookup is by service alone', async () => {
  const { exec, calls } = keychain([{ service: MACHINE, account: 'ada', secret: login('found-by-service') }]);
  assert.equal((await credentials(exec, '').readClaudeOauth(null))?.accessToken, 'found-by-service');
  assert.deepEqual(calls, [['security', 'find-generic-password', '-s', MACHINE, '-w']]);
});

test('#462: every call is a lookup — the CLI\'s store is read, never written, and no secret rides argv', async () => {
  const { exec, calls } = keychain([
    { service: MACHINE, account: 'unknown', secret: MCP_ONLY },
    { service: MACHINE, account: 'ada', secret: login('the-login-of-ada') },
  ]);
  const creds = credentials(exec, 'ada');
  await creds.readClaudeOauth(null);
  await creds.readClaudeOauth('/profiles/absent/config');
  assert.ok(calls.length >= 3);
  for (const call of calls) {
    assert.equal(call[0], 'security');
    assert.ok(KEYCHAIN_READS.has(call[1] ?? ''), `a read verb: ${call[1]}`);
    assert.ok(!call.join(' ').includes('the-login-of-ada'), 'the secret is an answer, never an argument');
  }
});
