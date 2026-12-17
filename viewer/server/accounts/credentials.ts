/**
 * Secrets and environments for accounts — the one file that touches credentials.
 *
 * Two distinct jobs, kept together because they share the same discipline:
 *
 *  1. Holding the secrets THIS console owns: the pasted `claude setup-token`
 *     values behind `token` accounts. macOS gets the keychain (a service name
 *     of our own, `phase-console-account-<id>`); everywhere else a 0600 file
 *     under the account's directory.
 *
 *  2. READING the credentials the Claude CLI owns, so the usage poller can ask
 *     the same endpoint `/usage` asks. Reading only: the CLI holds locks
 *     around its own credential writes and refreshes tokens on its own
 *     schedule — a second writer is how two processes corrupt one login. The
 *     service names are the CLI's own scheme: `Claude Code-credentials` for
 *     the machine login, `Claude Code-credentials-<first 8 hex of
 *     sha256(CLAUDE_CONFIG_DIR)>` for a redirected profile.
 *
 * Every process this module spawns goes through an injectable `Exec`, because
 * tests must never talk to a real keychain — and neither may CI. A test that
 * forgets to inject one meets the belt in `realExec` instead of the keychain.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, join } from 'node:path';

import { testProcess } from '../../shared/instances.mjs';
import { log } from '../log.ts';
import { ACCOUNTS_DIR, holdsSecret, profileConfigDir, type AccountMeta } from './store.ts';

export type Exec = (
  file: string,
  args: string[],
  opts?: {
    env?: NodeJS.ProcessEnv;
    /**
     * Written to the child's stdin and closed. This is how a secret reaches
     * `security` without ever appearing in argv — see `keychainStore`.
     */
    input?: string;
  },
) => Promise<{ stdout: string }>;

const EXEC_TIMEOUT_MS = 20_000;

/**
 * Whether this process is kept away from the login keychain (control-tower
 * phase 116, #200): a test process, or one whose sandbox says so.
 *
 * A suite run used to write a spare account's token into the operator's real
 * login keychain and delete it again (`auto-recovery.test.ts` RCV-10/ACC-3.2,
 * on a real `Service`). The verdict then hung on whether the keychain was
 * unlocked, and an account the operator had named "Spare" would have had its
 * token overwritten and then deleted by a test. So the markers the state belt
 * reads (`testProcess`) refuse every `security` subcommand here but a lookup
 * (`KEYCHAIN_READS`), and so does `PHASE_CONSOLE_KEYCHAIN=0`, which
 * `test/state-sandbox.ts` sets for a file run with plain `node` and for every
 * console a test spawns. Production carries none of them.
 */
export function keychainRefused(env: NodeJS.ProcessEnv = process.env, argv: string[] = process.argv): boolean {
  return env.PHASE_CONSOLE_KEYCHAIN === '0' || testProcess(env, argv);
}

/**
 * The `security` subcommands a test may still run: the two that only look up
 * an item (the twin of `runner/verify.ts`'s `KEYCHAIN_LOOKUPS`). Every real
 * `Service` reads the machine login's item to judge whether that login is
 * signed in, and the run-start door refuses a run whose every account is signed
 * out — so a refused READ turned real-`Service` tests red whenever the login was
 * judged, which is a timing question under load. What #200 is about is a test
 * that writes, replaces or deletes an item, and every one of those is refused.
 */
export const KEYCHAIN_READS: ReadonlySet<string> = new Set(['find-generic-password', 'find-internet-password']);

/** The belt's refusal: no child was started, and the sentence names the fix. */
export class KeychainRefused extends Error {
  constructor(subcommand: string | undefined) {
    super(
      `a test reached for the macOS login keychain (security ${subcommand ?? ''}) — no test may write, replace or `
      + "delete an item in the operator's keychain: give Accounts, Credentials or McpCredentials a stub exec and "
      + "platform 'linux'",
    );
    this.name = 'KeychainRefused';
  }
}

