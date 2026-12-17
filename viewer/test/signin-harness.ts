/**
 * A real console whose sign-in terminals are fake ptys (#541, #543).
 *
 * The sign-in tests need the whole path — the route's method, the terminal
 * registry's events, the service's hook on them, the accounts facade behind it
 * — and none of them may start a real `claude`. So the registry is rebuilt on a
 * pty that only ends when a test says so, the facade's logins live in the state
 * sandbox, and the one-turn check is handed a `claude` that prints canned lines.
 *
 * Import `./state-sandbox.ts` FIRST in the test file, as every state-touching
 * test does: this module resolves the state directories when it loads.
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { EntitlementProbeOptions, EntitlementProbeResult } from '../server/accounts/index.ts';
import type { Exec } from '../server/accounts/credentials.ts';
import type { SessionEvent } from '../server/terminal.ts';

const { Credentials } = await import('../server/accounts/credentials.ts');
const { ACCOUNTS_DIR, profileConfigDir } = await import('../server/accounts/store.ts');
const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { Terminals } = await import('../server/terminal.ts');

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait for a condition instead of a guessed delay; fails by name when it never comes. */
export async function until(what: string, met: () => boolean | Promise<boolean>, withinMs = 4_000): Promise<void> {
  const deadline = Date.now() + withinMs;
  while (!(await met())) {
    if (Date.now() > deadline) assert.fail(`never happened within ${withinMs} ms: ${what}`);
    await sleep(10);
  }
}

const quietExec: Exec = async () => ({ stdout: '' });

/** A pty that does nothing but end when it is told to. */
function fakePty() {
  const pty = {
    pid: 4242,
    killed: false,
    exit: (_code: number) => {},
    onData(_listener: (data: string) => void) {},
    onExit(listener: (event: { exitCode: number; signal?: number }) => void) {
      pty.exit = (code: number) => listener({ exitCode: code });
    },
    write(_data: string) {},
    resize(_cols: number, _rows: number) {},
    kill() { pty.killed = true; },
  };
  return pty;
}

/** The one-turn check's stream when the API takes the credential's work… */
export const CHECK_ACCEPTED = [
  JSON.stringify({ type: 'system', subtype: 'init', claude_code_version: '2.1.271', model: 'claude-haiku-4-5', session_id: 'check', tools: [] }),
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0.0021 }),
];
/** …and when it refuses it for its organisation. */
export const CHECK_REFUSED = [
  CHECK_ACCEPTED[0]!,
  JSON.stringify({ type: 'system', subtype: 'api_retry', error: 'oauth_org_not_allowed', attempt: 1, max_retries: 1, error_status: 403, message: 'Your organization has disabled Claude subscription access.' }),
];

type Inner = {
  terminals: InstanceType<typeof Terminals>;
  onSessionEvent(event: SessionEvent): void;
  announce(category: string, message: { title: string; body: string }): unknown;
  emit(event: string, data: unknown): void;
};

type Check = (id: string, opts: EntitlementProbeOptions) => Promise<EntitlementProbeResult | undefined>;

/**
 * The console. `said` is every notice it raised (title, then body), `pushed`
 * every event it sent the page, `ptys` every sign-in process it started and
 * `checks` every one-turn check it asked for — which answers `check.lines`.
 */
export function consoleWithFakeTerminals() {
  const root = mkdtempSync(join(tmpdir(), 'pc-signin-terminal-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAccounts: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => {}) as unknown as typeof svc.push.announce;
  const accounts = svc.accounts as unknown as Record<string, unknown>;
  assert.ok(accounts.creds instanceof Credentials, 'Accounts no longer keeps its backend in `creds` — sandbox it where it lives now');
  accounts.creds = new Credentials(quietExec, 'linux', join(root, 'home'), ACCOUNTS_DIR);
  // `completeLogin` asks the CLI who signed in; here it answers nothing, and the files speak.
  accounts.exec = quietExec;

  // The check runs for real — its verdict, the breaker's move, the learned
  // store's record — against a `claude` that prints `check.lines` and closes.
  const check = { lines: CHECK_ACCEPTED };
  const checks: { id: string; actor: Record<string, unknown> }[] = [];
  const realCheck = (accounts.probeEntitlement as Check).bind(svc.accounts);
  accounts.probeEntitlement = ((id, opts) => {
    checks.push({ id, actor: opts.actor });
    const lines = check.lines;
    const spawnFn = (() => {
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill(): void };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => {
        for (const line of lines) child.stdout.emit('data', Buffer.from(`${line}\n`));
        // A refusal ends the session early by itself; the check then kills the child.
        if (lines === CHECK_ACCEPTED) child.emit('close', 0);
      });
      return child;
    }) as unknown as NonNullable<EntitlementProbeOptions['spawnFn']>;
    return realCheck(id, { ...opts, spawnFn, cwd: join(root, 'check') });
  }) satisfies Check;

  const inner = svc as unknown as Inner;
  const ptys: ReturnType<typeof fakePty>[] = [];
  inner.terminals = new Terminals({
    allowed: false,
    loginAllowed: true,
    cwd: () => root,
    spawn: () => { const pty = fakePty(); ptys.push(pty); return pty as never; },
    onSession: (event) => inner.onSessionEvent(event),
  });
  const said: { title: string; body: string }[] = [];
  inner.announce = (_category, message) => { said.push({ title: message.title, body: message.body }); return null; };
  const pushed: string[] = [];
  const emit = inner.emit.bind(svc);
  inner.emit = (event, data) => { pushed.push(event); emit(event, data); };

  assert.equal(svc.open(root).ok, true);
  return {
    svc, inner, ptys, said, pushed, check, checks,
    /** The home the machine login's own files are read from. */
    home: join(root, 'home'),
    cleanup: () => { svc.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

/** What the CLI writes once a sign-in finished in the browser. */
export function signIn(accountId: string, email = 'night@example.com'): void {
  writeFileSync(join(profileConfigDir(accountId), '.credentials.json'), JSON.stringify({
    claudeAiOauth: {
      accessToken: `access-for-${accountId}`, refreshToken: 'renews-it', subscriptionType: 'max',
      expiresAt: Date.now() + 8 * 3_600_000, refreshTokenExpiresAt: Date.now() + 28 * 24 * 3_600_000,
    },
  }));
  writeFileSync(join(profileConfigDir(accountId), '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: email },
  }));
}

/** What the CLI writes for the MACHINE login: its credential under `~/.claude`, its identity beside it. */
export function signInMachine(home: string, email = 'night@example.com'): void {
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify({
    claudeAiOauth: {
      accessToken: 'access-for-the-machine-login', refreshToken: 'renews-it', subscriptionType: 'max',
      expiresAt: Date.now() + 8 * 3_600_000, refreshTokenExpiresAt: Date.now() + 28 * 24 * 3_600_000,
    },
  }));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email } }));
}

export const viewOf = async (svc: InstanceType<typeof Service>, id: string) =>
  (await svc.listAccounts()).find((view) => view.id === id);
