/**
 * Sign out (steady-console phase 27, #548) — `POST /api/accounts/:id/sign-out`.
 *
 * A profile could be signed IN from the console but never out: a person who
 * wanted a login gone had to find its config dir and run the CLI by hand, or
 * remove the registration and lose its name, its settings and its places in
 * every pool. Held here: the route runs the CLI's own `claude auth logout`
 * with `CLAUDE_CONFIG_DIR` the profile's config dir and nothing else; the
 * account then reads `signed-out` and keeps its id, its name, its settings,
 * its places and what the machine learned about it; the console writes
 * nothing to the CLI's store itself; and `accounts.signed-out` is logged. The
 * refusals: 409 naming the run while a live session pays on it
 * (`accounts.sign-out-refused`), 400 for the machine login and a token, 403
 * without `--allow-accounts`, 501 when the CLI has no `auth logout`.
 *
 * Every `claude` this file reaches is a stub placed FIRST on PATH: the real
 * CLI is never asked to sign anything out.
 */

import './state-sandbox.ts';

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import type { Exec } from '../server/accounts/credentials.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { Credentials } = await import('../server/accounts/credentials.ts');
const { ACCOUNTS_DIR } = await import('../server/accounts/store.ts');
const { recent } = await import('../server/log.ts');
const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { handleApi } = await import('../server/api/routes.ts');

const quietExec: Exec = async () => ({ stdout: '' });

/* ---------------- the stub CLI, first on PATH ---------------- */

const STUB = mkdtempSync(join(tmpdir(), 'pc-p27-signout-bin-'));
const STUB_LOG = join(STUB, 'calls.log');
writeFileSync(join(STUB, 'claude'), `#!/bin/sh
printf '%s|%s\\n' "$*" "\${CLAUDE_CONFIG_DIR:-}" >> "$P27_STUB_LOG"
if [ "$1" = "auth" ] && [ "$2" = "logout" ]; then
  if [ -n "$P27_STUB_NO_LOGOUT" ]; then echo "error: unknown command 'logout'" >&2; exit 1; fi
  if [ -z "$P27_STUB_KEEP" ]; then rm -f "$CLAUDE_CONFIG_DIR/.credentials.json"; fi
  echo "Successfully logged out from your Anthropic account."
  exit 0
fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo '{"loggedIn": false}'; exit 0; fi
exit 1
`);
chmodSync(join(STUB, 'claude'), 0o755);
const SAVED = { PATH: process.env.PATH };
process.env.PATH = `${STUB}:${process.env.PATH ?? ''}`;
process.env.P27_STUB_LOG = STUB_LOG;
const OPEN: { close(): void }[] = [];
after(() => {
  for (const svc of OPEN.splice(0)) svc.close();
  process.env.PATH = SAVED.PATH;
  delete process.env.P27_STUB_LOG;
  delete process.env.P27_STUB_KEEP;
  delete process.env.P27_STUB_NO_LOGOUT;
  rmSync(STUB, { recursive: true, force: true });
});

/** The stub's `auth logout` calls, each with the config dir it ran under. */
const logouts = (): string[] => (existsSync(STUB_LOG) ? readFileSync(STUB_LOG, 'utf8') : '')
  .split('\n').filter((line) => line.startsWith('auth logout|')).map((line) => line.slice('auth logout|'.length));

/* ---------------- a console over a sandboxed store ---------------- */

function service(allowAccounts = true) {
  const root = mkdtempSync(join(tmpdir(), 'pc-p27-signout-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAccounts,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  // Secrets in a 0600 file under the sandbox, never the operator's keychain (#200).
  (svc.accounts as unknown as Record<string, unknown>).creds = new Credentials(quietExec, 'linux', join(root, 'home'), ACCOUNTS_DIR);
  assert.equal(svc.open(root).ok, true);
  OPEN.push(svc);
  return svc;
}

type Captured = { status: number; body: Record<string, unknown> };

async function post(svc: unknown, path: string, body: Record<string, unknown> = {}): Promise<Captured> {
  const out: Captured = { status: 0, body: {} };
  const req = {
    method: 'POST',
    headers: { 'x-phase-console': '1', 'user-agent': 'Mozilla/5.0 (Macintosh)', host: '127.0.0.1:4130' },
    on() { return this; },
    [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); },
  };
  const res = {
    req,
    writeHead(status: number) { out.status = status; return this; },
    end(chunk: unknown) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
      try { out.body = JSON.parse(text) as Record<string, unknown>; } catch { out.body = { text }; }
    },
    on() { return this; },
  };
  await handleApi({ service: svc } as never, req as never, res as never, new URL(`http://127.0.0.1${path}`));
  return out;
}

/** A profile signed in the CLI's way: its login blob and its identity in its own config dir. */
function signedInProfile(svc: InstanceType<typeof Service>, name: string) {
  const profile = svc.accounts.beginProfile(name);
  writeFileSync(join(profile.dir, '.credentials.json'), JSON.stringify({
    claudeAiOauth: {
      accessToken: `tok-${name}`, refreshToken: `ref-${name}`, expiresAt: Date.now() + 3_600_000,
      refreshTokenExpiresAt: Date.now() + 20 * 86_400_000, subscriptionType: 'max',
    },
  }));
  writeFileSync(join(profile.dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: `${name}@example.com`, organizationUuid: 'org-1' } }));
  return profile;
}

