/**
 * A login has an end, and the console says so before it comes.
 *
 * The CLI's login blob carries two clocks. `expiresAt` is the ACCESS token's:
 * a few hours, renewed by the CLI itself and by the keep-alive. The other,
 * `refreshTokenExpiresAt`, is the LOGIN's: about a month after the sign-in,
 * and nothing renews past it. The console read only the first, so a profile
 * read `ok` until the day it silently read `signed-out`.
 *
 * Held here: the view carries the login's end; inside the lead the login reads
 * `expiring` — still spendable — and a person is told once per end date;
 * `expiring` means "nothing will renew this before it ends" and nothing else,
 * so a login that renews itself never reads it for an access token's last
 * minutes; and the login's own word stays readable under the breaker's
 * `unusable`.
 */

// Redirects the state dirs before the accounts modules resolve them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Accounts, type AccountView } from '../server/accounts/index.ts';
import { LOGIN_END_WARN_MS } from '../server/accounts/keep-alive.ts';
import type { Exec } from '../server/accounts/credentials.ts';
import { STATE_SANDBOX } from './state-sandbox.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The CLI, as far as these tests need it: `auth status` answers nothing, and nothing else is run. */
const exec: Exec = async () => ({ stdout: '' });

/** A usage endpoint that always answers — the reads here are about the login, not the meters. */
const fetchFn = (async () => new Response(
  JSON.stringify({ five_hour: { utilization: 5, resets_at: new Date(Date.now() + 2 * HOUR).toISOString() } }),
  { status: 200, headers: { 'content-type': 'application/json' } },
)) as typeof fetch;

type Told = { id: string; endsAt: string; state: string };

function console_(name: string, told: Told[] = []) {
  return new Accounts({
    platform: 'linux', exec, fetchFn, usageBase: 'http://usage.invalid',
    learnedFile: join(STATE_SANDBOX, `learned-login-end-${name}.json`),
    onLoginEnding: (view, endsAt) => told.push({ id: view.id, endsAt, state: view.authState ?? '' }),
  });
}

/** A login blob as the CLI writes it: the access token's clock, and — with a refresh token — the login's. */
function blob(o: { access: number; ends?: number; refresh?: boolean; token?: string }): string {
  return JSON.stringify({
    claudeAiOauth: {
      accessToken: o.token ?? 'an-access-token',
      expiresAt: o.access,
      subscriptionType: 'max',
      ...(o.refresh === false ? {} : { refreshToken: 'renews-it' }),
      ...(o.ends !== undefined ? { refreshTokenExpiresAt: o.ends } : {}),
    },
  });
}

async function viewOf(accounts: Accounts, id: string): Promise<AccountView> {
  const view = (await accounts.list()).find((a) => a.id === id);
  assert.ok(view, `the view of ${id}`);
  return view;
}

test('a login shows when it ends; far from its end it reads ok and nobody is told', async () => {
  const told: Told[] = [];
  const accounts = console_('far', told);
  try {
    const { id, dir } = accounts.beginProfile('far');
    const ends = Date.now() + 20 * DAY;
    writeFileSync(join(dir, '.credentials.json'), blob({ access: Date.now() + 6 * HOUR, ends }));
    const view = await viewOf(accounts, id);
    assert.equal(view.loginEndsAt, new Date(ends).toISOString());
    assert.equal(view.authState, 'ok');
    assert.equal(view.loginState, 'ok');
    await sleep(20);
    assert.deepEqual(told, []);
    await accounts.remove(id);
  } finally { accounts.stop(); }
});

test('inside the lead a login reads expiring, stays spendable, and a person is told once per end date', async () => {
  const told: Told[] = [];
  const accounts = console_('lead', told);
  try {
    const { id, dir } = accounts.beginProfile('soon');
    const ends = Date.now() + LOGIN_END_WARN_MS - HOUR;
    writeFileSync(join(dir, '.credentials.json'), blob({ access: Date.now() + 6 * HOUR, ends }));
    const view = await viewOf(accounts, id);
    assert.equal(view.authState, 'expiring', 'nothing renews it past its end, and the end is near');
    assert.equal(view.loginEndsAt, new Date(ends).toISOString());
    assert.equal(view.breaker?.candidate, true, 'an expiring login still runs work — it is a warning, not a wall');
    assert.ok(accounts.rankAccounts(null).includes(id));
    await sleep(20);
    assert.deepEqual(told, [{ id, endsAt: new Date(ends).toISOString(), state: 'expiring' }]);

    // Read again, and again through the poller: the same end is one notice.
    await accounts.refreshUsage(id);
    await accounts.list();
    await sleep(20);
    assert.equal(told.length, 1, 'told once for this end date');

    // The person signs in again: a new end, far off — back to ok, and silent.
    const renewed = Date.now() + 29 * DAY;
    writeFileSync(join(dir, '.credentials.json'), blob({ access: Date.now() + 8 * HOUR, ends: renewed, token: 'a-new-access-token' }));
    await accounts.completeLogin(id);
    const after = await viewOf(accounts, id);
    assert.equal(after.authState, 'ok');
    assert.equal(after.loginEndsAt, new Date(renewed).toISOString());
    await sleep(20);
    assert.equal(told.length, 1);
    await accounts.remove(id);
  } finally { accounts.stop(); }
});

