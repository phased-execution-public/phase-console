/**
 * Is Claude Code signed in, and how does someone fix it if not?
 *
 * An expired login is the cheapest failure in this whole system to detect and
 * the most expensive to discover the hard way. The hard way looks like this,
 * and it is what a real run did:
 *
 *     phase 14 started on sonnet
 *     claude-sonnet-5 started · 28 tools available
 *     Failed to authenticate: OAuth session expired and could not be refreshed
 *     success · 1 turns · $0.000
 *
 * A session that spends a turn, reports `success`, changes nothing, and costs
 * nothing. Multiply by every phase in a plan and an overnight run burns itself
 * out against a login prompt nobody was there to answer.
 *
 * `claude auth status` answers the question in about a second, as JSON, without
 * spending a token — so the run asks before it starts rather than finding out
 * per phase. And because "go and log in" is a useless instruction to give a
 * browser, this also knows how to put a real terminal in front of the operator
 * with the right command already in it.
 */

import { spawn } from 'node:child_process';

import { log } from '../log.ts';

export type AuthStatus = {
  loggedIn: boolean;
  /** Who the CLI thinks you are — worth showing, since the wrong account looks like the right one. */
  email?: string;
  method?: string;
  organisation?: string;
  /**
   * The organisation's id — the one stable key an entitlement breaker can hang
   * on (zero-touch-console phase 8, ACT-8): an organisation policy that refuses
   * one login refuses every login in the organisation, and this is how the
   * console knows two registrations are the same organisation. Never shown raw.
   */
  orgId?: string;
  subscription?: string;
  /** The config directory the CLI answered FOR — proof the probe ran under the account it was asked about. */
  configDirectory?: string;
  checkedAt: string;
  /** Present when the probe itself could not answer, as opposed to answering "no". */
  detail?: string;
};

/** Long enough for a cold CLI start, short enough that the UI is not left hanging. */
const PROBE_TIMEOUT_MS = 20_000;
/** The answer barely changes; re-probing on every poll would spawn a process per second. */
const CACHE_MS = 10_000;

/**
 * Memo per CACHE KEY, not one global: the probe now runs under an account's
 * own env, and one shared slot let the machine login's "signed in" answer for
 * an expired profile — the exact per-phase burn this file exists to prevent,
 * reached through its own cache.
 */
const memo = new Map<string, { at: number; status: AuthStatus }>();

/** Drop the memo — after a login attempt the previous answer is worse than none. */
export function forgetAuth(): void {
  memo.clear();
}

export async function checkAuth(cwd: string, force = false): Promise<AuthStatus> {
  return checkAuthFor(cwd, null, 'default', force);
}

/**
 * The same probe under a specific account's env (`CLAUDE_CONFIG_DIR` or a
 * token), keyed so answers never cross accounts. `env` is MERGED over the
 * process env — `null` means the machine login, exactly as `envFor` answers.
 */
export async function checkAuthFor(
  cwd: string, env: NodeJS.ProcessEnv | null, cacheKey: string, force = false,
): Promise<AuthStatus> {
  const cached = memo.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached.status;
  const status = await probe(cwd, env);
  memo.set(cacheKey, { at: Date.now(), status });
  return status;
}

async function probe(cwd: string, env: NodeJS.ProcessEnv | null = null): Promise<AuthStatus> {
  const checkedAt = new Date().toISOString();
  const run = await runAuth(['auth', 'status'], cwd, env);
  if (run.failed) return { loggedIn: false, checkedAt, detail: run.failed };
  return parseAuth(run.out, run.err, checkedAt);
}

/** What one `claude auth …` call answered — or why it could not be asked. */
type AuthRun = { code: number | null; out: string; err: string; failed?: string };

/**
 * One `claude auth …` call: spawned with `env` over the console's own, killed at the 20s
 * timeout. The status probe and the sign-out (steady-console phase 27, #548) both go through
 * it, so the CLI's login is only ever asked about — or ended — the one way.
 */
function runAuth(args: string[], cwd: string, env: NodeJS.ProcessEnv | null): Promise<AuthRun> {
  const verb = `claude ${args.join(' ')}`;
  return new Promise<AuthRun>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('claude', args, {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(env ? { env: { ...process.env, ...env } } : {}),
      });
    } catch (error) {
      resolve({ code: null, out: '', err: '', failed: `could not run \`${verb}\`: ${(error as Error).message}` });
      return;
    }

    let out = '';
    let err = '';
    let settled = false;
    const finish = (run: AuthRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(run);
    };

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      finish({ code: null, out, err, failed: `\`${verb}\` did not answer within 20s` });
    }, PROBE_TIMEOUT_MS);
    timer.unref?.();

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => { out += chunk; });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => { err += chunk; });

    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({
        code: null, out, err,
        failed: error.code === 'ENOENT'
          ? 'the `claude` CLI is not on PATH for this process'
          : `could not run \`${verb}\`: ${error.message}`,
      });
    });

    child.on('close', (code) => finish({ code, out, err }));
  });
}