const viewOf = async (svc: InstanceType<typeof Service>, id: string) => (await svc.accounts.list()).find((view) => view.id === id);
const logged = (event: string, account: string) => recent(500).some((entry) => entry.event === event && entry.data?.account === account);

test('SO-1: Sign out runs the CLI\'s own `auth logout` under the profile\'s config dir, and the account reads signed out with everything else kept', async () => {
  const svc = service();
  const profile = signedInProfile(svc, 'work');
  assert.equal((await viewOf(svc, profile.id))?.loginState, 'ok', 'signed in before');
  const wall = new Date(Date.now() + 3_600_000).toISOString();
  svc.accounts.markLimited(profile.id, 'five_hour', wall);
  const before = logouts().length;

  const out = await post(svc, `/api/accounts/${profile.id}/sign-out`);
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.deepEqual(logouts().slice(before), [profile.dir], 'one `claude auth logout`, under the profile\'s own config dir');
  const account = out.body.account as { id: string; name?: string; loginState?: string };
  assert.equal(account.id, profile.id);
  assert.equal(account.name, 'work');
  assert.equal(account.loginState, 'signed-out', 'it reads what the CLI left');
  // The registration is whole: still listed, its learned wall kept, its settings kept.
  assert.ok(svc.accounts.accountIds().includes(profile.id), 'every pool that names it still finds it');
  assert.equal(svc.accounts.limitedUntil(profile.id).five_hour, wall, 'what the machine learned about it stays');
  assert.ok(logged('accounts.signed-out', profile.id), 'accounts.signed-out is logged');
});

test('SO-2: the console writes nothing to the CLI\'s store itself — a CLI that leaves its store leaves it as it was', async () => {
  const svc = service();
  const profile = signedInProfile(svc, 'kept');
  const store = (file: string) => readFileSync(join(profile.dir, file), 'utf8');
  const was = { credentials: store('.credentials.json'), identity: store('.claude.json') };
  process.env.P27_STUB_KEEP = '1';
  try {
    const out = await post(svc, `/api/accounts/${profile.id}/sign-out`);
    assert.equal(out.status, 200, JSON.stringify(out.body));
  } finally { delete process.env.P27_STUB_KEEP; }
  assert.deepEqual({ credentials: store('.credentials.json'), identity: store('.claude.json') }, was,
    'the store is byte for byte what the CLI left — the console only asked');
});

test('SO-3: a live session paying on the account answers 409 naming the run, and the CLI is never asked', async () => {
  const svc = service();
  const profile = signedInProfile(svc, 'busy');
  // A run this console drives, its one live lane paying as the profile — staged among the
  // service's own runners, so the lanes and the payer are counted by the service's wiring in
  // either edition, never handed to the facade by this test (the free tree runs this case too:
  // `free-tree.test.ts`).
  const runners = (svc as unknown as { runners: Map<string, unknown> }).runners;
  runners.set('demo', {
    laneAccounts: () => [profile.id],
    busy: () => true,
    current: () => ({ id: 'run-live', accountId: profile.id }),
    isSpending: (id: string) => id === profile.id,
    burningOn: () => [],
  });
  try {
    assert.equal((await viewOf(svc, profile.id))?.sessions, 1, 'the view counts the live lane');
    const before = logouts().length;
    const out = await post(svc, `/api/accounts/${profile.id}/sign-out`);
    assert.equal(out.status, 409, JSON.stringify(out.body));
    assert.match(String(out.body.error), /busy pays for demo \(run run-live\) right now — stop it or move it to another account, then sign out/);
    assert.deepEqual(out.body.runs, [{ slug: 'demo', runId: 'run-live' }]);
    assert.equal(logouts().length, before, 'nothing was signed out');
    assert.equal((await viewOf(svc, profile.id))?.loginState, 'ok');
    assert.ok(logged('accounts.sign-out-refused', profile.id));
  } finally {
    runners.delete('demo');
  }
});