test('expiring means nothing will renew it: a login that renews itself never reads it for an access token\'s last minutes', async () => {
  const accounts = console_('window');
  try {
    // Five minutes of access token left, a refresh token, and a month of login: it renews itself.
    const renews = accounts.beginProfile('renews');
    writeFileSync(join(renews.dir, '.credentials.json'), blob({ access: Date.now() + 5 * MIN, ends: Date.now() + 25 * DAY }));
    assert.equal((await viewOf(accounts, renews.id)).authState, 'ok');

    // The same five minutes with nothing to renew them: that login is about to end.
    const bare = accounts.beginProfile('bare');
    writeFileSync(join(bare.dir, '.credentials.json'), blob({ access: Date.now() + 5 * MIN, refresh: false }));
    const view = await viewOf(accounts, bare.id);
    assert.equal(view.authState, 'expiring');
    assert.equal(view.loginEndsAt, undefined, 'a blob with nothing to renew it has no later end to show');
    await accounts.remove(renews.id);
    await accounts.remove(bare.id);
  } finally { accounts.stop(); }
});

test('past its end a refresh token renews nothing: the access token on hand is the last of the login', async () => {
  const accounts = console_('ended');
  try {
    // The login ended an hour ago; the access token minted before that still has two hours.
    const last = accounts.beginProfile('last-hours');
    writeFileSync(join(last.dir, '.credentials.json'), blob({ access: Date.now() + 2 * HOUR, ends: Date.now() - HOUR }));
    assert.equal((await viewOf(accounts, last.id)).authState, 'expiring');

    // …and once that lapses too there is nothing left: expired, never `refreshable`.
    const gone = accounts.beginProfile('gone');
    writeFileSync(join(gone.dir, '.credentials.json'), blob({ access: Date.now() - MIN, ends: Date.now() - HOUR }));
    assert.equal((await viewOf(accounts, gone.id)).authState, 'expired');
    await accounts.remove(last.id);
    await accounts.remove(gone.id);
  } finally { accounts.stop(); }
});

test('the login\'s own word stays readable under the breaker\'s unusable', async () => {
  const accounts = console_('under-the-breaker');
  try {
    const { id, dir } = accounts.beginProfile('held');
    writeFileSync(join(dir, '.credentials.json'), blob({ access: Date.now() + 6 * HOUR, ends: Date.now() + 20 * DAY }));
    await viewOf(accounts, id);
    accounts.retire(id, undefined, 'organization policy blocks this credential', 'classifier', 'org-policy');
    const view = await viewOf(accounts, id);
    assert.equal(view.authState, 'unusable', 'the breaker speaks for whether it can be spent');
    assert.equal(view.loginState, 'ok', 'and the login itself is fine — a new sign-in is not what it needs');
    await accounts.remove(id);
  } finally { accounts.stop(); }
});

test('a login the CLI emptied still says when it ended; a stamp still ahead is not an end', async () => {
  const told: Told[] = [];
  const accounts = console_('emptied', told);
  /** What the CLI leaves of a login it can no longer renew: empty tokens, and the end stamp. */
  const emptied = (ends: number) => JSON.stringify({
    claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: null, refreshTokenExpiresAt: ends, subscriptionType: 'max' },
  });
  try {
    const lapsed = accounts.beginProfile('lapsed');
    const ended = Date.now() - 27 * DAY;
    writeFileSync(join(lapsed.dir, '.credentials.json'), emptied(ended));
    const view = await viewOf(accounts, lapsed.id);
    assert.equal(view.signedIn, false);
    assert.equal(view.authState, 'signed-out');
    assert.equal(view.loginEndsAt, new Date(ended).toISOString(), 'the row can say since when');

    // Signed out by hand before its end: the stamp is ahead, and nothing ended then.
    const byHand = accounts.beginProfile('signed-out-by-hand');
    writeFileSync(join(byHand.dir, '.credentials.json'), emptied(Date.now() + 10 * DAY));
    const other = await viewOf(accounts, byHand.id);
    assert.equal(other.authState, 'signed-out');
    assert.equal(other.loginEndsAt, undefined);

    await sleep(20);
    assert.deepEqual(told, [], 'a login that already ended is not "ending soon"');
    await accounts.remove(lapsed.id);
    await accounts.remove(byHand.id);
  } finally { accounts.stop(); }
});

test('a token account has its own clock, and no login end', async () => {
  const accounts = console_('token');
  try {
    const view = await accounts.addToken('a-year', 'sk-ant-oat01-abcdefghijklmnop');
    assert.equal(view.loginEndsAt, undefined);
    assert.ok(view.tokenExpiresAt, 'its year is told by tokenExpiresAt');
    await accounts.remove(view.id);
  } finally { accounts.stop(); }
});