export const realExec: Exec = (file, args, opts) => {
  if (basename(file) === 'security' && !KEYCHAIN_READS.has(args[0] ?? '') && keychainRefused()) {
    return Promise.reject(new KeychainRefused(args[0]));
  }
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { timeout: EXEC_TIMEOUT_MS, maxBuffer: 1024 * 1024, ...(opts?.env ? { env: opts.env } : {}) },
      (error, stdout) => {
        if (error) reject(error);
        else resolve({ stdout: String(stdout) });
      },
    );
    if (opts?.input !== undefined) {
      // `end()` before the child has drained is fine — the pipe buffers, and a
      // secret is far below the pipe capacity. A child that exits without
      // reading gives us EPIPE, which is the exec failure, not a crash.
      child.stdin?.on('error', () => { /* the exec callback reports it */ });
      child.stdin?.end(opts.input);
    }
  });
};

/**
 * The one sentence a caller may see when the keychain will not take a secret.
 *
 * Fixed on purpose, and deliberately not derived from the underlying error.
 * `execFile` rejects with `Command failed: <the whole argv>` plus the child's
 * stderr, and that message travelled all the way to the browser as an HTTP
 * error body. While the secret rode in argv that error PRINTED THE TOKEN; it
 * does not any more (see `keychainStore`), but a message assembled from a
 * failing process is exactly the wrong thing to promise never carries one.
 * So nothing from the child is forwarded — only this.
 */
export const KEYCHAIN_STORE_FAILED =
  'the macOS keychain refused to store the secret — unlock the login keychain and try again';

/** The one sentence for a secret whose shape the keychain protocol cannot carry. */
export const SECRET_MUST_BE_ONE_LINE =
  'a secret must be a single line — this value contains a line break';

/**
 * Put one secret in the login keychain, without it ever entering argv.
 *
 * `security add-generic-password -w <value>` is the obvious spelling and it is
 * the bug: argv is world-readable to every process of the same user through
 * `ps` / `/proc/<pid>/cmdline`, including — for MCP servers — the
 * `npx -y <third-party>@latest` processes this console itself launches.
 *
 * `-w` with NO value makes `security` prompt for the password instead, and it
 * reads those prompts from stdin. It asks TWICE ("password data for new item",
 * "retype password for new item") and compares, so the value is fed twice; a
 * single copy fails the comparison, and `security` then re-prompts and stores
 * whatever it reads next — which is EOF, i.e. an empty secret, with exit 0.
 * Both lines are therefore required, and both are verified by the tests.
 *
 * A value containing a newline cannot survive a line-oriented prompt, so it is
 * refused up front rather than silently truncated at the break.
 *
 * The one writer for both registries: `accounts/` stores pasted setup-tokens
 * here, `mcp/` stores bearer headers and API keys, and neither should own a
 * second copy of this reasoning.
 */
export async function keychainStore(exec: Exec, service: string, secret: string): Promise<void> {
  if (/[\r\n]/.test(secret)) throw new Error(SECRET_MUST_BE_ONE_LINE);
  try {
    await exec(
      'security',
      [
        // `-U` updates in place, so re-pasting a rotated secret is not an error.
        'add-generic-password', '-U',
        '-s', service,
        '-a', process.env.USER ?? 'phase-console',
        '-w',
      ],
      { input: `${secret}\n${secret}\n` },
    );
  } catch (error) {
    // The belt's refusal started no child and carries no secret, and it is the
    // sentence a test's author needs — "unlock the login keychain" is the one
    // thing they must not do.
    if (error instanceof KeychainRefused) throw error;
    // Nothing from the child crosses this line. See KEYCHAIN_STORE_FAILED.
    throw new Error(KEYCHAIN_STORE_FAILED);
  }
}

/** The CLI's keychain service for a given (possibly redirected) config dir. */
export function claudeKeychainService(configDir: string | null): string {
  if (!configDir) return 'Claude Code-credentials';
  const hash = createHash('sha256').update(configDir).digest('hex').slice(0, 8);
  return `Claude Code-credentials-${hash}`;
}

/** Our own keychain service for a token account's secret — and, in Pro, an API-key account's key. */
export function consoleKeychainService(accountId: string): string {
  return `phase-console-account-${accountId}`;
}

function tokenFile(accountId: string, dir: string = ACCOUNTS_DIR): string {
  return join(dir, accountId, 'token');
}

/**
 * The OS user the CLI files its login under — the keychain ACCOUNT of its
 * items (#462). The passwd entry first, because a daemon's environment may
 * carry no `USER`; the environment's word when there is no entry (a bare uid);
 * empty when neither says, which a caller reads as "ask by service alone".
 */