test('SO-4: the machine login and a token answer 400 — neither is a login this console signed in', async () => {
  const svc = service();
  const before = logouts().length;
  const machine = await post(svc, '/api/accounts/default/sign-out');
  assert.equal(machine.status, 400);
  assert.match(String(machine.body.error), /the machine login is yours/);
  const token = await svc.accounts.addToken('a token', `sk-ant-oat01-${'p27signout'.repeat(3)}`);
  const tokenOut = await post(svc, `/api/accounts/${token.id}/sign-out`);
  assert.equal(tokenOut.status, 400);
  assert.match(String(tokenOut.body.error), /holds a token, not a login/);
  assert.equal((await post(svc, '/api/accounts/nobody-here/sign-out')).status, 404);
  assert.equal(logouts().length, before, 'the CLI was never asked');
});

test('SO-5: without --allow-accounts the route answers 403', async () => {
  const svc = service(false);
  const profile = signedInProfile(svc, 'closed');
  const out = await post(svc, `/api/accounts/${profile.id}/sign-out`);
  assert.equal(out.status, 403, JSON.stringify(out.body));
});

test('SO-6: a CLI with no `auth logout` answers 501 naming the verb, and the console empties nothing itself', async () => {
  const svc = service();
  const profile = signedInProfile(svc, 'old-cli');
  process.env.P27_STUB_NO_LOGOUT = '1';
  try {
    const out = await post(svc, `/api/accounts/${profile.id}/sign-out`);
    assert.equal(out.status, 501, JSON.stringify(out.body));
    assert.match(String(out.body.error), /has no `auth logout`.*update the CLI, then sign out again/);
  } finally { delete process.env.P27_STUB_NO_LOGOUT; }
  assert.ok(existsSync(join(profile.dir, '.credentials.json')), 'the login is where the CLI left it');
  assert.equal((await viewOf(svc, profile.id))?.loginState, 'ok');
});

test('SO-7 (N-26): *Not used here* is set and cleared by POST /api/accounts/:id/not-used — on a profile and on the machine login — and while it stands the rank and the door refuse it by name', async () => {
  const svc = service();
  const profile = signedInProfile(svc, 'spare');
  const asked = logouts().length;
  const on = await post(svc, `/api/accounts/${profile.id}/not-used`, { notUsed: true });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal((on.body.account as { notUsed?: { by: string } }).notUsed?.by, 'operator');
  assert.ok(logged('accounts.not-used', profile.id), 'the press is journalled');
  assert.ok(!svc.accounts.rankAccounts(null).includes(profile.id), 'out of the rank');
  const door = svc.accounts.headroom(profile.id);
  assert.equal(door.ok, false);
  assert.match(door.ok ? '' : door.reason, /^spare is marked not used here \(by operator\) — use it again under Settings ▸ Accounts/);
  assert.equal((await viewOf(svc, profile.id))?.loginState, 'ok', 'the login is untouched');
  assert.equal(logouts().length, asked, 'the CLI is never asked');

  const off = await post(svc, `/api/accounts/${profile.id}/not-used`, { notUsed: false });
  assert.equal(off.status, 200);
  assert.equal((off.body.account as { notUsed?: unknown }).notUsed, undefined, 'cleared, the mark is gone');
  assert.equal(svc.accounts.headroom(profile.id).ok, true, 'and the door opens as before');

  // The machine login's mark lives at the registry's top level and survives a fresh read.
  assert.equal((await post(svc, '/api/accounts/default/not-used', { notUsed: true })).status, 200);
  assert.ok((await viewOf(svc, 'default'))?.notUsed, 'the machine login carries it');
  const registry = JSON.parse(readFileSync(join(ACCOUNTS_DIR, 'accounts.json'), 'utf8')) as { defaultNotUsed?: { by: string } };
  assert.equal(registry.defaultNotUsed?.by, 'operator');
  assert.equal((await post(svc, '/api/accounts/default/not-used', { notUsed: false })).status, 200);

  assert.equal((await post(svc, `/api/accounts/${profile.id}/not-used`, { notUsed: 'yes' })).status, 400, 'a body that is not a boolean');
  assert.equal((await post(svc, '/api/accounts/nobody-here/not-used', { notUsed: true })).status, 404);
  assert.equal((await post(service(false), `/api/accounts/${profile.id}/not-used`, { notUsed: true })).status, 403);
});