/** What `claude auth logout` did (steady-console phase 27, #548). */
export type SignOutAnswer =
  | { ok: true; detail: string }
  | { ok: false; missingVerb: boolean; detail: string };

/** The CLI's words for a subcommand it does not have. */
const UNKNOWN_VERB = /unknown (sub)?command|not a (known )?command|invalid command|no such command/i;

/**
 * Sign one login out the CLI's own way (#548): `claude auth logout`, with `env` naming the
 * profile's `CLAUDE_CONFIG_DIR` and nothing else. The console never edits the CLI's store — the
 * CLI empties its own. A CLI with no `auth logout` says so (`missingVerb`): the caller answers
 * 501, naming the verb, rather than reaching into the store itself.
 */
export async function signOutFor(env: NodeJS.ProcessEnv, cwd: string): Promise<SignOutAnswer> {
  const run = await runAuth(['auth', 'logout'], cwd, env);
  const said = `${run.out}\n${run.err}`.trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 300);
  if (run.failed) return { ok: false, missingVerb: false, detail: run.failed };
  if (run.code === 0) return { ok: true, detail: said || 'signed out' };
  if (UNKNOWN_VERB.test(said)) {
    return { ok: false, missingVerb: true, detail: `this \`claude\` has no \`auth logout\` (${said})` };
  }
  return { ok: false, missingVerb: false, detail: `\`claude auth logout\` exited ${run.code}${said ? `: ${said}` : ''}` };
}

/**
 * The CLI prints JSON today. Treating an unparseable answer as "signed out"
 * would block every run the moment that output format changes, so an answer we
 * cannot read is reported as unknown-but-usable with the reason attached — the
 * probe is a courtesy, and it must never become a second way to fail.
 */
export function parseAuth(stdout: string, stderr: string, checkedAt: string): AuthStatus {
  const text = stdout.trim();
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed.loggedIn === 'boolean') {
      return {
        loggedIn: parsed.loggedIn,
        email: str(parsed.email),
        method: str(parsed.authMethod),
        organisation: str(parsed.orgName),
        // Kept, not dropped: `orgId` is what the breaker is keyed by and
        // `configDirectory` is which account the answer is ABOUT. Both were
        // read off the wire and thrown away before phase 8 (ACT-8).
        orgId: str(parsed.orgId),
        subscription: str(parsed.subscriptionType),
        configDirectory: str(parsed.configDirectory),
        checkedAt,
      };
    }
  } catch { /* fall through to the text reading below */ }

  // No JSON to read. Only a clear negative counts as signed out.
  const all = `${text}\n${stderr}`.toLowerCase();
  if (/not logged in|logged out|no credentials|please (run )?.*login/.test(all)) {
    return { loggedIn: false, checkedAt, detail: text.slice(0, 200) || stderr.slice(0, 200) };
  }
  return {
    loggedIn: true,
    checkedAt,
    detail: `could not read \`claude auth status\` (${text.slice(0, 120) || 'no output'}) — assuming signed in`,
  };
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/* ------------------------------------------------------------------ *
 * Putting a terminal in front of the operator
 * ------------------------------------------------------------------ */

/**
 * `claude auth login` is an interactive OAuth flow: it needs a terminal, and a
 * web page cannot be one. What the console *can* do is open a real terminal
 * already sitting in the right directory with the right command typed — which
 * is the whole distance between "authentication failed" and being signed in.
 *
 * Nothing is typed on the operator's behalf beyond that command, and the flow
 * itself happens in their terminal and their browser, where it belongs.
 */
export function loginCommand(cwd: string): string {
  return `cd ${shellQuote(cwd)} && claude auth login`;
}

export function openLoginTerminal(cwd: string): { opened: boolean; command: string; detail?: string } {
  return openCommandTerminal(loginCommand(cwd));
}

/**
 * The same Terminal.app trick for any server-composed command — the accounts
 * flow signs a PROFILE in, which is this command with a `CLAUDE_CONFIG_DIR=`
 * assignment in front of it.
 */
export function openCommandTerminal(command: string): { opened: boolean; command: string; detail?: string } {
  if (process.platform !== 'darwin') {
    return {
      opened: false,
      command,
      detail: 'opening a terminal automatically is only wired up for macOS — run the command yourself.',
    };
  }
  try {
    const script = `tell application "Terminal" to do script ${appleScriptString(command)}`;
    const child = spawn('osascript', ['-e', script, '-e', 'tell application "Terminal" to activate'], {
      stdio: 'ignore',
      detached: true,
    });
    child.unref();
    log.info('auth.login-terminal', { command: command.replace(/CLAUDE_CODE_OAUTH_TOKEN=\S+/, 'CLAUDE_CODE_OAUTH_TOKEN=…') });
    return { opened: true, command };
  } catch (error) {
    return { opened: false, command, detail: (error as Error).message };
  }
}

/** Single-quote for POSIX sh: everything is literal except a quote itself. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** AppleScript string literals escape only backslash and double quote. */
export function appleScriptString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}