function osUserName(): string {
  try {
    const name = userInfo().username;
    if (name) return name;
  } catch { /* no passwd entry for this uid — the environment's word, then */ }
  return process.env.USER ?? '';
}

export class Credentials {
  private readonly exec: Exec;
  private readonly platform: NodeJS.Platform;
  private readonly home: string;
  /** Where this instance's token files and profile logins live — another console's, for a process reading its registrations. */
  private readonly accountsDir: string;
  /** The keychain account the CLI files a login under (#462); empty asks by service alone. */
  private readonly user: string;

  constructor(
    exec: Exec = realExec,
    platform: NodeJS.Platform = process.platform,
    home: string = homedir(),
    accountsDir: string = ACCOUNTS_DIR,
    user: string = osUserName(),
  ) {
    this.exec = exec;
    this.platform = platform;
    this.home = home;
    this.accountsDir = accountsDir;
    this.user = user;
  }

  /* ---------------- token accounts: secrets we own ---------------- */

  async storeToken(accountId: string, token: string): Promise<void> {
    if (this.platform === 'darwin') {
      await keychainStore(this.exec, consoleKeychainService(accountId), token);
      return;
    }
    if (/[\r\n]/.test(token)) throw new Error(SECRET_MUST_BE_ONE_LINE);
    mkdirSync(join(this.accountsDir, accountId), { recursive: true, mode: 0o700 });
    writeFileSync(tokenFile(accountId, this.accountsDir), `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  }

  async readToken(accountId: string): Promise<string | null> {
    if (this.platform === 'darwin') {
      try {
        const { stdout } = await this.exec('security', [
          'find-generic-password', '-s', consoleKeychainService(accountId), '-w',
        ]);
        return stdout.trim() || null;
      } catch {
        return null;
      }
    }
    try {
      return readFileSync(tokenFile(accountId, this.accountsDir), 'utf8').trim() || null;
    } catch {
      return null;
    }
  }

  async deleteToken(accountId: string): Promise<void> {
    if (this.platform === 'darwin') {
      try {
        await this.exec('security', ['delete-generic-password', '-s', consoleKeychainService(accountId)]);
      } catch { /* never stored, or already gone — same outcome */ }
      return;
    }
    try { unlinkSync(tokenFile(accountId, this.accountsDir)); } catch { /* same */ }
  }

  /**
   * Drop the CLI's HASHED keychain item for a console-minted profile dir.
   *
   * The "never write the CLI's own store" rule protects shared logins — the
   * plain `Claude Code-credentials` item. The hashed item exists only because
   * this console created the profile directory, and once that directory is
   * gone its hash can never come up again: the item is unreachable dead
   * weight, not a shared credential. Best effort, darwin only.
   */
  async deleteProfileCredential(configDir: string): Promise<void> {
    if (this.platform !== 'darwin') return;
    const service = claudeKeychainService(configDir);
    // Belt and braces: refuse the plain service name however this was called.
    if (service === claudeKeychainService(null)) return;
    try {
      await this.exec('security', ['delete-generic-password', '-s', service]);
    } catch { /* never stored, or already gone — same outcome */ }
  }

  /* ---------------- the environment a child runs under ---------------- */

  /**
   * What to merge into a child's env so it runs AS this account.
   *
   * `null` means "inherit" — the default account is whatever the machine's
   * own `claude` is signed into, and saying nothing is exactly right. A token
   * account must NOT also set `CLAUDE_CONFIG_DIR`: the token outranks the
   * stored login in the CLI's precedence, and the default config dir is what
   * keeps its session transcripts portable to and from the machine login.
   *
   * **A token's reach is the whole child process tree** (ACT-12). The
   * environment is inherited by everything the CLI launches — every stdio MCP
   * server, `npx -y <third-party>@latest` among them — and there is no route to
   * the CLI its grandchildren cannot read. So the runner scopes what a token
   * account's run may attach (`runner-attempt.ts` `tokenScoped`: only the
   * stdio servers the plan declares; remote transports inherit nothing) and
   * journals it as `run.token-scope`.
   */
  async envFor(account: AccountMeta | null): Promise<NodeJS.ProcessEnv | null> {
    if (!account || account.kind === 'default') return null;
    if (account.kind === 'profile') {
      return { CLAUDE_CONFIG_DIR: profileConfigDir(account.id, this.accountsDir) };
    }
    const token = await this.readToken(account.id);
    if (!token) {
      log.warn('accounts.token.missing', { account: account.id });
      return null;
    }
    return { CLAUDE_CODE_OAUTH_TOKEN: token };
  }

  /** The config dir a child under this env would use — for transcript porting. */
  configDirFor(account: AccountMeta | null): string {
    if (account?.kind === 'profile') return profileConfigDir(account.id, this.accountsDir);
    return join(this.home, '.claude');
  }

  /**
   * WHERE this account's credential lives — the keychain item on macOS, the
   * file elsewhere — spelled as a string and never read. It is the input to the
   * machine-wide learned store's fingerprint (`learned.ts`): stable across
   * consoles and restarts, because two instances registering the machine login
   * as `default` name the same item, while two profiles are two directories and
   * therefore two credentials. A token account's locator is OUR keychain
   * service (or its 0600 file), which is what the secret is stored under.
   */
  credentialLocator(account: AccountMeta | null): string {
    // A secret this console holds — a token, and in Pro an API key — is named
    // by our own item. Never the CLI's: two API keys must not fingerprint as
    // the machine login and share its walls.
    if (account && holdsSecret(account.kind)) {
      return this.platform === 'darwin'
        ? `keychain:${consoleKeychainService(account.id)}`
        : `file:${tokenFile(account.id, this.accountsDir)}`;
    }
    const configDir = account?.kind === 'profile' ? profileConfigDir(account.id, this.accountsDir) : null;
    return this.platform === 'darwin'
      ? `keychain:${claudeKeychainService(configDir)}`
      : `file:${join(configDir ?? join(this.home, '.claude'), '.credentials.json')}`;
  }

  /* ---------------- the CLI's credentials: read-only ---------------- */

  /**
   * The OAuth blob the CLI keeps for a login — enough to call the usage
   * endpoint. `configDir === null` reads the machine login.
   *
   * A profile whose hashed keychain item is missing answers `null` rather
   * than falling back to the plain service name: the plain item is a
   * DIFFERENT account's credential, and a wrong answer here would render one
   * account's meters under another's name.
   *
   * The item is asked for by the OS user's name first (#462). macOS keys a
   * generic password by service AND account, and the CLI can file a second
   * item of the same service under another account name — its MCP sign-ins,
   * with no login in it. A lookup by service alone answers whichever the
   * keychain lists first, so a signed-in machine read "signed out". The
   * service-only lookup stays as the second ask, for a login filed under any
   * other name; an item that holds no login is never an answer.
   */
  async readClaudeOauth(configDir: string | null): Promise<ClaudeOauth | null> {
    return (await this.readClaudeLogin(configDir)).oauth;
  }

  /**
   * The same read, and — where there is no login — when the one that was there
   * ENDED. The CLI empties the tokens of a login it can no longer renew and
   * leaves its end stamp behind (measured 2026-12-03: six profiles, each with
   * empty tokens and an end 6 to 36 days past), so a row that reads "signed
   * out" can say since when. A stamp still ahead is no end: that login was
   * signed out by hand.
   */
  async readClaudeLogin(configDir: string | null, now = Date.now()): Promise<LoginRead> {
    let endedAt: number | undefined;
    for await (const raw of this.loginBlobs(configDir)) {
      const oauth = parseOauth(raw);
      if (oauth) return { oauth };
      endedAt ??= endedLogin(raw, now);
    }
    return { oauth: null, ...(endedAt !== undefined ? { endedAt } : {}) };
  }

  /** Each place the CLI may keep this login, in the order asked — lazily, so an answer ends the asking. */
  private async *loginBlobs(configDir: string | null): AsyncGenerator<string> {
    if (this.platform === 'darwin') {
      const service = claudeKeychainService(configDir);
      const asks: string[][] = [...(this.user ? [['-a', this.user]] : []), []];
      for (const by of asks) {
        try {
          const { stdout } = await this.exec('security', ['find-generic-password', '-s', service, ...by, '-w']);
          yield stdout;
        } catch { /* no item under this name — the next ask */ }
      }
      return;
    }
    try {
      yield readFileSync(join(configDir ?? join(this.home, '.claude'), '.credentials.json'), 'utf8');
    } catch { /* no file — nothing is signed in here */ }
  }

  /**
   * Who a config dir is signed in as, from the CLI's own `.claude.json`.
   * The machine login keeps that file at `~/.claude.json`; a redirected
   * profile keeps it inside its config dir.
   */
  readIdentity(configDir: string | null): { email?: string; org?: string; orgId?: string } | null {
    const file = configDir ? join(configDir, '.claude.json') : join(this.home, '.claude.json');
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
        oauthAccount?: { emailAddress?: string; organizationName?: string; organizationUuid?: string };
      };
      const account = parsed?.oauthAccount;
      if (!account) return null;
      return {
        ...(typeof account.emailAddress === 'string' && account.emailAddress ? { email: account.emailAddress } : {}),
        ...(typeof account.organizationName === 'string' && account.organizationName ? { org: account.organizationName } : {}),
        // The same value `claude auth status` reports as `orgId` (verified
        // equal on 2.1.270) — the key the breaker hangs an entitlement on,
        // readable without a probe. It is a machine-wide learned fact, never
        // a view field: the browser sees it hashed.
        ...(typeof account.organizationUuid === 'string' && account.organizationUuid ? { orgId: account.organizationUuid } : {}),
      };
    } catch {
      return null;
    }
  }
}

export type ClaudeOauth = {
  accessToken: string;
  /** Epoch milliseconds, when the CLI recorded one. */
  expiresAt?: number;
  subscriptionType?: string;
  /**
   * The blob holds a refresh token, so the CLI renews the access token at the
   * next session under this login (control-tower phase 76, #111). Whether it
   * does, never the token itself: nothing here refreshes — the CLI owns that write.
   */
  canRefresh?: boolean;
  /**
   * Epoch milliseconds: when the LOGIN ends — the refresh token's own expiry,
   * about a month after the sign-in. Nothing renews past it; a person signs in
   * again. Only on a blob that holds a refresh token: without one the login
   * ends with its access token, and `expiresAt` already says when.
   */
  loginEndsAt?: number;
};

/** What the CLI's store says of a login: the login, or — once it is gone — when it ended. */
export type LoginRead = {
  oauth: ClaudeOauth | null;
  /** Epoch milliseconds: when a login the CLI has since emptied ended. Only beside `oauth: null`, and only once past. */
  endedAt?: number;
};

/** The end stamp of a login whose tokens the CLI emptied, when that end has passed. */
function endedLogin(raw: string, now: number): number | undefined {
  try {
    const oauth = (JSON.parse(raw.trim()) as { claudeAiOauth?: Record<string, unknown> })?.claudeAiOauth;
    if (!oauth || (typeof oauth.accessToken === 'string' && oauth.accessToken)) return undefined;
    const ends = oauth.refreshTokenExpiresAt;
    return typeof ends === 'number' && Number.isFinite(ends) && ends > 0 && ends <= now ? ends : undefined;
  } catch {
    return undefined;
  }
}

function parseOauth(raw: string): ClaudeOauth | null {
  try {
    const parsed = JSON.parse(raw.trim()) as { claudeAiOauth?: Record<string, unknown> };
    const oauth = parsed?.claudeAiOauth;
    if (!oauth || typeof oauth.accessToken !== 'string' || !oauth.accessToken) return null;
    const canRefresh = typeof oauth.refreshToken === 'string' && Boolean(oauth.refreshToken);
    const ends = oauth.refreshTokenExpiresAt;
    return {
      accessToken: oauth.accessToken,
      ...(typeof oauth.expiresAt === 'number' ? { expiresAt: oauth.expiresAt } : {}),
      ...(canRefresh ? { canRefresh: true } : {}),
      ...(canRefresh && typeof ends === 'number' && Number.isFinite(ends) && ends > 0 ? { loginEndsAt: ends } : {}),
      ...(typeof oauth.subscriptionType === 'string' && oauth.subscriptionType
        ? { subscriptionType: oauth.subscriptionType }
        : {}),
    };
  } catch {
    return null;
  }
}
