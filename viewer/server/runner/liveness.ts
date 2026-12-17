/**
 * Lane liveness: is the session that is nominally working actually working?
 *
 * The runner has always known whether a child process EXISTS. It has never
 * known whether that child is doing anything — and the two look identical from
 * every surface the console has: a lane reading `running` at $0.04 a minute
 * with a wedged `Bash` call, a lane reasoning in circles, and a lane about to
 * commit are one word and one spinner. Three real shapes, measured:
 *
 *   - a session whose `Bash` call was waiting on a prompt nobody would ever
 *     type, silent for 51 minutes;
 *   - a session that produced eleven turns of prose in a row because the file
 *     it needed was not there, calling nothing;
 *   - a phase re-attempted three times, each attempt exiting clean, each
 *     leaving the tree exactly as it found it.
 *
 * This file is the part of noticing all three that can be decided from
 * numbers, so it can be tested from numbers. It reads no clock, opens no file
 * and spawns nothing: `applyEvent` folds the stream the runner is already
 * reading into an accumulator, and `evaluateStall` turns an accumulator plus
 * three thresholds into a signal or nothing at all. Everything that needs the
 * world — the 60-second ticker, `git status`, the journal, the announcement —
 * lives in `runner.ts`, which is why that side is fake-clocked in the tests
 * and this side needs no fake at all.
 *
 * The vocabulary (`STALL_SIGNALS`, their labels and the shipped thresholds) is
 * `shared/attention-model.js`, imported rather than restated: the inbox row, the
 * Settings card and this detector must agree about what "ten minutes" is.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';

import {
  LOCAL_JOB_GRACE_MS, STALL_DEFAULTS, STALL_LOCAL_JOB_MS, STALL_SIGNALS, WAIT_CHAIN_GAP_MS, type SilenceKind,
} from '../../shared/attention-model.js';

import { externalWaitHit, externalWaitMatch, foldWhitespace, type VerifyEnv } from './verify-env.ts';

import type { StreamEvent } from './spawn.ts';
import { contextStage, type TokenCounters } from './usage.ts';
import { isStatusCapable, newPollLoop, observeCall, type PollLoopState } from '../../shared/poll-loop.js';
import { cmdRefProblem } from '../watch-refs.ts';
import { pidAlive } from '../pid.ts';
import {
  KIND_META, REDACTED, SUSPECT_OPEN_WORDS, SUSPECT_WAIT_WORDS, isOpenableUrl, redactSecrets,
  type HumanStepKind, type HumanStepWhere,
} from '../../shared/human-step-model.js';

export type StallSignal = (typeof STALL_SIGNALS)[number];

/** The knobs, as `config.ts` spells them — one per `STALL_SIGNAL`, plus the local-job clock. */
export type StallThresholds = {
  /** No PRODUCTIVE output for this long — `silent`. See `lastProductiveAt`. */
  stallSilentMs: number;
  /** This many consecutive turns with no tool call — `spinning`. */
  stallSpinTurns: number;
  /** This many consecutive attempts that changed nothing — `stalemate`. */
  stallStalemateAttempts: number;
  /** This many API retries in a row with nothing productive between — `retrying`. */
  stallRetryBurst: number;
  /** An external-clock Bash call open this long — `external-wait`. */
  stallExternalWaitMs: number;
  /**
   * How long a wait on the session's OWN background job may stay open before
   * the park applies to it too — 45 minutes.
   *
   * Far longer than `stallExternalWaitMs` on purpose, and the whole reason the
   * two scopes are told apart: a session watching `gh run watch` is holding a
   * lock for somebody else's clock and the remedy is to let go of it, while a
   * session watching its own 40-minute suite IS the work. Parking the second
   * one on the first one's clock is what produced 26 checkpoint→park→resume
   * cycles at a median of 70 minutes each (register R26) — the console
   * interrupting a lane that was doing exactly what it was asked to do.
   */
  stallLocalJobMs: number;
  /** This many identical failing tool calls in a row — `looping`. */
  stallLoopRun: number;
};

/**
 * What `evaluateStall` needs from the world that is not a number.
 *
 * Exactly one thing, and it is passed in rather than imported so this file
 * keeps its defining property: it reads no clock, opens no file and spawns
 * nothing. `EXTERNAL_WAIT` lives in `scripts/verify.env` and reaches here
 * through `verify-env.ts`, whose job IS reading that file — doing the read
 * here would give this module a filesystem dependency for one regex and make
 * every test that drives it need a scripts directory on disk.
 */
export type StallContext = {
  /**
   * The shared external-clock vocabulary, loaded. Omitted — by a caller with
   * no scripts directory, or by a test not asking about it — means the
   * `external-wait` signal never fires, which is the right degradation: a
   * missing vocabulary must lose the detector, never invent one.
   *
   * The whole `VerifyEnv` rather than the one `RegExp` it used to be, because
   * matching is no longer a single `exec`: the text is folded first and the
   * carve-out (`EXTERNAL_WAIT_ALLOW`) is removed from it. Handing the regex
   * alone would let a caller match without the fold and get a different answer
   * from the one lint F16 gives about the same command — the exact drift
   * `verify.env` exists to prevent.
   */
  verifyEnv?: VerifyEnv;
};

/**
 * Whose clock a wait is on.
 *
 * `external` — somebody else's: a CI run, a deploy, a rollout. The session
 * cannot make it go faster, and while it watches it holds an exclusive lock.
 * Letting go is strictly better, which is what the park does.
 *
 * `local` — its own: a background suite, a build, a log it started. The session
 * is not idle, it is between two halves of one job, and taking the lane away
 * from it throws that job away. The remedy here is a nudge (do it in the
 * background and carry on), and the park only much later, once even a generous
 * local job has had its time.
 */
export type WaitScope = 'local' | 'external';

/**
 * A loopback host, as the text of a URL spells it, followed by where a host
 * ends. Shared by `LOCAL_JOB` (a probe of one is the session's own clock) and
 * `REMOTE_WAIT` (which must not claim it), so the two cannot disagree.
 */
const LOOPBACK_HOST = '(localhost|127\\.[0-9.]+|\\[::1\\]|0\\.0\\.0\\.0)([:/\\s\'"]|$)';
const LOOPBACK_URL = `https?://${LOOPBACK_HOST}`;
/** A loopback host cut short by the end of the text — `127`, `local`, `[::` — or no host at all. */
const CUT_LOOPBACK = '(?:127[0-9.]*|l(?:o(?:c(?:a(?:l(?:h(?:o(?:s(?:t)?)?)?)?)?)?)?)?|\\[(?::(?::1?)?)?|0(?:\\.[0-9.]*)?)?';

/**
 * Text that names something on THIS machine, produced by THIS session.
 *
 * Text alone, and deliberately no process probe. The plan sketched one — "a
 * child of the lane's pgid" — and it cannot work: while ANY Bash tool call is
 * open there is at least one process in the lane's group running it, so a
 * probe that asks "are there children" answers yes for `gh run watch` too and
 * would classify every wait as local, disabling the external park that
 * `external-wait` exists for. A shape that discriminates has to look at what
 * is being waited ON, and that is in the command.
 */
const LOCAL_JOB = new RegExp(
  '(^|[\\s\'"(&|;])(pgrep|pkill|jobs -p|wait \\$|wait %)'
  + '|/tmp/|/var/folders/|tasks/[^\\s]*\\.output|\\.claude/jobs/|\\$CLAUDE_JOB_DIR'
  + '|\\[ -[a-z] |test -[a-z] '
  + '|\\.log($|[^a-z])|\\.out($|[^a-z])'
  // A `--watch` flag, a `watch -n` loop and a `tail -f` are a session
  // supervising something IT started — a test runner re-running, a build
  // re-building, a log it is reading — and were the commonest refusal in the
  // corpus (`--watch` ×16 of 37). `REMOTE_WAIT` is asked first, so
  // `gh pr checks --watch` and `kubectl … --watch` stay somebody else's clock
  // (zero-touch-console phase 9, RCV-5).
  + '| --watch([^A-Za-z]|$)|(^|[\\s;&|])watch -n|(^|[\\s;&|])tail -[a-zA-Z]*f'
  // A server on THIS machine, and a question to the local repository
  // (control-tower phase 47, AUD-34): 4 of the week's 15 refusals probed a
  // loopback server the session had started, 2 waited on its own commit.
  // Loopback is spelled out, never "a URL without a dot": `localhost.example`
  // is somebody else's host. The git verbs are the ones that never leave the
  // disk; `fetch`, `pull`, `push` and `ls-remote` are not among them.
  + `|${LOOPBACK_URL}`
  + '|(^|[\\s\'"(&|;!])git (diff|log|status|rev-list|rev-parse|show|ls-files|cat-file|merge-base|describe|for-each-ref)(\\s|$)',
);

/**
 * Text that names somebody else's machine, and OUTRANKS `LOCAL_JOB`.
 *
 * Checked first because the two overlap in the shape that matters most:
 * `gh run watch … > /tmp/ci.log` names a local path and is still a wait on
 * GitHub's clock. Whose clock it is, is decided by the thing being waited on,
 * never by where the output happens to land.
 */
const REMOTE_VERB = new RegExp(
  '(^|[\\s\'"(&|;])(gh|aws|kubectl|ssh|scp|rsync|vercel|terraform|flyctl|fly|gcloud|az|doctl|heroku)\\s'
  // The verb set is `MUTATION_DENY`'s, not a shorter guess. `task deploy` alone
  // missed `task hetzner:update` — this fleet's actual production deploy verb —
  // which, piped to a log in /tmp, then read as LOCAL and would have been given
  // 45 minutes of exclusive lock instead of the five-minute park.
  + '|task [a-z:]*(deploy|ship|update|apply|destroy|release)'
  + '|(npm|pnpm|yarn) run [a-z:_-]*(deploy|ship|release|publish|promote)'
  + '|make [a-z:_-]*(deploy|ship|release|publish|promote)',
);

/**
 * The half of `REMOTE_WAIT` that names a THING rather than a command — a
 * script named for a verb of consequence, a URL that is not loopback. Read on
 * the command as written: a path or a URL is commonly quoted, and quoting it
 * does not make it data.
 */
const REMOTE_TARGET = new RegExp(
  // And a script named for a verb of consequence, the same signal
  // `MUTATING_SCRIPT` reads: `bash scripts/ship.sh > /tmp/ship.log` is a deploy
  // however its output is redirected.
  '[a-z0-9_./-]*(deploy|ship|release|provision|rollout)[a-z0-9_.-]*\\.(sh|bash|py)'
  // Any URL but a loopback one: `http://127.0.0.1:8197` is a server the
  // session started, and it used to outrank `LOCAL_JOB` here (AUD-34). Nor one
  // the summary's cap cut before its host was whole — `…=http://127` at the end
  // of the text named no remote host, and read as one (control-tower phase 111,
  // #179).
  + `|https?://(?!${LOOPBACK_HOST})(?!${CUT_LOOPBACK}$)`,
);

/**
 * `REMOTE_WAIT`: text that names somebody else's machine — a remote verb
 * outside quoted DATA, or a remote target anywhere (control-tower phase 89,
 * #121). A quoted string is data to the command that receives it: P27's local
 * chain on its own verify jobs read `external` two calls in because one call
 * quoted a phrase starting `"aws ` — and the checkpoint came 35 minutes before
 * the local budget. A shell's `-c` payload and an `eval`'s are code, and stay.
 */
function remoteWait(folded: string): boolean {
  return REMOTE_TARGET.test(folded) || REMOTE_VERB.test(maskQuotedData(folded));
}

/** Every quoted string emptied, unless it is a `-c` or `eval` payload — see `remoteWait`. */
export function maskQuotedData(text: string): string {
  // A SHELL's `-c` (`bash -c`, `sh -lc`), never any `-c` — `grep -c "…"` counts.
  return text.replace(/((?:^|[\s;&|(])(?:bash|sh|zsh|dash|ksh)(?:\s+-[a-zA-Z]+)*\s+-[a-zA-Z]*c\s+|\beval\s+)?("(?:[^"\\]|\\.)*"|'[^']*')/g,
    (whole: string, runs: string | undefined, quoted: string) => (runs ? whole : `${quoted[0]}${quoted[0]}`));
}

/**
 * A poll loop's own condition, as a `cmd:` watch ref — or null.
 *
 * A park has to say what it is waiting FOR, and for a local job the answer is
 * already written in the command: `until test -f /tmp/suite.done; do sleep 30;
 * done` is a session saying, in shell, "resume me when that file exists". So
 * the park lifts the condition out and hands it to the watch scheduler, which
 * runs it on a timer under the same read-only policy a §Verification command
 * gets — bounded at 60 s, on a cadence that backs off until the phase's wait
 * budget ends (`WATCH_CMD_BACKOFF_MS`). The lane is released
 * and comes back the moment the job it was watching is genuinely done, instead
 * of at the end of a window somebody guessed.
 *
 * Only two shapes produce a ref, and the restraint is the point:
 *
 *   `until <cond>; do …`      → `cmd:"<cond>"`      — landing IS the condition
 *   `while ! <cond>; do …`    → `cmd:"<cond>"`      — same, once the `!` is lifted
 *
 * A bare `while <cond>` lands when the condition goes FALSE, and the only way
 * to say that is a leading `!`, which is not one of the verbs the runner's
 * read-only allowlist will execute. A ref that is certain to be refused is
 * worse than no ref: it spends a journal line and a rotation slot to tell the
 * operator nothing. `[ x ]` is rewritten to `test x` for the same reason —
 * `test` is on the allowlist and `[` is not, and they are the same program.
 *
 * And the condition's LEAD must be a probe (`WATCH_REF_PROBES`). This ref is
 * different in kind from every other one the scheduler runs: those were written
 * by a session declaring its own wait, and this one is MINTED BY THE CONSOLE
 * out of text it found. QA's cases: `until ./scripts/import.sh`,
 * `until python3 seed.py`, `until npm run db:wipe`,
 * `until bash ./drop-and-recreate.sh` — every one of them a command the verify
 * policy will happily run, on a timer, up to twelve times, because nothing in
 * that policy knows the difference between a command a person asked for and one
 * this function invented. The policy stays the second gate; this is the first.
 */
export function localWatchRef(summary: string): string | null {
  const hit = /(^|[\s;&|])(until|while)\s+(.+?)\s*;?\s*\bdo\b/.exec(foldWhitespace(summary));
  if (!hit) return null;
  let cond = hit[3].trim();
  if (hit[2] === 'while') {
    if (!cond.startsWith('!')) return null;
    cond = cond.slice(1).trim();
  }
  // PARSED, never sliced (control-tower phase 88, #121 item 3): P27's
  // `[ -f a.rc ] && [ -f b.rc ]` was read as ONE bracket from the first `[` to
  // the last `]`, and minted `test -f a.rc ] && [ -f b.rc` — unbalanced, never
  // landing. Each `&&`/`||` member is its own expression, and each must be a probe.
  const parts = splitConditions(cond);
  if (!parts) return null;
  const probes: string[] = [];
  for (const part of parts) {
    if (part === '&&' || part === '||') { probes.push(part); continue; }
    const bracket = /^\[\s+(.*)\s+\]$/.exec(part);
    const member = bracket ? `test ${bracket[1]}` : part;
    if (!member || member.startsWith('!') || /(^|\s)[[\]](\s|$)/.test(member)) return null;
    const lead = member.split(/\s+/)[0]?.replace(/^.*\//, '') ?? '';
    if (!WATCH_REF_PROBES.has(lead)) return null;
    probes.push(member);
  }
  return mintedCmd(probes.join(' '));
}

/**
 * A condition split at its top-level `&&`/`||` — quotes respected — into
 * members and operators in order, or null when it is not a clean chain (an
 * operator first or last, two in a row, an unclosed quote).
 */
function splitConditions(cond: string): string[] | null {
  const out: string[] = [];
  let quote = '';
  let start = 0;
  for (let i = 0; i < cond.length; i++) {
    const c = cond[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '\'' || c === '"') { quote = c; continue; }
    const op = cond.slice(i, i + 2);
    if (op === '&&' || op === '||') {
      out.push(cond.slice(start, i).trim(), op);
      start = i + 2;
      i += 1;
    }
  }
  if (quote) return null;
  out.push(cond.slice(start).trim());
  return out.every((part, i) => (i % 2 === 0 ? Boolean(part) && part !== '&&' && part !== '||' : true)) ? out : null;
}

/**
 * The `cmd:` ref the console mints for a probe command — or null when the
 * command is not self-contained (control-tower phase 88, #121, #152): the
 * console runs a ref from its own root in a shell of its own, so a session's
 * `$L` or a path relative to its cwd would never land. Such a wait parks on
 * its window instead, saying so.
 */
function mintedCmd(command: string): string | null {
  const ref = command.replace(/"/g, "'");
  return ref && !cmdRefProblem(ref) ? `cmd:"${ref}"` : null;
}

/**
 * Why a poll loop's own condition could not be minted as a ref — its `$L`,
 * its relative path, its unbalanced quote — or null when it has none, or
 * minted fine (control-tower phase 89, #121's 2026-09-26 comment: vca P10's
 * `until grep -q … "$L"` minted a ref that could never land). What a park
 * with no ref SAYS, rather than "no ref the console can poll".
 */
export function unmintedReason(summary: string): string | null {
  if (localWatchRef(summary)) return null;
  const hit = /(^|[\s;&|])(until|while)\s+(.+?)\s*;?\s*\bdo\b/.exec(foldWhitespace(summary));
  if (!hit) return null;
  let cond = hit[3].trim();
  if (hit[2] === 'while') {
    if (!cond.startsWith('!')) return null;
    cond = cond.slice(1).trim();
  }
  return cmdRefProblem(cond.replace(/"/g, "'"));
}

/**
 * The ref the console mints for a wait it refused or found open — the whole
 * family, where `localWatchRef` is the poll-loop arm (phase 9, RCV-5/TRS-3).
 * Every shape answers with what the session was actually waiting FOR:
 *
 *   `until <c>; do …` / `while ! <c>; do …`   → `cmd:"<c>"`     (`localWatchRef`)
 *   `<cmd> --watch …`                         → `cmd:"<cmd …>"` — the flag and any
 *                                               redirection stripped; the lead must be a
 *                                               probe or a `WATCH_ONESHOT_LEADS` runner
 *   `watch -n N <cmd>`                        → `cmd:"<cmd>"`   (same lead rule)
 *   `sleep N`                                 → `date:<now + N s>` — a clock, not a probe
 *   `gh run watch <id> [-R o/r]`              → `gh:o/r#run/<id>` when the repo is named
 *   `gh pr checks <n> --watch [-R o/r]`       → `gh:o/r#pr/<n>`  — else `cmd:"gh …"` one-shot
 *
 * Null for anything else (`tail -f`, `docker compose logs -f`, a bare `while
 * true`): a ref that cannot be honest is worse than none. `at` is the clock
 * a `sleep` is measured from — the caller's `now`, never `Date.now()`, so a
 * test's fake clock and the park agree.
 */
export function mintWatchRef(command: string, at: number = Date.now()): string | null {
  const loop = localWatchRef(command);
  if (loop) return loop;
  const text = foldWhitespace(command);
  // A `sleep` is the wait's whole duration only when it IS the statement — a
  // `while true; do sleep 30; done` sleeps thirty seconds for ever, and a
  // clock minted from its body would resume the lane into the same loop.
  const sleep = /\b(until|while)\b/.test(text) ? null : /(^|[\s;&|])sleep\s+(\d+)([smh])?(?=$|[\s;&|])/.exec(text);
  if (sleep) {
    const unit = sleep[3] === 'm' ? 60_000 : sleep[3] === 'h' ? 3_600_000 : 1_000;
    return `date:${new Date(at + Number(sleep[2]) * unit).toISOString().replace(/\.\d{3}Z$/, 'Z')}`;
  }
  const repo = /(?:^|\s)(?:-R|--repo)[= ]([\w.-]+\/[\w.-]+)(?=$|\s)/.exec(text)?.[1] ?? null;
  const ghRun = /(^|[\s;&|])gh run watch\s+(\d+)/.exec(text);
  if (ghRun) return repo ? `gh:${repo}#run/${ghRun[2]}` : mintedCmd(`gh run view ${ghRun[2]} --exit-status`);
  const ghPr = /(^|[\s;&|])gh pr checks\s+(\d+)/.exec(text);
  if (ghPr && / --watch(?=$|[^A-Za-z])/.test(text)) {
    return repo ? `gh:${repo}#pr/${ghPr[2]}` : mintedCmd(`gh pr checks ${ghPr[2]}`);
  }
  // `watch -n N <cmd>` — the watched command is the probe.
  const watched = /(^|[\s;&|])watch\s+(?:-n\s*\d+(?:\.\d+)?\s+|--interval[= ]\d+\s+)?(?:-[a-z]+\s+)*(.+)$/.exec(text);
  if (watched && /(^|[\s;&|])watch\s/.test(text) && !/ --watch/.test(text)) {
    return oneShot(watched[2]);
  }
  // `<cmd> --watch` — the one-shot form of the same command.
  if (/ --watch(?=$|[^A-Za-z])/.test(text)) {
    return oneShot(text.replace(/ --watch(?:=[^\s]*)?(?=$|[^A-Za-z])/g, ''));
  }
  return null;
}

/** A command as a `cmd:` ref when its lead is one the console will mint for — redirections dropped. */
function oneShot(command: string): string | null {
  const bare = command
    .replace(/\s*\d*>>?\s*(?:&\d|[^\s;&|]+)/g, '')   // `> /tmp/x.log`, `2>&1`, `2> file`
    .replace(/\s*&\s*$/, '')
    .replace(/\s+--\s*$/, '')                           // `npm test -- --watch` → `npm test`
    .trim();
  if (!bare) return null;
  const lead = bare.split(/\s+/)[0]?.replace(/^.*\//, '') ?? '';
  if (!WATCH_REF_PROBES.has(lead) && !WATCH_ONESHOT_LEADS.has(lead)) return null;
  return mintedCmd(bare);
}

/**
 * The only leads a console-minted `cmd:` ref may carry.
 *
 * Every one of them ASKS something and changes nothing, which is the property
 * that makes minting a ref out of found text defensible at all. Deliberately
 * short: a lead that is not obviously a probe belongs off the list, and the
 * cost of leaving one off is a park with no ref — today's behaviour for every
 * external wait — rather than a command run on a timer with nobody watching.
 */
export const WATCH_REF_PROBES = new Set([
  'test', 'grep', 'rg', 'ls', 'stat', 'cat', 'head', 'tail', 'wc',
  'jq', 'curl', 'docker', 'diff',
]);

/**
 * The leads a `--watch` / `watch -n` command may be minted from, beside the
 * probes above (phase 9, RCV-5): a test runner, a build, a type-checker —
 * commands whose ONE-SHOT form is its own landing probe (`vitest --watch`
 * re-runs the suite on every change; `vitest` runs it once and exits 0 when
 * it is green). The verify policy stays the second gate and
 * `watchMintedCmdRefs` (off by default) the third: a minted ref is held on
 * the record, never run, until an operator says minted refs may run.
 */
export const WATCH_ONESHOT_LEADS = new Set([
  'node', 'npm', 'pnpm', 'yarn', 'npx', 'bun', 'deno',
  'vitest', 'jest', 'mocha', 'tsc', 'cargo', 'go', 'pytest', 'bats', 'swift', 'xcodebuild',
]);

/*
 * Three leads were on this list and are not any more, for two different
 * reasons, and both reasons are the docstring above taken seriously.
 *
 * `find` ASKS and can also DELETE: `until find /tmp -name '*.tmp' -delete`
 * mints a ref the verify policy runs, because ` -delete` is not `delete-` and
 * `MUTATION_DENY` never sees it. A probe that can destroy is not a probe.
 *
 * `pgrep` and `nc`/`wget` are read-only and are not in the runner's `VERBS`,
 * so a ref built from one is REFUSED the first time the scheduler looks at it
 * — journalled, dropped, and worth nothing. That is exactly the "a ref certain
 * to be refused is worse than no ref" case this function already argues, and
 * it applied to two of its own entries.
 */

/**
 * Whose clock this open call is on.
 *
 * Known limit, stated rather than hidden: a wait on a path that LOOKS local but
 * is a shared mount — `until [ -f /mnt/shared/ci-done.flag ]` — reads local, and
 * costs 45 minutes of lock instead of 5. Nothing in the command distinguishes
 * it, and the alternative (dropping the path evidence entirely) would lose the
 * commonest real case this split exists for. `REMOTE_WAIT` is checked first
 * precisely so that a redirect target can never outvote a named remote verb.
 *
 * Defaults to `external`, which is what the detector did before the split
 * existed: an unfamiliar wait keeps today's behaviour, and only a command that
 * positively names something local earns the longer clock. The two errors are
 * not symmetric — calling a local job external parks a lane that was working
 * (the status quo, no regression), while calling an external wait local costs
 * one nudge and a delay before the same park.
 */
export function waitScope(summary: string, opts: { ownPids?: readonly number[] } = {}): WaitScope {
  const folded = foldWhitespace(summary);
  // A loop on nothing but the clock is the session timing ITSELF — its own
  // fixture's window, a pause it chose (control-tower phase 111, #179). What
  // follows its `done` is what it does once the time comes, never what it
  // waits on, so it cannot make the wait somebody else's.
  if (clockLoop(folded)) return 'local';
  if (remoteWait(folded)) return 'external';
  if (LOCAL_JOB.test(folded)) return 'local';
  return ownPidProbe(folded, opts.ownPids ?? []) ? 'local' : 'external';
}

/** A loop condition that reads nothing but the clock: `[ "$(date +%s)" -ge "$t" ]`, `(( SECONDS < 600 ))`. */
const CLOCK_CONDITION = /^(?:\[\[?|test|\(\()\s.*(?:\$\(\s*date\b[^)]*\)|\bSECONDS\b|\bEPOCHSECONDS\b)/;

/** The statements a clock loop's body may hold: it paces, and says so. */
const PACING = /^(?:sleep [0-9.]+[smh]?|true|:|echo\b.*|printf\b.*)$/;

/**
 * Is this command, before anything after its loop, a wait on the clock alone?
 * Its condition reads the time and no other command, and its body only paces.
 * The subject of such a wait is the session's own schedule, whatever the line
 * goes on to run once the time comes (control-tower phase 111, #179).
 */
export function clockLoop(folded: string): boolean {
  const loop = /(?:^|[;&|({] *)(?:until|while) (.+?);? *do (.+?);? *done(?:$|[\s;&|)])/.exec(folded);
  if (!loop) return false;
  const condition = loop[1]!.trim();
  if (!CLOCK_CONDITION.test(condition)) return false;
  // Another substitution in the condition reads something besides the clock.
  if (/\$\(|`/.test(condition.replace(/\$\(\s*date\b[^)]*\)/g, ''))) return false;
  return loop[2]!.split(/\s*;\s*/).every((statement) => PACING.test(statement.trim()));
}

/**
 * A process probe — `kill -0 <pid>`, `ps -p <pid>` — and the pid it names.
 * The pid is a literal or a shell expansion (`$!`, `"$pid"`, `$(cat x.pid)`).
 */
const PID_PROBE = /(?:^|[\s'"(&|;!])(?:kill -0|ps -p) +("?\$[!{(A-Za-z_][^\s;&|)]*"?|[0-9]+)/g;

/**
 * Does every process this command probes belong to the session (AUD-34)?
 *
 * Text cannot tell a pid the session started from one it found: `until ! kill
 * -0 15438` over its own two jobs and `until ! ps -p 56406` over ANOTHER
 * session's verify run read the same. So a pid is the session's own only when
 * the session said so — an expansion (`$!` is how a shell names its own job,
 * and a variable holding it is the same thing), or a literal it announced
 * earlier in its own output (`LaneSignals.ownPids`). Every probed pid must be
 * one; a single found pid makes the whole wait somebody else's.
 */
function ownPidProbe(folded: string, ownPids: readonly number[]): boolean {
  const targets = [...folded.matchAll(PID_PROBE)].map((match) => match[1]!);
  return targets.length > 0 && targets.every((pid) => !/^[0-9]+$/.test(pid) || ownPids.includes(Number(pid)));
}

/** A command that starts a server — what a port beside it is the session's own. */
const SERVES = /(^|[\s;&|/])(next|vite|serve|uvicorn|gunicorn|flask|rails|php|http-server|webpack-dev-server|astro|nuxt|remix|node|bun|deno|python3?|npm|pnpm|yarn|npx)\b.*\b(start|serve|dev|preview|server|runserver|http\.server)\b/;

/**
 * The loopback ports a Bash call starts a server on (control-tower phase 89,
 * `LaneSignals.ownPorts`): `PORT=8151 …`, `… http.server 8000`, and a
 * `--port`/`-p`/`-l` value on a command that serves. A port a call merely
 * PROBES (`curl localhost:8151`) is not one — probing is not serving.
 */
export function servedPorts(summary: string): number[] {
  const text = foldWhitespace(summary);
  const out = new Set<number>();
  for (const match of text.matchAll(/(?:^|[\s;&|(])PORT=(\d{2,5})\b/g)) out.add(Number(match[1]));
  for (const match of text.matchAll(/\bhttp\.server\s+(\d{2,5})\b/g)) out.add(Number(match[1]));
  if (SERVES.test(text)) {
    for (const match of text.matchAll(/(?:--port[= ]|\s-p\s+|\s-l\s+)(\d{2,5})\b/g)) out.add(Number(match[1]));
  }
  return [...out].filter((port) => port > 0 && port < 65536);
}

/** How many announced pids a lane remembers — the newest win. */
const OWN_PIDS_KEPT = 32;

/**
 * The pids a Bash call printed when its command read `$!` — the only way a
 * shell tells anyone the pid of a job it started. Every free-standing number
 * of two to seven digits in the result counts: the result is whitespace-folded
 * by `spawn.ts`, and a call that echoes `$!` is a call about its own jobs.
 */
function announcedPids(detail: string): number[] {
  return [...detail.matchAll(/(?:^|[^0-9.])([0-9]{2,7})(?![0-9.])/g)].map((match) => Number(match[1]));
}

/**
 * The first thing a command names that a wait can be ON: a URL (query and
 * fragment dropped), a probed pid, a GitHub run or PR, or a path — never
 * `/dev/…`. Leftmost wins.
 */
const TARGET = new RegExp(
  '(https?://[^\\s\'"|;&)<>?#]+)'
  + '|(?:kill -0|ps -p) +("?\\$[!{(A-Za-z_][^\\s;&|)"]*|[0-9]+)'
  + '|gh (run|pr) (?:watch|view|checks) +([0-9]+)'
  + '|(?:^|[\\s\'"=<>(])((?:~|\\.{0,2})/[^\\s\'";&|)<>]+|[A-Za-z0-9_.-]+/[^\\s\'";&|)<>]+|[A-Za-z0-9_.-]+\\.(?:log|out|exit|done|pid|flag|status))',
);

function firstTarget(text: string): string | null {
  const hit = TARGET.exec(text);
  if (!hit) return null;
  if (hit[1]) return hit[1];
  if (hit[2]) return `pid ${hit[2].replace(/"/g, '')}`;
  if (hit[4]) return `gh ${hit[3]} ${hit[4]}`;
  const path = hit[5] ?? '';
  return path.startsWith('/dev/') ? firstTarget(text.slice(hit.index + hit[0].length)) : path;
}

/**
 * What a Bash call waits ON — the key its calls are chained by (control-tower
 * phase 47, #67), and what a card about the chain names.
 *
 * The same wait re-issued is rarely the same text: a session re-polls with
 * `end=$((SECONDS+590))` one slice and without it the next, greps for a
 * different marker, tails a few more lines. What it keeps is the THING it
 * watches — the log, the URL, the pid. So the key is the first target the
 * command names, looked for in the loop's condition first, then its body,
 * then the whole command with any leading `cd <dir>` dropped (the directory a
 * command runs in is not what it waits on). A command that names no target
 * keys on its own words — the loop condition, or the command — with digits
 * and quotes flattened, so a counter's bound does not split one wait in two.
 */
export function probeSignature(summary: string): string {
  const folded = foldWhitespace(summary).trim().replace(/(^|[;&|] *)cd [^;&|]+(&&|;) */g, '$1');
  const loop = /(?:^|[;&|({] *)(?:until|while) (.+?);? *do(?: |;|$)(.*)$/.exec(folded);
  for (const place of loop ? [loop[1]!, loop[2]!, folded] : [folded]) {
    const target = firstTarget(place);
    if (target) return target;
  }
  return (loop ? loop[1]! : folded).replace(/["']/g, '').replace(/[0-9]+/g, '#').trim().slice(0, 120);
}

/** How many wait chains a lane keeps — live ones are never the ones dropped. */
const MAX_WAIT_CHAINS = 8;

/**
 * Fold a Bash call into the lane's wait chains; answers the chain key it
 * joined, or undefined when it is not a wait and continues none.
 *
 * A call that matches the vocabulary is a wait: it continues the live chain of
 * its probe signature, or starts one. A call that does not match joins only a
 * chain already live — a single `grep -q DONE /tmp/t.log` between two slices
 * of a poll on that log is the same wait — and starts nothing.
 */
function joinChain(signals: LaneSignals, summary: string, at: number, env: VerifyEnv | undefined): string | undefined {
  const key = probeSignature(summary);
  const chains = (signals.waitChains ??= []);
  const live = chains.find((chain) => chain.key === key && chainLive(signals, chain, at));
  const waits = Boolean(env && externalWaitMatch(env, summary));
  if (!live && !waits) return undefined;
  for (let i = chains.length - 1; i >= 0; i -= 1) {
    if (chains[i] !== live && !chainLive(signals, chains[i]!, at)) chains.splice(i, 1);
  }
  if (live) {
    live.calls += 1;
    live.lastAt = at;
    delete live.movedOnAt;
    if (waits) live.summary = summary;
    return key;
  }
  chains.push({ key, since: at, lastAt: at, calls: 1, summary, scope: waitScope(summary, { ownPids: signals.ownPids }) });
  if (chains.length > MAX_WAIT_CHAINS) chains.shift();
  return key;
}

/**
 * A chain is live while one of its calls is open, or its last one ended inside
 * the gap — unless the session is in ANOTHER wait by then: the gap is for the
 * seconds between two slices of one wait, and a window kept open across a
 * different one fired 2 min 20 s into a sanctioned own-job wait, on a call
 * that had returned (control-tower phase 111, #206).
 */
function chainLive(signals: Pick<LaneSignals, 'openTools'>, chain: WaitChain, at: number, detector = false): boolean {
  if (signals.openTools.some((tool) => tool.chain === chain.key)) return true;
  if (signals.openTools.some((tool) => tool.chain && tool.chain !== chain.key)) return false;
  // The session moved on since the chain's last call (#523) — for the
  // detector only; a later slice of the same wait still continues it.
  if (detector && chain.movedOnAt !== undefined && chain.movedOnAt >= chain.lastAt) return false;
  return at - chain.lastAt <= WAIT_CHAIN_GAP_MS;
}

/**
 * What a wait's command lands on, read from its text and never run
 * (steady-console phase 15, #523): a sentinel FILE — `[ -f <absolute path> ]`,
 * `[ -e … ]`, `test -f|-e …` — which lands when it exists (when it is gone, for
 * a `while` or a negated probe), or a literal PID — `kill -0 <pid>` — which
 * lands when the process is gone. Null for anything else: a variable, a
 * relative path, a URL, a `$!` — the console judges only what it can read.
 */
export type Landing = { kind: 'file'; path: string; present: boolean } | { kind: 'pid'; pid: number };

const LANDING_FILE = /(?:\[\[? +|\btest +)-[fe] +(["']?)(\/[^\s"';&|)\]]+)\1(?: +\]\]?)?/;
const LANDING_PID = /\bkill +-0 +([0-9]{2,7})(?![0-9])(?: +[0-9]?>[^\s;]*)*/;
const LANDING_ANY = /(?:\[\[? +|\btest +)-[a-z] |\bkill +-0\b/g;

export function landingOf(summary: string): Landing | null {
  const folded = foldWhitespace(summary);
  // ONE probe, or nothing: `[ -f a ] && [ -f b ]` lands on both, never on the first.
  if ((folded.match(LANDING_ANY) ?? []).length !== 1) return null;
  // Inside a loop, its condition is the probe alone (a negation and
  // redirections aside): `until [ -f x ] && grep -q y z` waits on more.
  const loop = /\b(until|while) +(.+?) *; *do\b/.exec(folded);
  let negated = false;
  if (loop) {
    const condition = loop[2]!.replace(/^! +/, (bang) => { negated = Boolean(bang); return ''; });
    const only = new RegExp(`^(?:${LANDING_FILE.source}|${LANDING_PID.source})$`);
    if (!only.test(condition.trim())) return null;
  }
  const waitsWhile = loop?.[1] === 'while';
  const file = LANDING_FILE.exec(folded);
  if (file) return { kind: 'file', path: file[2]!, present: waitsWhile === negated };
  const pid = LANDING_PID.exec(folded);
  // `until kill -0 N` waits for a process to APPEAR — nothing a pid can say.
  if (pid && (!loop || waitsWhile !== negated)) return { kind: 'pid', pid: Number(pid[1]) };
  return null;
}

/** Has this wait's landing condition already come true? Read, never run — see `landingOf`. */
export function waitLanded(summary: string, probe: { exists(path: string): boolean; alive(pid: number): boolean } = { exists: existsSync, alive: (pid) => pidAlive(pid) }): boolean {
  const landing = landingOf(summary);
  if (!landing) return false;
  if (landing.kind === 'file') return probe.exists(landing.path) === landing.present;
  return !probe.alive(landing.pid);
}

/**
 * Time a call spent held on a person's approval card is not time it waited on
 * anything (control-tower phase 111, #206): the PreToolUse hook held it before
 * it ran, and no session can avoid the card — one allowed late enough used to
 * convert straight into a checkpoint. Credited by moving the call's clock, and
 * its chain's, forward by the time held. The call is the one the hook named,
 * else the newest open Bash call that went out before the card went up.
 */
export function creditHeldTime(signals: LaneSignals, held: { toolUseId?: string; since: number; until: number }): void {
  const ms = held.until - held.since;
  if (!(ms > 0)) return;
  const bash = signals.openTools.filter((tool) => tool.name === EXTERNAL_WAIT_TOOL);
  const tool = (held.toolUseId ? bash.find((t) => t.id === held.toolUseId) : undefined)
    ?? [...bash].reverse().find((t) => t.since <= held.since);
  if (!tool) return;
  tool.since = Math.min(tool.since + ms, held.until);
  const chain = tool.chain ? signals.waitChains?.find((c) => c.key === tool.chain) : undefined;
  if (chain) chain.since = Math.min(chain.since + ms, held.until);
}

/**
 * Does this event end a refused wait's episode (control-tower phase 47, #52)?
 * The session's next call of its own that is not the refused probe again —
 * it moved on — or anything durable (a commit, a declaration). It used to end
 * ONLY on the second, so a session that took the refusal and simply went on
 * working read as still acting on it 16 minutes later, and was killed for it.
 */
function endsDeniedWait(denied: NonNullable<LaneSignals['waitDenied']>, event: StreamEvent): boolean {
  if (isDurableProgress(event)) return true;
  if (event.kind !== 'tool' || event.parent) return false;
  return event.name !== EXTERNAL_WAIT_TOOL || probeSignature(event.summary ?? '') !== probeSignature(denied.command);
}

/**
 * The fragment of the external-clock vocabulary a command about to RUN
 * matches, or null — the PreToolUse half of the same question
 * `externalWaitTool` asks about a call already open.
 *
 * Judged per STATEMENT, and a statement is a structure, not a spelling.
 * Three QA rounds in a row bypassed this guard, each through the gap between
 * what a scan over characters believed a statement was and what bash makes
 * of the same text; a fourth round found the model's own doors. So the
 * command is SPLIT the way bash splits it — `splitStatements` — and every
 * statement is judged on its own:
 *
 *  - a statement ending in a single `&` is backgrounded and never a wait —
 *    the one before it is in the foreground and still is — unless a later
 *    `wait` re-foregrounds the jobs this command started;
 *  - a compound (`until … done`, `if … fi`, `case … esac`) is one statement
 *    while the command is split, so a loop never becomes three non-waits; a
 *    GROUP (`( … )`, `{ … }`, a function body) is then looked INTO;
 *  - a `$(…)` or backtick substitution is judged on its own, before the
 *    statement holding it: a substitution that waits is a wait, whatever
 *    prints it;
 *  - data that reaches a shell is code. A statement whose lead RUNS what it is
 *    handed — `bash -c`, `eval`, `ssh`, `xargs`, `git submodule foreach`,
 *    `docker exec`, `find -exec` — or one piped into such a lead, is judged
 *    on its whole text with nothing masked and nothing exempt;
 *  - for every other statement, substitutions are masked to `$(…)` and quoted
 *    strings to `""` — a quoted string is data to the command that receives
 *    it, unless that command is one of the vocabulary's own (`sleep "90"`) or
 *    a compound — and the match is EXEMPT only if the statement's own lead
 *    carries the vocabulary as data (`leadIsExempt`) AND the statement is
 *    well-formed. An unterminated quote, substitution, group or compound can
 *    hide a separator, so it fails CLOSED: never exempt;
 *  - a here-doc body is data to the command that reads it and is not scanned
 *    — unless a shell reads it: the owner itself (`bash <<EOF`, `/bin/bash`,
 *    `sudo bash`), a shell started for it (`docker exec … bash <<EOF`,
 *    `kubectl exec … sh <<EOF`, `ssh host <<EOF`) or one it is piped into
 *    (`cat <<EOF | bash`). Decided at the END of the line, once the pipe
 *    target is known. On this repository a session can write a file only
 *    through a here-doc, and a test that MENTIONS a poll loop is not a wait.
 *
 * Bounded and total: nesting stops at `MAX_NESTING` (matched flat, never
 * exempt), and a command the splitter cannot read is DENIED rather than
 * thrown — a throw here reaches the CLI as a failed hook, and a failed hook
 * is fail-open.
 */
/** How many detached-job paths a lane keeps (`LaneSignals.detachedPaths`). */
const DETACHED_PATHS_KEPT = 32;
/** A command that takes its job out of the session's process group. */
const DETACHES = /(?:^|[\s;&|(])(?:setsid|nohup|disown)(?:\s|$)/;

/**
 * The absolute paths a DETACHING command names (#292) — its log, its exit
 * sentinel, its pid file — or none when it detaches nothing.
 */
export function detachedPathsOf(command: string): string[] {
  if (!DETACHES.test(command)) return [];
  return [...new Set([...command.matchAll(/(?:^|[\s'"=>(])(\/[^\s'";&|)<>]+)/g)].map((m) => m[1]!))]
    .filter((path) => !path.startsWith('/dev/'));
}

/**
 * Does a minted `cmd:` ref read a file a detached job of this session names?
 * Then the job outlives a checkpoint, and the ref can land (#292).
 */
export function watchesDetachedJob(ref: string | null | undefined, signals: Pick<LaneSignals, 'detachedPaths'>): string | null {
  if (!ref?.startsWith('cmd:') || !signals.detachedPaths?.length) return null;
  return signals.detachedPaths.find((path) => ref.includes(path)) ?? null;
}

/** `pgrep`/`pkill` flags that take an argument — the pattern is never the word after one. */
const PROC_FLAG_ARGS = new Set(['-u', '-U', '-g', '-G', '-P', '-s', '-t', '-F', '-J', '-M', '-N', '--signal']);

/**
 * A wait loop whose `pgrep -f` / `pkill -f` pattern matches its OWN command line
 * (one-pool phase 24, #260) — the pattern, as `pgrep` reads it, or `null`.
 *
 * `-f` matches against every process's full argument list, and the loop runs
 * inside a shell whose argument list IS this command: `zsh -c 'until ! pgrep -f
 * "validate.sh plan" …'` carries the pattern's own text, so the probe can never
 * see zero matches and the loop never ends (control-tower P131 and P134, both
 * stalled the same night until a steer). Only a LOOP is read — a one-shot
 * `pgrep -f` answers once and moves on — and the pattern is read as literal
 * text, never compiled (see below): `[v]alidate.sh` is the classic spelling
 * that does not match itself, and it passes.
 */
export function selfMatchingProbe(command: string): string | null {
  const folded = foldWhitespace(command);
  if (!/(?:^|[\s;&|({!])(?:until|while)\s/.test(folded)) return null;
  const tokens = [...folded.matchAll(/"([^"]*)"|'([^']*)'|([^\s;&|()]+)|([;&|()]+)/g)]
    .map((m) => ({ text: m[1] ?? m[2] ?? m[3] ?? '', separator: m[4] !== undefined }));
  for (let i = 0; i < tokens.length; i++) {
    const lead = tokens[i]!;
    if (lead.separator || !/^(?:.*\/)?(?:pgrep|pkill)$/.test(lead.text)) continue;
    let full = false;
    let pattern: string | null = null;
    for (let j = i + 1; j < tokens.length && !tokens[j]!.separator; j++) {
      const word = tokens[j]!.text;
      if (/^-[A-Za-z]+$/.test(word)) {
        if (word.includes('f')) full = true;
        if (PROC_FLAG_ARGS.has(word)) j++;
        continue;
      }
      if (word === '--full') { full = true; continue; }
      if (/^(?:>|<|[0-9]>)/.test(word)) continue;
      pattern = word;
      break;
    }
    if (!full || !pattern) continue;
    // Never compiled: the pattern is a session's text, and a regex built from
    // it in the console's own process is a pattern that can stall the hook.
    // Read literally instead — the pattern's own text sits in the command, so
    // it matches itself — except for the two spellings that cannot: a bracket
    // expression (`[v]alidate.sh`, the classic fix) and a `^` anchor, which
    // the loop's shell, `zsh -c …`, never starts with.
    if (/[[\]]/.test(pattern) || pattern.startsWith('^')) continue;
    const literal = pattern.replace(/\\(.)/g, '$1').replace(/\$$/, '');
    if (command.includes(pattern) || (literal && command.includes(literal))) return pattern;
  }
  return null;
}

export function inTurnWait(command: string, env: VerifyEnv | undefined): string | null {
  if (!env || !command.trim()) return null;
  try {
    return waitInStatements(splitStatements(command), env, 0);
  } catch (error) {
    const name = error instanceof Error ? error.name : 'error';
    return `a command the guard could not read (${name})`;
  }
}

/**
 * How many levels of group / substitution / here-doc the guard takes apart
 * before it stops and judges the text as it stands. Deeper than any command a
 * session writes; a bound at all so a pathological input cannot recurse for
 * ever. At the bound the text is matched flat and is never exempt.
 */
const MAX_NESTING = 8;

function waitInStatements(
  statements: Statement[], env: VerifyEnv, depth: number, waitFollows = false,
): string | null {
  // A pipeline backgrounds as ONE: `A | B &` returns at once, whatever A is.
  const backgrounded: boolean[] = statements.map((statement) => statement.backgrounded);
  for (let i = statements.length - 2; i >= 0; i -= 1) {
    if (statements[i]?.pipedInto && backgrounded[i + 1]) backgrounded[i] = true;
  }
  // `wait` re-foregrounds the jobs started BEFORE it — never the ones after.
  const waitAfter: boolean[] = statements.map(() => waitFollows);
  let seenWait = waitFollows;
  for (let i = statements.length - 1; i >= 0; i -= 1) {
    waitAfter[i] = seenWait;
    if (basename(leadWords(statements[i]?.text ?? '')[0] ?? '') === 'wait') seenWait = true;
  }
  // A statement piped into an executor — directly, or through statements that
  // are not one — is code on its way to a shell.
  const feeds: boolean[] = statements.map(() => false);
  for (let i = statements.length - 2; i >= 0; i -= 1) {
    const here = statements[i];
    const next = statements[i + 1];
    if (!here?.pipedInto || !next) continue;
    feeds[i] = executes(next.text) || feeds[i + 1] === true;
  }
  for (let i = 0; i < statements.length; i += 1) {
    const statement = statements[i];
    if (!statement) continue;
    if (backgrounded[i] && !waitAfter[i]) continue;
    const matched = waitInStatement(statement, env, depth, feeds[i] === true, waitAfter[i] === true);
    if (matched) return matched;
  }
  return null;
}

function waitInStatement(
  statement: Statement, env: VerifyEnv, depth: number, fedToExecutor: boolean, waitFollows = false,
): string | null {
  if (depth >= MAX_NESTING) return externalWaitHit(env, statement.text)?.matched ?? null;
  // Code, wherever it comes from: a shell's argument, a shell's stdin, a
  // command that runs what it is handed. The whole text, nothing masked,
  // nothing exempt.
  if (fedToExecutor || executes(statement.text)) {
    return externalWaitHit(env, statement.text)?.matched ?? null;
  }
  if (statement.inner !== undefined) {
    // A brace group's jobs are the shell's own, so an outer `wait` reaches
    // into it; a subshell's — and a function's, run later if at all — are not.
    const follows = statement.innerKind === 'brace' ? waitFollows : false;
    const inside = waitInStatements(splitStatements(statement.inner, depth + 1), env, depth + 1, follows);
    if (inside) return inside;
    return statement.tail ? (externalWaitHit(env, statement.tail)?.matched ?? null) : null;
  }
  for (const substitution of statement.substitutions) {
    const inside = waitInStatements(splitStatements(substitution.body, depth + 1), env, depth + 1);
    if (inside) return inside;
  }
  const masked = maskData(statement);
  const hit = externalWaitHit(env, masked);
  if (!hit) return null;
  if (!statement.malformed && leadIsExempt(masked)) return null;
  return hit.matched;
}

/**
 * Leads whose quoted arguments are NOT data: `sleep "90"` waits exactly as
 * long as `sleep 90`, and `wait` takes job ids. Every other arm of the
 * vocabulary matches on a subcommand or a flag (`gh run watch`, `tail -f`,
 * `watch -n`), never on a quoted value — so `gh pr comment --body "sleep 90"`
 * is prose. The compounds keep their quotes too: a body is code however it
 * is quoted.
 */
const WAIT_LEAD = /^(sleep|wait)$/;
const COMPOUND_LEAD = /^(until|while|for|if|select|case)$/;

/**
 * The statement with every substitution replaced by `$(…)` and every quoted
 * string either UNWRAPPED — for a lead that runs quoted text, so `sleep "90"`
 * reads `sleep 90`, which is what bash hands it — or replaced by its empty
 * self, so the statement's own text is judged alone.
 */
function maskData(statement: Statement): string {
  const lead = basename(leadWords(statement.text)[0] ?? '');
  const unwrap = WAIT_LEAD.test(lead) || COMPOUND_LEAD.test(lead);
  const spans = [
    ...statement.substitutions.map((s) => ({ start: s.start, end: s.end, mask: '$(…)' })),
    ...statement.quotes.map((q) => {
      const open = statement.text[q.start] === '$' ? 2 : 1;
      const close = statement.text[q.end - 1] ?? '"';
      return {
        start: q.start,
        end: q.end,
        mask: unwrap ? statement.text.slice(q.start + open, q.end - 1) : `${close}…${close}`,
      };
    }),
  ].sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    out += statement.text.slice(cursor, span.start) + span.mask;
    cursor = span.end;
  }
  return out + statement.text.slice(cursor);
}

/** The last path segment of a word: `/bin/bash` is `bash`, `.` is `.`. */
export function basename(word: string): string {
  return word.replace(/^.*\//, '');
}

/**
 * A word that names a file or a program rather than a command: nothing in it a
 * shell would re-read. The judge for "is this pager/editor/env value a command
 * the lead will run" — `core.pager=cat` names a program; `core.pager=sleep
 * 600` (ONE word once quotes are resolved) is a command.
 */
const PLAIN_WORD = /^[\w./:@-]*$/;

/**
 * Split a statement into shell WORDS: quotes resolved (content kept, marks
 * dropped — `X='a b'` is ONE word), `$(…)` and backticks carried whole,
 * escapes applied, a line continuation read as whitespace. The splitter the
 * LEAD analysis reads: round 5 proved a raw whitespace split breaks on the
 * first assignment with a quoted space, and every unlisted spelling of a
 * shell then fell to the masked path where its payload is data.
 */
export function shellWords(text: string): string[] {
  const src = text.replace(/\\\r?\n/g, ' ');
  const out: string[] = [];
  let current = '';
  let started = false;
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i] ?? '';
    // `$'…'` is a word with C escapes the shell resolves (control-tower phase
    // 107): `$'git' push` runs `git push`, so the reader must see that.
    if (c === '$' && src[i + 1] === "'") {
      const decoded = ansiC(src, i + 2);
      current += decoded.text;
      started = true;
      i = decoded.end;
      continue;
    }
    // `$"…"` is a double-quoted word (translated by locale, which changes no command).
    if (c === '$' && src[i + 1] === '"') { i += 1; continue; }
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      current += src.slice(i + 1, end < 0 ? n : end);
      started = true;
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (c === '"') {
      i += 1;
      while (i < n && src[i] !== '"') {
        if (src[i] === '\\') { current += src[i + 1] ?? ''; i += 2; continue; }
        current += src[i];
        i += 1;
      }
      i += 1;
      started = true;
      continue;
    }
    if (c === '`') {
      const end = src.indexOf('`', i + 1);
      current += src.slice(i, end < 0 ? n : end + 1);
      started = true;
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === '(') {
      let depth = 0;
      let j = i + 1;
      while (j < n) {
        const d = src[j] ?? '';
        if (d === '(') depth += 1;
        else if (d === ')') { depth -= 1; if (depth === 0) { j += 1; break; } }
        j += 1;
      }
      current += src.slice(i, j);
      started = true;
      i = j;
      continue;
    }
    if (c === '\\') { current += src[i + 1] ?? ''; started = true; i += 2; continue; }
    if (/\s/.test(c)) {
      if (started || current) { out.push(current); current = ''; started = false; }
      i += 1;
      continue;
    }
    current += c;
    started = true;
    i += 1;
  }
  if (started || current) out.push(current);
  return out;
}

/** Escapes an ANSI-C quoted string (`$'…'`) resolves; `\0` NUL is dropped, as the shell ends the string there. */
const ANSI_C_ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?',
};

/** The text of a `$'…'` word whose body starts at `from`, and the index just past its closing quote. */
function ansiC(src: string, from: number): { text: string; end: number } {
  let text = '';
  let i = from;
  while (i < src.length && src[i] !== "'") {
    if (src[i] !== '\\') { text += src[i]; i += 1; continue; }
    const next = src[i + 1] ?? '';
    const hex = /^x([0-9A-Fa-f]{1,2})/.exec(src.slice(i + 1, i + 4));
    const uni = /^(?:u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8}))/.exec(src.slice(i + 1, i + 10));
    const oct = /^[0-7]{1,3}/.exec(src.slice(i + 1, i + 4));
    if (hex) { text += String.fromCharCode(parseInt(hex[1] ?? '0', 16)); i += 1 + hex[0].length; continue; }
    if (uni) {
      const code = parseInt(uni[1] ?? uni[2] ?? '0', 16);
      text += code <= 0x10ffff ? String.fromCodePoint(code) : '';
      i += 1 + uni[0].length;
      continue;
    }
    if (oct) { text += String.fromCharCode(parseInt(oct[0], 8) & 0xff); i += 1 + oct[0].length; continue; }
    if (next === 'c' && src[i + 2] !== undefined) { text += String.fromCharCode((src.charCodeAt(i + 2) & 0x1f)); i += 3; continue; }
    text += ANSI_C_ESCAPES[next] ?? `\\${next}`;
    i += 2;
  }
  return { text: text.replace(/\0[\s\S]*$/, ''), end: Math.min(src.length, i + 1) };
}

/**
 * Leads that RUN what they are handed — as an argument (`bash -c`, `eval`),
 * as their input (`bash` at the end of a pipe), on another machine (`ssh`),
 * per line or per file (`xargs`, `find -exec`), or in a container (`docker
 * exec`). A shell executes its ARGUMENTS only with `-c` (or reading stdin);
 * `bash scripts/x.sh --subject "…"` runs the SCRIPT, and its arguments are
 * the script's business. `git` only for the verbs that execute their argument
 * and for a pager, editor or hook whose value is not a plain program name.
 * A lead the guard cannot resolve — `$SHELL`, `$(which bash)` — fails CLOSED.
 */
const SHELL_LEAD = /^(bash|sh|zsh|dash|ksh|fish|source|\.)$/;
const RUNS_ITS_ARGUMENT = /^(ssh|xargs|parallel|flock|setsid|expect|su|chroot|nsenter|unshare|systemd-run|watch)$/;
const CONTAINER_LEAD = /^(docker|podman|nerdctl|docker-compose|kubectl|oc)$/;
const GIT_EXECUTES = /^(submodule|rebase|bisect|filter-branch|difftool|mergetool)$/;
/** A pager/editor/ssh/hook option — a command when its value is not a plain word. */
const GIT_EXECUTING_OPTION = /^core\.(pager|editor|sshCommand|hooksPath|fsmonitor)=/;
/**
 * Env names whose value the command will RUN. A plain program name or path is
 * fine (`GIT_PAGER=cat`, `GIT_ASKPASS=/usr/bin/askpass`); a value with a
 * space, a quote or a substitution is a command (`PAGER='sleep 600'`).
 */
const COMMAND_VALUED_ENV =
  /^(GIT_PAGER|PAGER|MANPAGER|EDITOR|VISUAL|GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_SSH|GIT_SSH_COMMAND|GIT_EXTERNAL_DIFF|SHELL|BROWSER|SUDO_EDITOR|FCEDIT|LESSOPEN|SYSTEMD_EDITOR|GIT_ASKPASS|SSH_ASKPASS|GIT_PROXY_COMMAND|PROMPT_COMMAND)$/;

/** Only `-c` makes a shell's arguments code; bare (or `-`/stdin) reads its input. */
function shellRunsItsArgument(words: string[]): boolean {
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i] ?? '';
    if (word === '-c') return true;
    if (word === '-' || word === '/dev/stdin' || word === '/dev/fd/0') return true;
    if (word.startsWith('-')) continue;
    return false; // the first operand is a script from disk — its text is not here
  }
  return true; // bare, or flags only: stdin is the program
}

export function executes(text: string): boolean {
  const raw = shellWords(text.trim().replace(/^[({!\s]+/, ''));
  for (const word of raw) {
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(word);
    if (!assign) break;
    if (COMMAND_VALUED_ENV.test(assign[1] ?? '') && !PLAIN_WORD.test(assign[2] ?? '')) return true;
  }
  const words = leadWords(text);
  const first = words[0] ?? '';
  if (!first) return false;
  if (first.startsWith('$') || first.includes('`')) return true;
  const lead = basename(first);
  if (lead === 'eval') return true;
  if (SHELL_LEAD.test(lead)) return shellRunsItsArgument(words);
  if (RUNS_ITS_ARGUMENT.test(lead)) return true;
  if (lead === 'git') {
    const { sub, options } = gitParts(words);
    if (GIT_EXECUTES.test(sub)) return true;
    return options.some((option) =>
      GIT_EXECUTING_OPTION.test(option) && !PLAIN_WORD.test(option.slice(option.indexOf('=') + 1)));
  }
  if (CONTAINER_LEAD.test(lead)) return words.slice(1).some((word) => word === 'exec' || word === 'run');
  if (lead === 'find') return words.some((word) => /^-(exec|execdir|ok|okdir)$/.test(word));
  return false;
}

/** `git [-C dir] [-c k=v] <sub> …`: the subcommand, and the option values before it. */
export function gitParts(words: string[]): { sub: string; options: string[] } {
  const options: string[] = [];
  let i = 1;
  while (i < words.length && (words[i] ?? '').startsWith('-')) {
    const flag = words[i] ?? '';
    if (flag === '-C' || flag === '-c') {
      options.push(words[i + 1] ?? '');
      i += 2;
    } else {
      options.push(flag);
      i += 1;
    }
  }
  return { sub: words[i] ?? '', options };
}

/**
 * Leads that carry the vocabulary as DATA rather than running it.
 *
 * A search matches its own pattern; an `echo` prints it. Neither waits. `git`
 * only for the verbs that search or print — `git submodule foreach` and
 * `git rebase --exec` run whatever they are handed, and were exempt while the
 * lead was the whole word. Patterns, not argument lists: nothing here RUNS
 * `git grep`, and a string array starting with a git verb reads to
 * `never-push.test.ts` as an argv.
 */
const GUARD_EXEMPT_LEADS = /^(grep|rg|ag|ack|echo|printf)$/;
const GUARD_EXEMPT_GIT = /^(grep|log|show|diff|blame|status)$/;

/**
 * Words that stand in front of a lead without being it: `approvals.ts`'s
 * wrapper list, plus the two a rule never sees through and this guard must —
 * `env` and `sudo` — because an exemption read off `env` instead of the
 * `grep` behind it was measured as a false positive. The value lists say
 * which of a wrapper's flags take an argument, so `sudo -u app grep …` is
 * read as `grep` and `time -p grep …` is too.
 */
const LEAD_WRAPPERS: Record<string, Set<string>> = {
  env: new Set(['-u', '-C', '-S']),
  sudo: new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-T', '-U']),
  timeout: new Set(['-s', '-k']),
  time: new Set(),
  nice: new Set(['-n']),
  nohup: new Set(),
  stdbuf: new Set(['-i', '-o', '-e']),
  command: new Set(),
  builtin: new Set(),
  noglob: new Set(),
  xargs: new Set(['-I', '-n', '-P', '-L', '-d', '-a', '-E', '-s']),
  exec: new Set(),
};

/** Leads that run their first operand: step over them to it. */
const RUNNER_LEADS = /^(uv|uvx|npx|bunx|pipx|poetry|pdm|hatch)$/;
const RUNNER_SUBCOMMANDS = new Set(['run', 'exec', 'dlx', 'x', 'tool']);

/**
 * The words of a statement from its real lead on: assignments, wrappers and
 * runners stepped over, quotes resolved, a line continuation read as the
 * whitespace it is.
 */
export function leadWords(text: string): string[] {
  const words = shellWords(text.trim().replace(/^[({!\s]+/, ''));
  let i = 0;
  while (i < words.length) {
    const word = words[i] ?? '';
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) { i += 1; continue; }
    const name = basename(word);
    if (RUNNER_LEADS.test(name)) {
      i += 1;
      if (RUNNER_SUBCOMMANDS.has(words[i] ?? '')) i += 1;
      while (i < words.length && (words[i] ?? '').startsWith('-')) i += 1;
      continue;
    }
    const valued = LEAD_WRAPPERS[name];
    if (!valued) break;
    i += 1;
    // The wrapper's own arguments: flags, a flag's value, `timeout 30s`.
    while (i < words.length) {
      const arg = words[i] ?? '';
      if (/^\d+[smhd]?$/.test(arg)) { i += 1; continue; }
      if (!arg.startsWith('-')) break;
      i += valued.has(arg) ? 2 : 1;
    }
  }
  return words.slice(i);
}

function leadIsExempt(text: string): boolean {
  const words = leadWords(text);
  const lead = basename(words[0] ?? '');
  if (!lead) return false;
  if (lead !== 'git') return GUARD_EXEMPT_LEADS.test(lead);
  return GUARD_EXEMPT_GIT.test(gitParts(words).sub);
}

/** One statement of a shell command, as the guard judges it. */
export type Statement = {
  /** The statement's own text, trimmed. A compound or a group is ONE statement. */
  text: string;
  /** Ended by a single `&` — bash returns at once, so it is never a wait. */
  backgrounded: boolean;
  /** Ended by `|` or `|&`: its output is the next statement's input. */
  pipedInto: boolean;
  /**
   * An unterminated quote, substitution, group or compound reached the end of
   * the command inside this statement. It can be hiding a separator, so it is
   * never exempt: the guard fails closed on it.
   */
  malformed: boolean;
  /** For `( … )`, `{ … }` and a function body: what the brackets hold, to be split again. */
  inner?: string;
  /** Which brackets: a subshell's jobs are its own; a brace group's are the shell's. */
  innerKind?: 'paren' | 'brace' | 'function';
  /** For a group: what follows its closing bracket (redirections), judged as text. */
  tail?: string;
  /** `$(…)` / backtick bodies at this statement's own level, and where they sit in `text`. */
  substitutions: { start: number; end: number; body: string }[];
  /** Quoted strings at this statement's own level — data, to most commands. */
  quotes: { start: number; end: number }[];
  /**
   * Split out of a here-doc body a SHELL reads (`bash <<EOF`, `cat <<EOF | sh`)
   * — code, but code that arrived as a here-doc, which a reader may want to
   * name (control-tower phase 107, #189).
   */
  fromHeredoc?: boolean;
};

/**
 * One here-doc as `splitStatements` met it, for a caller that asks
 * (control-tower phase 107, #189): its body, whether its delimiter was QUOTED
 * (`<<'EOF'`, `<<"EOF"`, `<<\EOF` — the body is then literal), and whether a
 * shell reads it as code. An UNQUOTED body is expanded by the shell before its
 * command reads it, so its `$( … )` and backticks run whatever the command is.
 */
export type HereDoc = { body: string; quoted: boolean; code: boolean };

/**
 * The here-doc operator at `at` (`<<` or `<<-`) and its DELIMITER WORD, read
 * as bash reads it (control-tower phase 107): the word runs to the first
 * unquoted metacharacter, quote removal gives the terminator, and ANY quoting
 * in it — `'EOF'`, `"EOF"`, `\EOF`, `E"OF"` — makes the body literal. A
 * terminator read short (`<<E"OF"` as `E`, `<<END!` as `END`) never meets its
 * line, and a body that runs to the end of the text swallows the commands
 * after it. Null when no word follows (a syntax error the shell refuses).
 */
function heredocWord(text: string, at: number): { terminator: string; quoted: boolean; strip: boolean; end: number } | null {
  let i = at + 2;
  const strip = text[i] === '-';
  if (strip) i += 1;
  while (text[i] === ' ' || text[i] === '\t') i += 1;
  let terminator = '';
  let quoted = false;
  const n = Math.min(text.length, at + 400);
  while (i < n && !/[\s;&|<>()]/.test(text[i] ?? ' ')) {
    const c = text[i] ?? '';
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return null;
      terminator += text.slice(i + 1, end);
      quoted = true;
      i = end + 1;
    } else if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') {
        if (text[j] === '\\' && j + 1 < n) { terminator += text[j + 1]; j += 2; continue; }
        terminator += text[j];
        j += 1;
      }
      if (j >= n) return null;
      quoted = true;
      i = j + 1;
    } else if (c === '\\') {
      terminator += text[i + 1] ?? '';
      quoted = true;
      i += 2;
    } else if (c === '$' && text[i + 1] === "'") {
      const end = text.indexOf("'", i + 2);
      if (end < 0) return null;
      terminator += text.slice(i + 2, end);
      quoted = true;
      i = end + 1;
    } else {
      terminator += c;
      i += 1;
    }
  }
  return terminator || quoted ? { terminator, quoted, strip, end: i } : null;
}

/** What the scanner is inside of. Only the last entry decides what a character means. */
type Context = 'sq' | 'dq' | 'ansi' | 'backtick' | 'subst' | 'param' | 'paren' | 'brace' | 'case' | 'arith' | 'arithb';

/** Words that open a compound at a statement's lead, and the ones that close it. */
const COMPOUND_OPEN = new Set(['until', 'while', 'for', 'select', 'if']);
const COMPOUND_CLOSE = new Set(['done', 'fi']);
/** Words that may stand before a statement's lead without being it. */
const LEAD_PREFIX = new Set(['do', 'then', 'else', '!', 'time', '-p']);
/** `f() {` / `function f {` — the brace that follows is a body, not a word. */
const FUNCTION_HEAD = /^\s*(function\s+)?[\w.:-]+\s*(\(\s*\))?\s*$/;
/** Bash allows several here-docs on one line; more than this is not a command. */
const MAX_HEREDOCS_PER_LINE = 8;
/**
 * A shell on the line that announces a here-doc — the owner (`bash <<EOF`,
 * `/bin/bash`), a shell a wrapper starts (`sudo bash`, `docker exec … sh`),
 * or the far end of a pipe (`cat <<EOF | bash`) — means the body is CODE.
 */
const LINE_SHELL_WORD =
  /(?:^|[\s|;&(])(?:[^\s|;&()]*\/)?(?:bash|sh|zsh|dash|ksh|fish|eval|source|ssh|\.)(?=$|[\s|;&)])/;

/** The shells whose stdin is their program — the same words `LINE_SHELL_WORD` spells, by basename. */
const SHELL_BASENAMES: ReadonlySet<string> = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'eval', 'source', 'ssh', '.']);

/**
 * Does any word of the line name a shell, so a here-doc on it is CODE
 * (control-tower phase 107, #189)? `LINE_SHELL_WORD` reads the raw text, which
 * a quote or a backslash in the shell word defeats — `"sh" <<EOF`, `b\ash
 * <<EOF` and `s""h <<EOF` all run the body as a script, yet the regex, looking
 * for `sh` bounded by separators, saw none and called the body data. So the
 * words are ALSO read quote-removed, which is how bash looks a command up: a
 * union, so this only ever turns MORE bodies into code — the safe direction,
 * never a push called data. Over-reading a data owner (`echo bash <<EOF`) as
 * code only raises a card the regex already raised.
 */
function lineRunsHeredocAsCode(line: string): boolean {
  if (LINE_SHELL_WORD.test(line)) return true;
  try {
    return shellWords(line).some((w) => SHELL_BASENAMES.has(basename(w)));
  } catch {
    return false;
  }
}

/**
 * Split a command into the statements bash would run, in order.
 *
 * Not a shell parser — it builds no AST and evaluates nothing — but it does
 * know every construct that decides where one statement ends and the next
 * begins: single, double and `$'…'` quotes with their escapes; backslash
 * escapes and line continuations; `$(…)`, backtick, `${…}` and `$((…))`
 * bodies; `( … )`, `{ … }` and function-body groups; `until|while|for|if …
 * done|fi` and `case … esac` compounds; comments; and here-docs. Separators
 * are `;`, a newline, `&&`, `||`, `|`, `|&` and a single `&` (never the `&`
 * of `2>&1` or `&>`), and only at the top level: inside a group, a
 * substitution or a compound they start a new statement THERE without ending
 * this one.
 *
 * Bounded and total: every character is visited once, here-doc bodies nest
 * at most `MAX_NESTING` deep, and text that never closes what it opened comes
 * back as one `malformed` statement rather than an exception or a silent
 * exemption.
 */
export function splitStatements(text: string, depth = 0, docs?: HereDoc[]): Statement[] {
  const out: Statement[] = [];
  const stack: Context[] = [];
  const top = (): Context | undefined => stack[stack.length - 1];
  const n = text.length;
  let i = 0;
  /** Where the statement being read began. */
  let start = 0;
  /** True until the statement's first word has been seen. */
  let atStart = true;
  /** Top-level compound depth: while > 0 a separator does not end the statement. */
  let compound = 0;
  /** The bracket a group statement opened with, once it is known to be one. */
  let group: { open: number; close: number } | null = null;
  /** Outermost substitution spans of the statement being read, absolute. */
  const spans: { start: number; end: number }[] = [];
  /** Outermost quoted strings of the statement being read, absolute. */
  const quotes: { start: number; end: number }[] = [];
  /** Comment and here-doc-body spans — blanked out of the statement's text. */
  const blanks: { start: number; end: number }[] = [];
  /** Open substitutions: the start index of an outermost one, -1 for a nested one. */
  const openSubs: number[] = [];
  /** The start of the outermost quote being read, or -1. */
  let openQuote = -1;
  /** Parentheses open inside `$((…))` / `((…))`. */
  let arithDepth = 0;
  /** Here-docs announced on the current line, consumed at its end. */
  let heredocs: { terminator: string; strip: boolean; quoted: boolean }[] = [];
  /** Here-doc bodies a shell will read, split after the command itself. */
  const codeBodies: string[] = [];
  /** Here-doc bodies that never met their delimiter — reported as malformed. */
  const unclosed: string[] = [];

  const isWs = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\r';
  const nested = (): boolean => stack.some((c) => c !== 'dq' && c !== 'param' && c !== 'arith');
  // The first word inside a substitution starts a statement THERE — which is
  // how `$(case y in a) …)` keeps its pattern's `)` from closing the `$(`.
  const openSub = (at: number): void => { openSubs.push(nested() ? -1 : at); atStart = true; };
  const closeSub = (at: number): void => {
    const from = openSubs.pop();
    if (from !== undefined && from >= 0) spans.push({ start: from, end: at + 1 });
  };
  const openQuoted = (at: number): void => { if (openQuote < 0 && !nested()) openQuote = at; };
  const closeQuoted = (at: number): void => {
    if (openQuote >= 0) { quotes.push({ start: openQuote, end: at + 1 }); openQuote = -1; }
  };
  const wordAt = (from: number): string => {
    let j = from;
    while (j < n) {
      const c = text[j] ?? '';
      if (isWs(c) || c === '\n' || ';&|()<>'.includes(c)) break;
      j += 1;
    }
    return text.slice(from, j);
  };

  const emit = (end: number, backgrounded: boolean, piped: boolean, malformed = false): void => {
    let from = start;
    let to = end;
    while (from < to && (isWs(text[from]) || text[from] === '\n')) from += 1;
    while (to > from && (isWs(text[to - 1]) || text[to - 1] === '\n')) to -= 1;
    // A comment or a here-doc body is not part of the statement. Blanked
    // rather than cut, so every offset recorded against the original text
    // still holds.
    let body = text.slice(from, to);
    for (const blank of blanks) {
      if (blank.end <= from || blank.start >= to) continue;
      const a = Math.max(blank.start, from) - from;
      const b = Math.min(blank.end, to) - from;
      body = body.slice(0, a) + ' '.repeat(b - a) + body.slice(b);
    }
    const lead = body.length - body.trimStart().length;
    if (body.trim()) {
      const statement: Statement = {
        text: body.trim(), backgrounded, pipedInto: piped, malformed, substitutions: [], quotes: [],
      };
      if (group && group.close > group.open && group.close < to
        && (group.open === from || FUNCTION_HEAD.test(text.slice(from, group.open)))) {
        statement.inner = text.slice(group.open + 1, group.close);
        statement.innerKind = text[group.open] === '(' ? 'paren'
          : group.open > from ? 'function' : 'brace';
        const tail = text.slice(group.close + 1, to).trim();
        if (tail) statement.tail = tail;
      }
      for (const span of spans) {
        if (span.start < from || span.end > to) continue;
        const bodyFrom = span.start + (text[span.start] === '`' ? 1 : 2);
        statement.substitutions.push({
          start: span.start - from - lead,
          end: span.end - from - lead,
          body: text.slice(bodyFrom, span.end - 1),
        });
      }
      for (const quote of quotes) {
        if (quote.start < from || quote.end > to) continue;
        statement.quotes.push({ start: quote.start - from - lead, end: quote.end - from - lead });
      }
      out.push(statement);
    }
    spans.length = 0;
    quotes.length = 0;
    blanks.length = 0;
    start = end;
    atStart = true;
    group = null;
  };

  /**
   * A separator at `i`, `width` characters wide. At the top level it ends the
   * statement (a single `&` ends it backgrounded, a pipe ends it piped);
   * inside a group, a substitution or a compound it only starts the next
   * statement THERE.
   */
  const separator = (width: number, backgrounded: boolean, piped: boolean): void => {
    if (stack.length === 0 && compound === 0) {
      emit(i, backgrounded, piped);
      i += width;
      start = i;
    } else {
      atStart = true;
      i += width;
    }
  };

  const consumeHeredocs = (newline: number): void => {
    if (!heredocs.length) return;
    const pending = heredocs;
    heredocs = [];
    // Whether a shell reads the body is decided by the whole line, now that
    // the line is known: the owner, a wrapper's shell, or a pipe's far end.
    const line = text.slice(text.lastIndexOf('\n', newline - 1) + 1, newline);
    const code = lineRunsHeredocAsCode(line);
    const nothingYet = text.slice(start, i).trim() === '';
    const bodyStart = i;
    for (const doc of pending) {
      const lines: string[] = [];
      let closed = false;
      while (i < n) {
        let eol = text.indexOf('\n', i);
        if (eol < 0) eol = n;
        const lineText = text.slice(i, eol).replace(/\r$/, '');
        i = Math.min(n, eol + 1);
        if ((doc.strip ? lineText.replace(/^\t+/, '') : lineText) === doc.terminator) { closed = true; break; }
        lines.push(lineText);
      }
      // A body that never meets its delimiter is one this reader may have
      // misjudged (control-tower phase 107): said as MALFORMED, so a caller
      // that must never be weaker than the raw reading reads the raw text too.
      if (!closed && lines.length) unclosed.push(lines.join('\n'));
      if (code && lines.length) codeBodies.push(lines.join('\n'));
      docs?.push({ body: lines.join('\n'), quoted: doc.quoted, code });
    }
    blanks.push({ start: bodyStart, end: i });
    if (nothingYet) start = i;
  };

  while (i < n) {
    const c = text[i] ?? '';
    const t = top();

    if (t === 'sq') {
      if (c === "'") { closeQuoted(i); stack.pop(); }
      i += 1;
      continue;
    }
    if (t === 'ansi') {
      if (c === '\\') { i += 2; continue; }
      if (c === "'") { closeQuoted(i); stack.pop(); }
      i += 1;
      continue;
    }
    if (t === 'dq') {
      if (c === '\\') { i += 2; continue; }
      if (c === '"') { closeQuoted(i); stack.pop(); i += 1; continue; }
      if (c === '$' && text[i + 1] === '(' && text[i + 2] === '(') { stack.push('arith'); arithDepth = 0; i += 3; continue; }
      if (c === '$' && text[i + 1] === '(') { openSub(i); stack.push('subst'); i += 2; continue; }
      if (c === '$' && text[i + 1] === '{') { stack.push('param'); i += 2; continue; }
      if (c === '`') { openSub(i); stack.push('backtick'); i += 1; continue; }
      i += 1;
      continue;
    }
    if (t === 'backtick') {
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { closeSub(i); stack.pop(); i += 1; continue; }
      if (c === "'") { stack.push('sq'); i += 1; continue; }
      if (c === '"') { stack.push('dq'); i += 1; continue; }
      if (c === '$' && text[i + 1] === '(') { openSub(i); stack.push('subst'); i += 2; continue; }
      i += 1;
      continue;
    }
    if (t === 'param') {
      if (c === '\\') { i += 2; continue; }
      if (c === '}') { stack.pop(); i += 1; continue; }
      if (c === "'") { stack.push('sq'); i += 1; continue; }
      if (c === '"') { stack.push('dq'); i += 1; continue; }
      if (c === '$' && text[i + 1] === '(' && text[i + 2] === '(') { stack.push('arith'); arithDepth = 0; i += 3; continue; }
      if (c === '$' && text[i + 1] === '(') { openSub(i); stack.push('subst'); i += 2; continue; }
      if (c === '$' && text[i + 1] === '{') { stack.push('param'); i += 2; continue; }
      if (c === '`') { openSub(i); stack.push('backtick'); i += 1; continue; }
      i += 1;
      continue;
    }
    if (t === 'arithb') {
      // `$[ … ]`, the older arithmetic: `<<` is a shift here too, never a
      // here-doc (control-tower phase 107 — read as one, a line `2` after
      // `echo $[ 1 << 2 ]` closed a "body" that hid the commands bash runs).
      if (c === '\\') { i += 2; continue; }
      if (c === '[') { arithDepth += 1; i += 1; continue; }
      if (c === ']') {
        if (arithDepth > 0) { arithDepth -= 1; i += 1; continue; }
        stack.pop();
        i += 1;
        continue;
      }
      if (c === '$' && text[i + 1] === '(') { openSub(i); stack.push('subst'); i += 2; continue; }
      if (c === "'") { stack.push('sq'); i += 1; continue; }
      if (c === '"') { stack.push('dq'); i += 1; continue; }
      i += 1;
      continue;
    }
    if (t === 'arith') {
      // Arithmetic: `<<` is a shift, `)` closes only in pairs.
      if (c === '\\') { i += 2; continue; }
      if (c === '(') { arithDepth += 1; i += 1; continue; }
      if (c === ')') {
        if (arithDepth > 0) { arithDepth -= 1; i += 1; continue; }
        stack.pop();
        i += text[i + 1] === ')' ? 2 : 1;
        continue;
      }
      if (c === '$' && text[i + 1] === '(') { openSub(i); stack.push('subst'); i += 2; continue; }
      if (c === "'") { stack.push('sq'); i += 1; continue; }
      if (c === '"') { stack.push('dq'); i += 1; continue; }
      i += 1;
      continue;
    }

    // Code: the top level, a `$(…)`, a `( … )`, a `{ … }` or a `case … esac`.
    // A line continuation is the whitespace it stands for — never a word.
    if (c === '\\' && (text[i + 1] === '\n' || (text[i + 1] === '\r' && text[i + 2] === '\n'))) {
      i += text[i + 1] === '\r' ? 3 : 2;
      continue;
    }
    const wasStart = atStart && !isWs(c) && c !== '\n';
    if (wasStart) {
      atStart = false;
      // The statement's lead decides whether a compound opens or closes here.
      let j = i;
      let word = wordAt(j);
      while (word && LEAD_PREFIX.has(word)) {
        j += word.length;
        while (j < n && isWs(text[j])) j += 1;
        word = wordAt(j);
      }
      if (t === 'case' && word === 'esac') stack.pop();
      else if (word === 'case') stack.push('case');
      else if (stack.length === 0) {
        if (COMPOUND_OPEN.has(word)) compound += 1;
        else if (COMPOUND_CLOSE.has(word)) compound = Math.max(0, compound - 1);
      }
    }

    if (c === '\\') { i += 2; continue; }
    if (c === "'") { openQuoted(i); stack.push('sq'); i += 1; continue; }
    if (c === '"') { openQuoted(i); stack.push('dq'); i += 1; continue; }
    if (c === '$' && text[i + 1] === "'") { openQuoted(i); stack.push('ansi'); i += 2; continue; }
    if (c === '$' && text[i + 1] === '"') { openQuoted(i); stack.push('dq'); i += 2; continue; }
    if (c === '$' && text[i + 1] === '(' && text[i + 2] === '(') { stack.push('arith'); arithDepth = 0; i += 3; continue; }
    if (c === '$' && text[i + 1] === '[') { stack.push('arithb'); arithDepth = 0; i += 2; continue; }
    if (c === '$' && text[i + 1] === '(') { openSub(i); stack.push('subst'); i += 2; continue; }
    if (c === '$' && text[i + 1] === '{') { stack.push('param'); i += 2; continue; }
    if (c === '`') { openSub(i); stack.push('backtick'); i += 1; continue; }
    if (c === '#' && (i === 0 || isWs(text[i - 1]) || text[i - 1] === '\n' || ';&|('.includes(text[i - 1] ?? 'x'))) {
      // A comment runs to the end of its line; the newline itself is a separator.
      const from = i;
      while (i < n && text[i] !== '\n') i += 1;
      blanks.push({ start: from, end: i });
      continue;
    }
    if (c === '<' && text[i + 1] === '<' && text[i + 2] !== '<'
      && (i === 0 || isWs(text[i - 1]) || text[i - 1] === '\n' || ';&|('.includes(text[i - 1] ?? 'x'))) {
      const doc = heredocWord(text, i);
      if (doc) {
        if (heredocs.length < MAX_HEREDOCS_PER_LINE) {
          heredocs.push({ terminator: doc.terminator, strip: doc.strip, quoted: doc.quoted });
        }
        i = doc.end;
        continue;
      }
    }
    // A process substitution runs its body, like `$( … )` (control-tower phase
    // 107): recorded as a substitution, so a reader sees the command inside.
    if ((c === '<' || c === '>') && text[i + 1] === '(') { openSub(i); stack.push('subst'); i += 2; continue; }
    if (c === '(' && text[i + 1] === '(') {
      stack.push('arith');
      arithDepth = 0;
      i += 2;
      continue;
    }
    if (c === '(') {
      if (wasStart && stack.length === 0 && compound === 0) group = { open: i, close: -1 };
      stack.push('paren');
      atStart = true;
      i += 1;
      continue;
    }
    if (c === ')') {
      if (t === 'paren') {
        stack.pop();
        if (group && group.close < 0 && stack.length === 0) group.close = i;
      } else if (t === 'subst') {
        closeSub(i);
        stack.pop();
      }
      // A `)` that closes nothing — a `case` pattern's — is nothing.
      i += 1;
      continue;
    }
    if (c === '{' && (i + 1 >= n || isWs(text[i + 1]) || text[i + 1] === '\n')) {
      if (stack.length === 0 && compound === 0
        && (wasStart || FUNCTION_HEAD.test(text.slice(start, i)))) {
        group = { open: i, close: -1 };
      }
      stack.push('brace');
      atStart = true;
      i += 1;
      continue;
    }
    if (c === '}' && t === 'brace'
      && (i === 0 || isWs(text[i - 1]) || text[i - 1] === '\n' || text[i - 1] === ';')
      && (i + 1 >= n || isWs(text[i + 1]) || text[i + 1] === '\n' || ';&|)'.includes(text[i + 1] ?? 'x'))) {
      stack.pop();
      if (group && group.close < 0 && stack.length === 0) group.close = i;
      i += 1;
      continue;
    }

    // Separators — see `separator` for what one does at each level.
    if (c === '\n') {
      const newline = i;
      separator(1, false, false);
      consumeHeredocs(newline);
      continue;
    }
    if (c === ';') { separator(1, false, false); continue; }
    if (c === '&' && text[i + 1] === '&') { separator(2, false, false); continue; }
    if (c === '|') { separator(text[i + 1] === '|' ? 2 : text[i + 1] === '&' ? 2 : 1, false, text[i + 1] !== '|'); continue; }
    if (c === '&' && text[i + 1] !== '>' && text[i - 1] !== '>' && text[i - 1] !== '<') {
      separator(1, true, false);
      continue;
    }

    i += 1;
  }
  emit(n, false, false, stack.length > 0 || compound > 0);
  for (const body of unclosed) {
    out.push({ text: body, backgrounded: false, pipedInto: false, malformed: true, substitutions: [], quotes: [] });
  }
  for (const body of codeBodies) {
    if (depth < MAX_NESTING) {
      for (const statement of splitStatements(body, depth + 1, docs)) out.push({ ...statement, fromHeredoc: true });
    } else {
      out.push({ text: body, backgrounded: false, pipedInto: false, malformed: true, substitutions: [], quotes: [], fromHeredoc: true });
    }
  }
  return out;
}

/** One stall episode: what it is, when it started, and the sentence a person reads. */
export type StallState = {
  signal: StallSignal;
  /** ISO — when the condition BECAME true, not when it was noticed. */
  since: string;
  /** One line of evidence: the clock that ran out and, for `silent`, the open call. */
  detail: string;
  /**
   * `external-wait` only: whose clock. Absent on every other signal, and absent
   * on an `external-wait` written by a build before the split — which reads as
   * `external`, the behaviour those checkpoints were written under.
   */
  scope?: WaitScope;
  /**
   * `external-wait` only: what the evidence is. `open` — a Bash call matching
   * the vocabulary is still out. `denied` — the console's own in-turn-wait
   * guard refused one, so no call ever opened, and the lane is reached through
   * `LaneSignals.waitDenied` instead (RCV-5). Absent reads as `open`.
   */
  source?: 'open' | 'denied';
  /**
   * `external-wait` only: the wait chain the episode is about — its probe key
   * and how many calls it has held (control-tower phase 47, #67). `since` is
   * the chain's first call, so the episode outlives each 10-minute slice.
   */
  chain?: { key: string; calls: number };
  /**
   * `external-wait` on the session's OWN job only: the chain has outlived the
   * local-job budget (`stallLocalJobMs`). Until then a local wait is silent —
   * no card, no push — because it is the wait procedure being followed; this
   * is the one moment it is announced.
   */
  overBudget?: true;
  /**
   * `silent` only: WHAT the quiet lane is inside (control-tower phase 95,
   * #138) — its oldest open call (`open: true`), else the last call it made
   * and how that came back. `gh run watch`, `npm test` and a hung `ssh` were
   * the same "the oldest open tool call is Bash"; the command is the evidence.
   * Absent when the lane has made no call at all.
   */
  waitingOn?: CallRef;
  /**
   * `silent` only: the lane's last output read as a PERSON'S TURN (control-tower
   * phase 44, §Architecture 12's third birth channel) — a link and waiting words
   * (`suspectedStepOf`), with when it was said. Raised for a person to convert
   * into a human step (the inbox's silent row offers it); never converted or
   * opened by the console itself.
   */
  suspectedStep?: SuspectedStep & { at: string };
};

/**
 * What the stall reading saw in a lane's last output: the kind of person's turn
 * it reads as, the link (redacted — a URL query secret keeps its name and loses
 * its value), the waiting words that matched, where the act can be done (`host`
 * when the link is the machine's own `localhost` callback). Never a code: a
 * device code the words carry stays in the transcript it came from, because
 * this reading rides a journal line (`phase.stall`), and no code enters one.
 */
export type SuspectedStep = { kind: HumanStepKind; url: string; words: string; where: HumanStepWhere };

/** How much of one output the reading looks at — its END, where a waiting CLI's last words are. */
const SUSPECT_READ = 4000;
const SUSPECT_WORD_RES = SUSPECT_WAIT_WORDS.map((source) => new RegExp(source, 'i'));
const SUSPECT_OPEN_RES = SUSPECT_OPEN_WORDS.map((source) => new RegExp(source, 'i'));
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`)\]]+/gi;
const SUSPECT_LOOPBACK = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/?#]|$)/i;
/** A device flow's code (`ABCD-1234`), wherever it sits — a link's `?user_code=` included. */
const SUSPECT_CODE = /\b[A-Z0-9]{4,9}-[A-Z0-9]{4,9}\b/g;
/** The floor's redaction, and a device code on top of it: the reading rides journal lines, and no code enters one. */
const scrubReading = (text: string): string => redactSecrets(text).replace(SUSPECT_CODE, REDACTED);

/**
 * Read one output — what the session said, or what one of its own calls
 * answered — as a person's turn: an openable http(s) link AND one of
 * `SUSPECT_WAIT_WORDS`, or null. A link alone is every test log and "waiting
 * for" alone is every server start, so it takes both. `SUSPECT_OPEN_WORDS`
 * ("open this URL in your browser") count as well, but only for a link that is
 * not the machine's own loopback, which is how a dev server talks. The link
 * nearest the words is the one kept.
 */
export function suspectedStepOf(text: unknown): SuspectedStep | null {
  const tail = String(text ?? '').slice(-SUSPECT_READ);
  if (!tail) return null;
  const firstHit = (res: readonly RegExp[]): RegExpExecArray | null => {
    for (const re of res) {
      const found = re.exec(tail);
      if (found) return found;
    }
    return null;
  };
  const waiting = firstHit(SUSPECT_WORD_RES);
  const hit = waiting ?? firstHit(SUSPECT_OPEN_RES);
  if (!hit) return null;
  const at = hit.index;
  let url: string | null = null;
  let best = Infinity;
  for (const match of tail.matchAll(URL_IN_TEXT)) {
    const candidate = match[0].replace(/[.,;:!?]+$/, '');
    if (!isOpenableUrl(candidate)) continue;
    const distance = Math.abs((match.index ?? 0) - at);
    if (distance < best) { best = distance; url = candidate; }
  }
  if (!url) return null;
  if (!waiting && SUSPECT_LOOPBACK.test(url)) return null;
  const kind = suspectKindOf(tail);
  return {
    kind,
    url: scrubReading(url).slice(0, 500),
    words: scrubReading(hit[0].replace(/\s+/g, ' ').trim()).slice(0, 160),
    where: SUSPECT_LOOPBACK.test(url) ? 'host' : KIND_META[kind].where,
  };
}

/** Which kind of turn the words read as — a device flow, a mailbox, a bot wall, somebody else's approval, else a sign-in. */
function suspectKindOf(text: string): HumanStepKind {
  if (/captcha/i.test(text)) return 'captcha';
  if (/check your (?:e-?mail|inbox)|magic link|verification (?:e-?mail|link)/i.test(text)) return 'email-link';
  // A code in a device flow's own shape (`ABCD-1234`) beside the word "code".
  if (/\bcode\b/i.test(text) && /\b[A-Z0-9]{4,9}-[A-Z0-9]{4,9}\b/.test(text)) return 'device-code';
  if (/\b(?:approv(?:e|al)|review)\b/i.test(text) && !/\b(?:log ?in|sign ?in|authenti)/i.test(text)) return 'third-party-approval';
  return 'browser-login';
}

/** A call as a surface names it: the tool, its own one-line summary, when it went out. */
export type CallRef = { tool: string; summary?: string; open: boolean; since: string; ok?: boolean };

/** One wait: calls of one probe signature, each starting inside the gap of the last one's end. */
export type WaitChain = {
  /** `probeSignature` — what the calls wait on. */
  key: string;
  /** When the chain's first call went out (ms) — the age every rung reads. */
  since: number;
  /** The chain's newest activity, a call going out or coming back (ms). */
  lastAt: number;
  /** How many calls the chain has held. */
  calls: number;
  /** The newest WAIT call's summary — what the park mints a ref from. */
  summary: string;
  /**
   * Whose clock, decided by the chain's FIRST wait and kept (control-tower
   * phase 89, #121): a later slice of the same wait — the same file, the same
   * pid — is the same job, whatever else its text happens to mention. Absent
   * on a chain from before; read as `waitScope` of its summary then.
   */
  scope?: WaitScope;
  /**
   * When the session MOVED ON from the chain (steady-console phase 15, #523): a
   * top-level call after the chain's last one ended that neither continues it
   * nor waits — a Read, an edit, an unrelated Bash. Read by the detector alone
   * (`chainLive`'s `detector`): the wait is over for the watchdog. A later
   * slice of the same wait inside `WAIT_CHAIN_GAP_MS` still continues the chain
   * with its `since` and `calls` (`joinChain` ignores this), so a `date`
   * between two polls cannot dodge the 45-minute rung.
   */
  movedOnAt?: number;
};

/**
 * What a `loop` suspicion is evidence OF — which call, how many, what came back.
 *
 * The three suspicion shapes live here rather than in `runner/suspect.ts`,
 * which is where the detectors live, for the rule this tree already follows
 * with `RunnerDeps`: the TYPE is free and only the implementation is Pro. A
 * `PhaseRecord` carries one of these and `state.ts` is free, so a shape the
 * free tree could not name would take the whole record type with it.
 */
export type LoopEvidence = {
  tool: string;
  /** The call's own one-line summary — for a `Bash` call, the command. */
  summary: string;
  /** `callHash` of the words that came back. */
  hash: string;
  count: number;
  /** The calls' own ids, oldest first. */
  ids: string[];
};

/** A phase the console suspects of going round in circles. Never acted on. */
export type PhaseSuspect = {
  kind: 'loop';
  /** ISO — when the first call of the run went out. */
  since: string;
  detail: string;
  evidence: LoopEvidence;
};

/** A session the console suspects has stopped, without being able to prove it. */
export type SessionSuspect = {
  kind: 'stuck';
  sessionId: string;
  /** ISO — the last thing it wrote. */
  since: string;
  detail: string;
};

/**
 * A tool call that went out and has not come back.
 *
 * `summary` is the call's own one-line summary as `spawn.ts` built it — for a
 * `Bash` call, the command itself, whitespace-collapsed and capped at 240
 * characters. It is here because the strongest available evidence about a lane
 * that has gone quiet is WHAT it is quiet inside: `gh run watch` and a 2000-line
 * `Read` are the same silence and completely different problems.
 */
export type OpenTool = { id: string; name: string; since: string; summary?: string };

/**
 * What a lane looks like from outside, on the run payload.
 *
 * `commitsSinceStart` and `treeDirty` are the only two fields that cost a
 * subprocess, so they are refreshed on a slower cadence than the rest and are
 * allowed to be a few minutes stale — they answer "has THIS ATTEMPT produced
 * anything at all", which does not change per turn.
 *
 * The attempt, not the phase, and the name is the older of the two: the window
 * is `record.attemptStartedAt`, because the silent watchdog reads this to
 * decide whether a session has anything to lose, and a phase-wide count is
 * permanently non-zero for every attempt after the one that committed.
 */
/** See `LaneLiveness.silence` and `SILENCE_KINDS` (`shared/attention-model.js`). */
export type LaneSilence = {
  kind: SilenceKind;
  sinceMs: number;
  thresholdMs: number;
  graceMs?: number;
};

export type LaneLiveness = {
  phase: number;
  /**
   * The live session's input, once it has CLOSED (control-tower phase 109,
   * #170): a lane that is running and cannot be steered, asked or told
   * anything says so here, with when and why. Absent while the input is open.
   */
  input?: { open: boolean; closedAt?: string; cause?: string };
  /**
   * Which attempt of the phase these clocks belong to, and when its process
   * started (ISO, the child record's own `procStartedAt`) — control-tower
   * phase 80, #99. A lane's liveness is its LIVE process's: an attempt the loop
   * starts in place begins with fresh clocks, so a reader can tell "this
   * session has been quiet for 100 minutes" from "a session 100 minutes gone
   * was". Absent on a snapshot written before the stamp existed.
   */
  attempt?: number;
  procStartedAt?: string;
  /**
   * ISO — the last stream event of any kind, retries included. "When did we
   * last hear from it", which is NOT the clock `silent` runs on: see
   * `LaneSignals.lastProductiveAt`. A stall episode carries its own `since`,
   * so nothing on the wire has to re-derive the productive clock from this.
   */
  lastOutputAt: string;
  /** ISO — the last tool call that went out. Absent until one has. */
  lastToolUseAt?: string;
  turnsSinceLastTool: number;
  commitsSinceStart: number;
  treeDirty: boolean;
  /** The call that has been open longest, when one is. */
  openTool?: OpenTool;
  /**
   * The last call this attempt's conversation finished — tool, summary, when
   * it went out, how it came back (control-tower phase 95, #138): what a card
   * names when nothing is open. Absent until one has come back.
   */
  lastCall?: Omit<CallRef, 'open'>;
  /** The episode in progress, when the lane is in one. */
  stall?: StallState;
  /**
   * API retries since the last productive event, and when the burst started.
   *
   * On the wire because 450 `phase.api-retry` events were journalled and
   * NOTHING read them: a lane retrying every ~16 minutes looks, on every
   * surface an operator has, exactly like a lane that is quietly thinking.
   * One run died to a quota climb without a single stall ever being raised.
   * Absent while the count is zero — the overwhelmingly common case, and a
   * `retries: 0` on every lane row is noise.
   *
   * The same counter `retrying` is judged on (`stallRetryBurst`), so the chip
   * and the stall agree by construction rather than by two derivations.
   */
  retries?: { count: number; since: string };
  /**
   * What this attempt's session has cost in context so far (autopilot-token-drain
   * phase 3). Absent until its first API call.
   */
  tokens?: LaneTokens;
  /**
   * What the session in flight on this lane has cost so far, in dollars — the
   * CLI's own running `total_cost_usd` from its latest `result`, so it moves
   * once per turn rather than per call (autopilot-token-drain phase 6, H7).
   * NOT yet in `RunState.spentUsd`, which books a session only when it ends:
   * the two sum to what the run has really spent, and a run view showing only
   * the booked half once read $266.34 while $111.87 was live. Absent until the
   * session's first `result`. Filled by `RunnerBase.liveness()` from
   * `Lane.spentUsd`, not by `livenessOf`, which reads only the signals.
   */
  spentUsd?: number;
  /**
   * Which silence clock is running, and what it is measured against (#28) —
   * present on every live lane except one the console silenced itself
   * (verifying, frozen). `sinceMs` is the INSTANT the silence began (epoch
   * ms), so `now − sinceMs` is the figure and a snapshot never goes stale;
   * the thresholds are the detector's own (`stallThresholds`).
   */
  silence?: LaneSilence;
};

/**
 * A live lane's context and caching, as the run payload carries it.
 *
 * `context` is the newest call's — what every further call re-reads — and
 * `peak` the largest; the four token fields are this attempt's sums. `rebuilds`
 * counts calls that wrote the cache again rather than reading it
 * (`runner/usage.ts`), and `pollCalls` the status checks the poll-loop guard
 * counted (phase 2). `window` is the context window the thresholds were judged
 * against, when the model is known, and `stage` the line `context` has passed
 * — absent under the wrap-up line, so no surface has to know the fractions.
 */
export type LaneTokens = {
  context: number;
  peak: number;
  calls: number;
  rebuilds: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  pollCalls: number;
  window?: number;
  stage?: 'wrap-up' | 'checkpoint';
};

/**
 * The accumulator `applyEvent` folds the stream into.
 *
 * Milliseconds rather than ISO strings throughout: this is arithmetic, and a
 * type that has to `Date.parse` on every comparison is a type that will
 * eventually compare two strings by accident.
 */
export type LaneSignals = {
  /** When this ATTEMPT's session started — the window `spinning` counts in. */
  startedAt: number;
  /**
   * The attempt these signals were made for, and the start (ms) of the process
   * that is feeding them, once the console has seen its pid (control-tower
   * phase 80, #99). `attemptSignals` makes a new accumulator per attempt; these
   * two are what say which one a snapshot describes.
   */
  attempt?: number;
  procStartedAt?: number;
  /**
   * The last stream event of ANY kind, retries and rate-limit heartbeats
   * included. This is the DISPLAY clock — "when did we last hear from it" —
   * and it is deliberately not the one `silent` reads.
   */
  lastOutputAt: number;
  /**
   * The last event that was the session doing something: everything except
   * `retry` and `limits`.
   *
   * The distinction is the whole of the wall this file was rewritten for. A
   * session pinned in a 429 loop emits `api_retry` roughly every thirty
   * seconds forever; folding those into `lastOutputAt` and asking `silent`
   * about `lastOutputAt` meant the retry cadence refreshed the session's own
   * silence clock, and a lane that had produced nothing for three and a half
   * hours never once read as quiet. Both clocks are kept because both are
   * true: the console DID hear from it, and it produced nothing.
   */
  lastProductiveAt: number;
  /**
   * Consecutive `retry` events with nothing productive between them — the
   * `retrying` counter. Reset by anything that stamps `lastProductiveAt`.
   */
  retriesSinceProgress: number;
  /** When the current retry burst began (ms). Undefined between bursts. */
  retryBurstSince?: number;
  /** The category the newest retry named (`rate_limit`, `overloaded`, …). */
  lastRetryCategory?: string;
  /**
   * The HTTP status behind the newest retry: `null` when the CLI said no
   * response arrived at all — an outage, which the retry-storm park reports to
   * the connectivity probe (steady-console phase 10, #530). Absent when the
   * CLI did not say.
   */
  lastRetryStatus?: number | null;
  lastToolUseAt?: number;
  turnsSinceLastTool: number;
  /** Insertion-ordered, so index 0 is the oldest unanswered call. */
  openTools: OpenToolAt[];
  /**
   * The last `LOOP_WINDOW` FINISHED calls of the lane's own conversation,
   * oldest first — what `looping` is read from.
   *
   * Optional only for a signals object built by hand; `newLaneSignals` gives a
   * lane one. Deliberately not merged into `openTools`, which is a set of calls
   * still outstanding and is read by three other things: a call belongs to
   * exactly one of the two lists at any moment, and conflating them would make
   * `oldestOpenTool` report a call that has already come back.
   */
  recentCalls?: ToolOutcome[];
  /** Refreshed on the slow cadence; see `LaneLiveness`. */
  commitsSinceStart: number;
  treeDirty: boolean;
  /** Consecutive attempts of THIS phase that committed nothing and left a clean tree. */
  idleAttempts: number;
  /** True while the phase's own §Verification is running — every signal is suppressed. */
  verifying: boolean;
  /**
   * True while the operator holds this lane under SIGSTOP — every signal is
   * suppressed, for the same reason `verifying` is.
   *
   * A frozen session produces nothing BY CONSTRUCTION, so every silence
   * detector fires on it within a minute or two: the operator pressed Freeze
   * and the console answered with a stall card, a `needs-you` inbox row and a
   * lane ranked as if something had gone wrong. Nothing HAS gone wrong — the
   * absence of output is the feature working. A deliberate act must never be
   * reported as a failure.
   */
  frozen: boolean;
  /**
   * The person cards open on this lane (steady-console phase 15, N-37) — a tool
   * approval, a relayed question inside its window, a verification card: the
   * oldest one's raise and the soonest one's expiry (epoch ms), and how many.
   * Written by the runner on every evaluation (`personCardsOn`). While set the
   * watchdog stands down — every signal but `stalemate` and `retrying` — and
   * the lane's silence reads `awaiting-person`.
   */
  awaitingPerson?: { sinceMs: number; untilMs: number; cards: number };
  /** The episode in progress, so a transition can be told from a repeat. */
  stall: StallState | null;
  /**
   * The wait the console REFUSED on this lane (`noteWaitDenied`) — the signal
   * the plan calls `lane.wait-denied`. `externalWaitTool` sees only a call that
   * is still open, and the in-turn-wait guard denies the call before it opens,
   * so the local-job ladder — nudge, then park with a `cmd:` ref at
   * `stallLocalJobMs` — could never reach exactly the wait it was built for
   * (RCV-5; measured: `until ! pgrep …` and `--watch` denied, then the session
   * declared somebody else's clock with prose for refs). One episode: `since`
   * is the first denial and holds while denials keep coming; durable progress
   * (a commit, a declared outcome) ends it.
   */
  waitDenied?: { since: number; lastAt: number; command: string; matched: string; scope: WaitScope; count: number };
  /**
   * The last evaluation (its `now`, ms) that found a wait whose landing
   * condition already held and so judged it over (steady-console phase 15,
   * #523) — how the clear says `reason: landed`. In memory only.
   */
  landedAt?: number;
  /**
   * The pids this session announced itself — printed by a Bash call whose
   * command read `$!` — newest last, at most `OWN_PIDS_KEPT`. What lets
   * `waitScope` tell a probe of the session's own job from a probe of a
   * process it found (control-tower phase 47, AUD-34). Absent until one.
   */
  ownPids?: number[];
  /**
   * The paths named by a Bash call that DETACHED a job (`setsid`, `nohup`,
   * `disown`) — newest last, at most `DETACHED_PATHS_KEPT` (one-pool phase 24,
   * #292). A detached job is out of the session's process group, so it OUTLIVES
   * the checkpoint that parks a long own-job wait: a sentinel it writes is worth
   * a watch, where a plain `&` job's is not (#121). Absent until one.
   */
  detachedPaths?: string[];
  /**
   * The loopback ports this session SERVED on — read off its Bash calls that
   * start a server (`--port 8151`, `-p 8151` beside a serve verb, `PORT=8151`,
   * `http.server 8000`), newest last (control-tower phase 89, #41): a refused
   * connection to one of them in the console's §Verification is the session's
   * server gone with the session — `environment`, never a red. Absent until one.
   */
  ownPorts?: number[];
  /**
   * The lane's wait chains, oldest first, at most `MAX_WAIT_CHAINS` — see
   * `WaitChain`. Absent until the first wait.
   */
  waitChains?: WaitChain[];
  /**
   * The background tasks the CLI is holding open for this session, oldest
   * first — the stream's `background` events, folded. Optional because a lane
   * that has started none carries none; `awaitingBackground` reads it.
   */
  backgroundTasks?: BackgroundTask[];
  /**
   * The agents and monitors a session's PROCESS ended with still running —
   * the CLI's ceiling stopped them (control-tower phase 109, #188), newest
   * last, at most eight. What the attempt's settle names to the next boarding.
   */
  endedWithProcess?: BackgroundTask[];
  /**
   * The poll-loop guard's tracker for this session (autopilot-token-drain
   * phase 2, `shared/poll-loop.js`): the PreToolUse hook folds in the calls it
   * can judge (`Runner.observeToolCall`), and `applyEvent` every other call the
   * session makes, which is what breaks a streak. Optional only for a signals
   * object built by hand; `newLaneSignals` always gives a lane one.
   */
  pollLoop?: PollLoopState;
  /** The one poll-loop notice this lane may be sent has been spent (`Runner.nudgePollLoop`). */
  pollNudged?: boolean;
  /**
   * The newest totals the session's `usage` events reported — replaced, never
   * added to, because each event already carries the whole fold. Absent until
   * the first API call (autopilot-token-drain phase 3).
   */
  tokens?: TokenCounters;
  /** The context window this lane's thresholds are judged against, once the runner knows the model. */
  contextWindow?: number;
  /** The newest call's context — what a `PreCompact` hook reads as "before" (measured-console phase 12, A10). */
  lastContext?: number;
  /**
   * A compaction the session's hooks reported (A10): `PreCompact` stamps
   * `before`, `PostCompact` marks it `done`, and the first usage event after it
   * supplies "after" and the re-cache tokens for `phase.compaction`.
   */
  compaction?: { trigger: string; before: number | null; at: string; done: boolean };
  /**
   * The stall reading's evidence (control-tower phase 44): the lane's LAST
   * output read as a person's turn (`suspectedStepOf`), and when (ms). Replaced
   * by every later output and dropped by one that reads as nothing, so it is
   * only ever about the newest thing the session said or was answered.
   */
  suspectedStep?: SuspectedStep & { at: number };
};

/**
 * One background task the CLI started for this session and has not reported
 * finished (autopilot-token-drain phase 1).
 *
 * The API later phases build on: `spawn.ts` emits the `background` event,
 * `applyEvent` keeps these, `awaitingBackground` answers which of them wake the
 * session, and `Runner.awaitingBackground(phase)` hands that to the Stop hook.
 */
export type BackgroundTask = {
  id: string;
  /** `system/task_started.task_type` — `local_bash`, `local_agent`, `remote_agent`, `monitor_mcp`, … */
  taskType?: string;
  /** The tool call that started it, paired by `tool_use_id` — how a `Monitor` is told from a background `Bash`. */
  tool?: string;
  description?: string;
  /** Started by a subagent rather than by the phase's own conversation. */
  ownedBySubagent?: boolean;
  /** When the task started (ms). */
  since: number;
  /** The tool call that started it — what a background agent's own words name as their parent (#188). */
  toolUseId?: string;
  /** A background agent's newest words, and when (control-tower phase 109, #188) — what a killed one was last doing. */
  lastText?: string;
  lastAt?: number;
  /** The starting call's one-line summary — for a background `Bash`, its command (steady-console phase 15, N-12). */
  summary?: string;
  /** The task is itself a WAIT — a `Monitor`, or a background `Bash` whose command the wait vocabulary matches — not work (N-12). */
  wait?: true;
};

/** How much of a background agent's newest words a lane keeps (#188). */
export const BACKGROUND_LAST_TEXT = 300;

type OpenToolAt = { id: string; name: string; since: number; summary?: string; chain?: string };

/**
 * One FINISHED tool call of the lane's own conversation.
 *
 * The ring of these is what the `looping` signal is read from, and the shape is
 * chosen so the comparison is a tuple equality rather than a judgement: a tool
 * name, the call's own one-line summary (for a `Bash` call, the command), and a
 * digest of the words that came back. Two calls are "the same call, failing the
 * same way" exactly when all three match — which is what separates a session
 * going round in circles from one working through a list of real problems, and
 * why the detector is not fooled by a retry that fails differently.
 *
 * The result's own words are DIGESTED rather than kept. A tool result is
 * unbounded and this ring lives on every lane's signals, which are
 * checkpointed: keeping ten full results per lane would put a session's stderr
 * into every run file. The digest answers the only question asked of it.
 */
export type ToolOutcome = {
  ok: boolean;
  tool: string;
  /** The call's own summary, as `spawn.ts` built it — capped there at 240. */
  summary: string;
  /** `callHash` of the result's detail. */
  hash: string;
  /** When the call went OUT, not when it came back — see `loopRun`. */
  at: number;
  id?: string;
};

/**
 * How many finished calls the ring keeps.
 *
 * Ten, which is the window the loop is looked for in. Deliberately small: the
 * ring is checkpointed with the lane, and a longer memory buys nothing — a
 * loop is by definition consecutive, so anything before the last break is
 * already irrelevant.
 */
export const LOOP_WINDOW = 10;

/** How much of a result's own words the digest reads. */
const HASH_READ = 4_000;

/**
 * A short, stable digest of what a tool result said.
 *
 * Whitespace-folded first, so the same failure reported with a different line
 * wrap is the same failure. Twelve hex characters is the same width the message
 * ledger uses for an id and is far more than enough for an equality test over
 * ten values.
 *
 * Absent and empty are deliberately the same digest: both are "the call came
 * back with no words", which is one fact, and a detector that told them apart
 * would never match two of the many results that carry nothing.
 */
export function callHash(detail: string | undefined | null): string {
  return createHash('sha256').update(foldWhitespace(String(detail ?? '')).slice(0, HASH_READ)).digest('hex').slice(0, 12);
}

/**
 * The consecutive identical FAILURES at the end of the ring, if any.
 *
 * From the end, because the question is about now: a lane that failed the same
 * way three times an hour ago and has been fine since is not looping. The run
 * is broken by anything at all — a success, a different tool, a different
 * command, different words back — which is what makes "a differing hash resets"
 * true without a second rule.
 *
 * `head` is the OLDEST call of the run, so an episode's clock starts when the
 * loop started rather than when a tick noticed it. That is the same rule every
 * other stall signal follows, and it is why `ToolOutcome.at` is the moment the
 * call went out.
 */
export function loopRun(
  calls: readonly ToolOutcome[],
): { count: number; head: ToolOutcome; ids: string[] } | null {
  const last = calls.at(-1);
  if (!last || last.ok) return null;
  let i = calls.length - 1;
  while (i > 0) {
    const previous = calls[i - 1]!;
    if (previous.ok || previous.tool !== last.tool || previous.summary !== last.summary
      || previous.hash !== last.hash) break;
    i--;
  }
  const run = calls.slice(i);
  return {
    count: run.length,
    head: run[0]!,
    ids: run.map((call) => call.id).filter((id): id is string => Boolean(id)),
  };
}

/**
 * The same ceiling `spawn.ts` puts on its pending-tool map, and for the same
 * reason: a session that leaks call ids must cost memory that is bounded.
 */
const MAX_OPEN_TOOLS = 64;

/** A fresh accumulator for a lane that has just been spawned. */
export function newLaneSignals(startedAt: number, carry?: { idleAttempts?: number; attempt?: number }): LaneSignals {
  return {
    startedAt,
    ...(carry?.attempt ? { attempt: carry.attempt } : {}),
    lastOutputAt: startedAt,
    lastProductiveAt: startedAt,
    retriesSinceProgress: 0,
    turnsSinceLastTool: 0,
    openTools: [],
    recentCalls: [],
    commitsSinceStart: 0,
    treeDirty: false,
    idleAttempts: carry?.idleAttempts ?? 0,
    verifying: false,
    frozen: false,
    stall: null,
    pollLoop: newPollLoop(),
  };
}

/**
 * The accumulator for the lane's NEXT attempt (control-tower phase 80, #99).
 *
 * A lane outlives its attempts — a spent cap, a usage window, an outage and a
 * retry all start the next session inside the same lane — and its signals used
 * to be made once, when the lane was. So an attempt booted after a long wait
 * read the dead session's clocks until it wrote: measured, a session two
 * minutes old reported "no output for 102 min" with its predecessor's context,
 * and a watchdog called it hung.
 *
 * Everything the dead session wrote starts over — the clocks, retries, tool
 * calls, loop ring, waits, background tasks, own pids, the poll-loop tracker
 * and the tokens. Kept are only the facts about the PHASE or the lane: the
 * stalemate count (and a `stalemate` episode, which is about the phase and
 * ends when an attempt commits), the tree, the console's own freeze and
 * verification flags, the spent poll-loop notice and the model's window.
 */
export function attemptSignals(previous: LaneSignals, startedAt: number, attempt: number): LaneSignals {
  const next = newLaneSignals(startedAt, { idleAttempts: previous.idleAttempts, attempt });
  next.treeDirty = previous.treeDirty;
  next.verifying = previous.verifying;
  next.frozen = previous.frozen;
  if (previous.stall?.signal === 'stalemate') next.stall = previous.stall;
  if (previous.pollNudged) next.pollNudged = true;
  if (previous.contextWindow) next.contextWindow = previous.contextWindow;
  return next;
}

/**
 * Fold one stream event in.
 *
 * Mutates rather than returning a new object, deliberately: this runs on every
 * `partial` delta of every lane, and the alternative is an allocation per
 * character. It is still a pure reducer in the sense that matters — `at` is
 * passed in, nothing here reads a clock, and a test drives it by handing it
 * numbers.
 */
/**
 * Was this event the session WORKING, as opposed to the plumbing around it?
 *
 * The one definition of the distinction, exported because two callers need
 * the same answer and a second copy of the list would drift: `applyEvent`
 * below decides `lastProductiveAt` and the retry counter by it, and
 * `runner.ts`'s live wall clears its own rate-limit evidence by it, so a 429
 * the CLI absorbs can never accumulate toward an account switch.
 *
 * `retry` is the CLI's watchdog reporting what it is absorbing on our behalf;
 * `limits` is the account's usage window arriving out of band. Everything
 * else — a token, a turn, a tool call, a line of stderr, an operator's nudge —
 * is the session doing something.
 */
export function isProductiveEvent(event: StreamEvent): boolean {
  return event.kind !== 'retry' && event.kind !== 'limits';
}

/**
 * Does this event end a `silent` episode (steady-console phase 23, N-14)? The
 * silent clock is the PRODUCTIVE one, so the lane's first productive event is
 * the episode's end — a retry or a usage window is not the session speaking.
 * Said at the event rather than at the next tick: the record carried a silent
 * episode past the lane's own output, and a person read "silent for 8 h" on a
 * lane that was working.
 */
export function endsSilentEpisode(stall: StallState | null | undefined, event: StreamEvent): boolean {
  return stall?.signal === 'silent' && isProductiveEvent(event);
}

/**
 * Did the session say something DURABLE about where the phase stands — a commit,
 * or an outcome declared through `phase-outcome.sh`?
 *
 * Narrower than `isProductiveEvent` on purpose. A declared wait is the session's
 * testimony about the world, and it used to be spent by the first productive
 * event of the resume — a single `git status` — so a resume that did nothing
 * but look left a record that could no longer say what it was waiting for
 * (WAI-4; measured: spent 0.8 s into a resume that then produced nothing). A
 * denied in-turn wait's episode ends on the same evidence (`noteWaitDenied`):
 * the session moved on only when it did something that lasts.
 */
export function isDurableProgress(event: StreamEvent): boolean {
  if (event.kind !== 'tool' || event.name !== 'Bash') return false;
  const command = event.summary ?? '';
  return /\bgit\b[^;&|\n]*\bcommit\b/.test(command) || /phase-outcome\.sh\b/.test(command);
}

export function applyEvent(signals: LaneSignals, event: StreamEvent, at: number, env?: VerifyEnv): void {
  // Every event is output. `stderr` included: a session writing to stderr is a
  // session doing something, and a lane that only ever complained is not
  // silent — it is failing, which is a different card.
  signals.lastOutputAt = at;

  // ...but only some events are the session WORKING. `retry` is the CLI's own
  // watchdog reporting what it is absorbing on our behalf, and `limits` is
  // the account's usage window arriving out of band; neither is a turn, a
  // token or a tool call. Stamping the productive clock for them is what let
  // a 429 loop hold its own silence clock below threshold every thirty
  // seconds for three and a half hours. The stamp is below the switch on
  // purpose — `break` above it would have skipped it.
  if (!isProductiveEvent(event)) {
    if (event.kind === 'retry') {
      signals.retriesSinceProgress += 1;
      signals.retryBurstSince ??= at;
      if (event.category) signals.lastRetryCategory = event.category;
      if (event.errorStatus !== undefined) signals.lastRetryStatus = event.errorStatus;
    }
    return;
  }

  signals.lastProductiveAt = at;
  // A denied wait's episode ends when the session moves on (`endsDeniedWait`).
  if (signals.waitDenied && endsDeniedWait(signals.waitDenied, event)) delete signals.waitDenied;
  // The burst is consecutive by definition: one real event ends it. Left
  // as-is when nothing productive has happened, so a burst's `since` is when
  // the FIRST retry landed rather than when the tick noticed the fifth.
  signals.retriesSinceProgress = 0;
  delete signals.retryBurstSince;
  delete signals.lastRetryCategory;
  delete signals.lastRetryStatus;

  // The stall reading's evidence (control-tower phase 44): every OUTPUT of the
  // lane's own conversation — its words, or a call of its own answering — is
  // read for a link and waiting words, and the newest one wins. A subagent's
  // output is its own.
  if (event.kind === 'text' || (event.kind === 'tool-result' && !event.parent)) {
    // A result's `detail` is its first 200 characters, folded; the reading
    // `spawn.ts` made over its WHOLE text rides the event instead.
    const seen = event.kind === 'text' ? suspectedStepOf(event.text) : (event.suspected ?? suspectedStepOf(event.detail));
    if (seen) signals.suspectedStep = { ...seen, at };
    else delete signals.suspectedStep;
  }

  switch (event.kind) {
    case 'tool': {
      // A subagent's calls are its own. They are the phase's spend, but they
      // are not evidence that the phase's own conversation is acting — a
      // delegating turn that then waits is exactly the case `spinning` exists
      // to catch.
      if (event.parent) break;
      signals.lastToolUseAt = at;
      signals.turnsSinceLastTool = 0;
      // Any call the hook does not judge is the session doing something else,
      // so it breaks a poll streak. The four the guard reads are the hook's to
      // count, with the input the stream no longer carries.
      if (!isStatusCapable(event.name)) observeCall((signals.pollLoop ??= newPollLoop()), { name: event.name }, at);
      if (event.id) {
        // `summary` is already whitespace-collapsed and capped by `summarise`;
        // carried verbatim so the external-clock vocabulary — which spells its
        // one whitespace requirement as a literal space — matches against the
        // same normalisation the bash side gets from `tr`.
        // …and into the lane's wait chains, which is how a wait waited on in
        // 10-minute slices is judged as the one wait it is (#67).
        const chain = event.name === EXTERNAL_WAIT_TOOL && event.summary
          ? joinChain(signals, event.summary, at, env) : undefined;
        // A call that neither continues a chain nor waits: the session moved
        // on from every chain whose call has ended (#523) — for the detector.
        if (!chain && !(event.name === EXTERNAL_WAIT_TOOL && event.summary && env && externalWaitMatch(env, event.summary))) {
          for (const one of signals.waitChains ?? []) {
            if (!signals.openTools.some((tool) => tool.chain === one.key)) one.movedOnAt = at;
          }
        }
        if (event.name === EXTERNAL_WAIT_TOOL && event.summary) {
          const ports = servedPorts(event.summary);
          if (ports.length) signals.ownPorts = [...new Set([...(signals.ownPorts ?? []), ...ports])].slice(-OWN_PIDS_KEPT);
        }
        signals.openTools.push({
          id: event.id, name: event.name, since: at,
          ...(event.summary ? { summary: event.summary } : {}),
          ...(chain ? { chain } : {}),
        });
        if (signals.openTools.length > MAX_OPEN_TOOLS) signals.openTools.shift();
      }
      break;
    }
    case 'tool-result': {
      if (event.parent) break;
      const i = signals.openTools.findIndex((tool) => tool.id === event.id);
      // The call that went out is where the tool's NAME and its summary live —
      // a result carries neither — so the outcome can only be assembled here,
      // while the pair is still together. A result whose call the ring never
      // saw (the tail cut it off, or the id was never emitted) is dropped
      // rather than recorded with an invented name: a tuple with a guessed
      // member would match another guess and report a loop that never happened.
      if (i >= 0) {
        const call = signals.openTools[i]!;
        signals.openTools.splice(i, 1);
        const chain = call.chain ? signals.waitChains?.find((c) => c.key === call.chain) : undefined;
        if (chain && event.refused) {
          // A call the console refused never waited: the denial is its own
          // evidence (`waitDenied`), and counting it here would say it twice.
          chain.calls -= 1;
          if (chain.calls <= 0) signals.waitChains!.splice(signals.waitChains!.indexOf(chain), 1);
        } else if (chain) {
          chain.lastAt = at;
        }
        const calls = (signals.recentCalls ??= []);
        calls.push({
          ok: event.ok,
          tool: call.name,
          summary: call.summary ?? '',
          hash: callHash(event.detail),
          at: call.since,
          ...(call.id ? { id: call.id } : {}),
        });
        if (calls.length > LOOP_WINDOW) calls.splice(0, calls.length - LOOP_WINDOW);
        if (call.name === 'Bash' && call.summary) {
          const paths = detachedPathsOf(call.summary);
          if (paths.length) signals.detachedPaths = [...new Set([...(signals.detachedPaths ?? []), ...paths])].slice(-DETACHED_PATHS_KEPT);
        }
        if (call.name === 'Bash' && call.summary?.includes('$!') && event.detail) {
          const pids = announcedPids(event.detail);
          if (pids.length) signals.ownPids = [...new Set([...(signals.ownPids ?? []), ...pids])].slice(-OWN_PIDS_KEPT);
        }
      }
      break;
    }
    case 'step': {
      // `spawn.ts` emits this only for the phase's own turns, so there is no
      // parent to check. A turn that carried tool calls has already reset the
      // counter above; one that carried none advances it.
      if (event.tools > 0) signals.turnsSinceLastTool = 0;
      else signals.turnsSinceLastTool += 1;
      break;
    }
    case 'injected': {
      // An operator steering the session is the strongest possible evidence
      // that somebody is on it. Reset the spin counter so the nudge gets a
      // fair hearing instead of tripping the same card on the next turn.
      signals.turnsSinceLastTool = 0;
      break;
    }
    case 'usage': {
      // The session's whole fold rides every event, so the newest one replaces.
      signals.tokens = { ...event.totals };
      break;
    }
    case 'background': {
      const tasks = (signals.backgroundTasks ??= []);
      const i = tasks.findIndex((task) => task.id === event.taskId);
      // One the process ended with still running (control-tower phase 109,
      // #188): kept, words and all, for the attempt's settle to name.
      if (i >= 0 && event.op === 'ended' && event.status === 'process-exited' && wakesTheSession(tasks[i]!)) {
        const ended = (signals.endedWithProcess ??= []);
        ended.push({ ...tasks[i]! });
        if (ended.length > 8) ended.shift();
      }
      if (i >= 0) tasks.splice(i, 1);
      if (event.op === 'started') {
        // A poll or a monitor in the background is a wait, not the session's
        // work (N-12): told apart by the starting call's own command.
        const waits = event.tool === 'Monitor' || Boolean(event.summary && env && externalWaitMatch(env, event.summary));
        tasks.push({
          id: event.taskId, since: at,
          ...(event.taskType ? { taskType: event.taskType } : {}),
          ...(event.tool ? { tool: event.tool } : {}),
          ...(event.description ? { description: event.description } : {}),
          ...(event.ownedBySubagent ? { ownedBySubagent: true } : {}),
          ...(event.toolUseId ? { toolUseId: event.toolUseId } : {}),
          ...(event.summary ? { summary: event.summary } : {}),
          ...(waits ? { wait: true as const } : {}),
        });
        if (tasks.length > MAX_OPEN_TOOLS) tasks.shift();
      }
      break;
    }
    case 'subagent': {
      // A background agent's own words, newest kept (control-tower phase 109,
      // #188): if it is killed after its session handed off, the next attempt
      // is told what it was last doing.
      const task = signals.backgroundTasks?.find((one) => one.toolUseId && one.toolUseId === event.parent);
      if (task && event.text.trim()) {
        task.lastText = `${task.lastText ?? ''}${event.text}`.slice(-BACKGROUND_LAST_TEXT);
        task.lastAt = at;
      }
      break;
    }
    default:
      break;
  }
}

/**
 * Does this outstanding task wake the session when it finishes — so that a
 * turn ending while it runs is a WAIT rather than an exit?
 *
 * Measured, not assumed (autopilot-token-drain §Context E1–E6, CLI 2.1.273,
 * this runner's framing): after the turn ends, an Agent (`local_agent`) and a
 * Monitor running in the background keep the `-p` process alive and their
 * completion starts a new turn — stdin closed or not — while a background Bash
 * is stopped about five seconds later. A Monitor reaches the stream as
 * `task_type: local_bash`, exactly like a background Bash: the CLI registers
 * both through one shell-task path and keeps its `kind: "monitor"` off the
 * wire. So a monitor is told apart by the tool call that started it.
 *
 * Everything else does not count, and the direction of that error is chosen:
 * a type nobody measured (`remote_agent`, `local_workflow`, the CLI's own MCP
 * and websocket monitors), or a task a subagent owns, leaves the Stop hook
 * holding the turn exactly as it did before this existed.
 */
export function wakesTheSession(task: Pick<BackgroundTask, 'taskType' | 'tool' | 'ownedBySubagent'>): boolean {
  if (task.ownedBySubagent) return false;
  if (task.taskType === 'local_agent') return true;
  return task.taskType === 'local_bash' && task.tool === 'Monitor';
}

/**
 * The session's OWN background work still running — every task the CLI
 * tracks for it that no subagent owns (control-tower phase 111, #206). A
 * checkpoint signals the session's whole process group, so this work ends
 * with it; the watchdog judges a wait held over it on the own-job rungs.
 */
export function ownBackgroundWork(signals: Pick<LaneSignals, 'backgroundTasks'>): BackgroundTask[] {
  return (signals.backgroundTasks ?? []).filter((task) => !task.ownedBySubagent);
}

/**
 * The session's own WORK still alive (steady-console phase 15, N-12) — what
 * the local budget never ends: an open `local_agent`, an open background
 * `local_bash` that is not itself a wait, and a pid the session announced
 * (`ownPids`) that `pidAlive` still finds. A `Monitor` and a background poll
 * are waits, not work, and keep nothing; a subagent's task is its own. While
 * this is non-empty the wait's second rung keeps the session (`phase.own-work-
 * kept`) instead of checkpointing it — zarekar P5's checkpoint ended the
 * session's own QA agent 45 minutes into a wait on its sentinel.
 */
export function ownLiveWork(
  signals: Pick<LaneSignals, 'backgroundTasks' | 'ownPids'>, pidAlive: (pid: number) => boolean,
): { tasks: BackgroundTask[]; pids: number[] } {
  const tasks = ownBackgroundWork(signals).filter((task) => task.taskType === 'local_agent'
    || (task.taskType === 'local_bash' && task.tool !== 'Monitor' && !task.wait));
  const pids = [...new Set(signals.ownPids ?? [])].filter((pid) => Number.isInteger(pid) && pid > 1 && pidAlive(pid));
  return { tasks, pids };
}

/**
 * When a clock loop's wait ends, if the command says so — the instant its
 * target is computed from (`date -j -f … '2026-10-01T07:54:40Z' +%s`) — and it
 * is still ahead (control-tower phase 111, #179). A park on such a loop is
 * bounded by it, not by a fixed window; anything else answers null, because a
 * park is bounded by what is known, never by a guess.
 */
export function knownEndOf(summary: string, now: number): number | null {
  const folded = foldWhitespace(summary);
  if (!clockLoop(folded)) return null;
  const ahead = [...folded.matchAll(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z)\b/g)]
    .map((match) => Date.parse(match[1]!))
    .filter((at) => Number.isFinite(at) && at > now);
  return ahead.length ? Math.max(...ahead) : null;
}

/** The outstanding background tasks that will wake the session, oldest first. */
export function awaitingBackground(signals: Pick<LaneSignals, 'backgroundTasks'>): BackgroundTask[] {
  return (signals.backgroundTasks ?? []).filter(wakesTheSession);
}

/** The oldest unanswered call, as it goes on the wire. */
/** The last call the lane's own conversation FINISHED, as a surface names it — or undefined. */
export function lastCallOf(signals: Pick<LaneSignals, 'recentCalls'>): CallRef | undefined {
  const call = signals.recentCalls?.[signals.recentCalls.length - 1];
  return call
    ? { tool: call.tool, ...(call.summary ? { summary: call.summary } : {}), open: false, since: new Date(call.at).toISOString(), ok: call.ok }
    : undefined;
}

export function oldestOpenTool(signals: LaneSignals): OpenTool | undefined {
  const tool = signals.openTools[0];
  return tool
    ? {
      id: tool.id, name: tool.name, since: new Date(tool.since).toISOString(),
      ...(tool.summary ? { summary: tool.summary } : {}),
    }
    : undefined;
}

/**
 * The tool name an external wait can be hiding in.
 *
 * Only `Bash`, and narrowly on purpose. The vocabulary is command-shaped, so
 * matching it against a `Read`'s file path or a `Grep`'s pattern could only
 * ever produce a false positive — and a false positive here does not raise a
 * card, it ENDS A LIVE SESSION and parks the phase. The cost of missing a wait
 * hidden in some other tool is one more `silent` card ten minutes later; the
 * cost of the reverse is a session killed for reading a file called
 * `tail -f.md`.
 */
const EXTERNAL_WAIT_TOOL = 'Bash';

/**
 * The oldest open call that is a wait on somebody else's clock, with the
 * fragment of the vocabulary that says so — or nothing.
 *
 * Oldest rather than first-matching because `openTools` is insertion-ordered
 * and the age is the whole question: a session with two poll loops open (the
 * measured incident had exactly two) should be judged on the one that has been
 * running longest, not on whichever the CLI happened to emit first.
 */
export function externalWaitTool(
  signals: LaneSignals, at: number, thresholdMs: number, env?: VerifyEnv,
): { tool: OpenToolAt | null; matched: string; scope: WaitScope; since: number; chain?: WaitChain } | null {
  // Zero is "never": `stallExternalWaitMs: 0` switches the signal off.
  if (!env || thresholdMs <= 0) return null;
  for (const tool of signals.openTools) {
    if (tool.name !== EXTERNAL_WAIT_TOOL || !tool.summary) continue;
    // The CHAIN's age, not the call's (control-tower phase 47, #67): the wait
    // procedure caps one call at 10 minutes, so a per-call clock could never
    // reach a rung past that.
    const chain = tool.chain ? signals.waitChains?.find((c) => c.key === tool.chain) : undefined;
    const since = chain?.since ?? tool.since;
    if (at - since < thresholdMs) continue;
    // Through `externalWaitMatch` rather than a bare `exec`: the fold and the
    // `docker compose up -d` carve-out are part of what the vocabulary MEANS,
    // and a second reader applying them differently is the drift `verify.env`
    // exists to prevent. The matched fragment is returned because it is the
    // evidence a person reads on the card. A single poll that continues a
    // chain is judged by the chain's newest wait.
    const matched = externalWaitMatch(env, tool.summary) ?? (chain ? externalWaitMatch(env, chain.summary) : null);
    // Its condition already holds (#523): the loop ends on its next probe, so
    // the wait is over — never a park in the seconds before it notices.
    if (matched && (waitLanded(tool.summary) || (chain && waitLanded(chain.summary)))) {
      signals.landedAt = at;
      continue;
    }
    if (matched) {
      return {
        tool, matched, since, scope: chain?.scope ?? waitScope(chain?.summary ?? tool.summary, { ownPids: signals.ownPids }),
        ...(chain ? { chain } : {}),
      };
    }
  }
  // …and a chain BETWEEN two of its calls: a session re-issuing its poll every
  // 10 minutes is waiting in the seconds between them too, and letting the
  // episode lapse there is what made every slice a new card.
  for (const chain of signals.waitChains ?? []) {
    if (!chainLive(signals, chain, at, true) || at - chain.since < thresholdMs) continue;
    const matched = externalWaitMatch(env, chain.summary);
    if (matched && waitLanded(chain.summary)) {
      signals.landedAt = at;
      continue;
    }
    if (matched) {
      return { tool: null, matched, since: chain.since, chain, scope: chain.scope ?? waitScope(chain.summary, { ownPids: signals.ownPids }) };
    }
  }
  return null;
}

/**
 * Record a wait the console's in-turn-wait guard refused on this lane — see
 * `LaneSignals.waitDenied`. A denial more than `episodeMs` after the last one
 * starts a new episode; one inside it keeps `since` and counts.
 */
export function noteWaitDenied(
  signals: LaneSignals, denial: { command: string; matched: string }, at: number, episodeMs: number,
): void {
  const prior = signals.waitDenied;
  const continuing = Boolean(prior) && at - prior!.lastAt < episodeMs;
  signals.waitDenied = {
    since: continuing ? prior!.since : at,
    lastAt: at,
    command: denial.command,
    matched: denial.matched,
    scope: waitScope(denial.command, { ownPids: signals.ownPids }),
    count: continuing ? prior!.count + 1 : 1,
  };
}

/**
 * Is a refused wait still the lane's story? Only while the session is either
 * PRESSING — refused again inside the external-wait threshold — or has gone
 * quiet for that long since; a session that took the refusal, backgrounded its
 * job and went on working is left alone. A refusal older than the local budget
 * plus that threshold has been over for a while, whatever the lane does now.
 */
function deniedWait(
  signals: LaneSignals, thresholds: StallThresholds, now: number,
): NonNullable<LaneSignals['waitDenied']> | null {
  const denied = signals.waitDenied;
  if (!denied || thresholds.stallExternalWaitMs <= 0) return null;
  if (now - denied.lastAt > thresholds.stallLocalJobMs + thresholds.stallExternalWaitMs) return null;
  if (now - denied.since < thresholds.stallExternalWaitMs) return null;
  const pressing = denied.count >= 2 && now - denied.lastAt < thresholds.stallExternalWaitMs;
  const stalled = now - signals.lastProductiveAt >= thresholds.stallExternalWaitMs;
  return pressing || stalled ? denied : null;
}

/** Fall back to the shipped numbers for anything a caller left out or spelled wrong. */
/**
 * When the local-job nudge may fire: the larger of the `external-wait` signal's
 * own threshold and the ten minutes the wait procedure grants a session on its
 * own job. An operator who widens the signal past ten minutes is honoured; one
 * who leaves it at the 5-minute default no longer nudges inside the allowance.
 * (console-open-findings O6.)
 */
export function localNudgeAfterMs(stallExternalWaitMs: number): number {
  return Math.max(stallExternalWaitMs, LOCAL_JOB_GRACE_MS);
}

export function stallThresholds(prefs?: Partial<StallThresholds> | null): StallThresholds {
  const positive = (value: unknown, fallback: number): number =>
    (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback);
  return {
    stallSilentMs: positive(prefs?.stallSilentMs, STALL_DEFAULTS.stallSilentMs),
    stallSpinTurns: positive(prefs?.stallSpinTurns, STALL_DEFAULTS.stallSpinTurns),
    stallStalemateAttempts: positive(prefs?.stallStalemateAttempts, STALL_DEFAULTS.stallStalemateAttempts),
    stallRetryBurst: positive(prefs?.stallRetryBurst, STALL_DEFAULTS.stallRetryBurst),
    // Zero is kept: it means "never call a lane waiting" (SLF-9) — the one
    // detector threshold where a zero is a setting rather than nonsense.
    stallExternalWaitMs: typeof prefs?.stallExternalWaitMs === 'number' && Number.isFinite(prefs.stallExternalWaitMs)
      && prefs.stallExternalWaitMs >= 0 ? prefs.stallExternalWaitMs : STALL_DEFAULTS.stallExternalWaitMs,
    stallLocalJobMs: positive(prefs?.stallLocalJobMs, STALL_LOCAL_JOB_MS),
    stallLoopRun: positive(prefs?.stallLoopRun, STALL_DEFAULTS.stallLoopRun),
  };
}

/** Whole minutes, rounded down, for a sentence rather than a chart. */
function minutes(ms: number): number {
  return Math.max(0, Math.floor(ms / 60_000));
}

/**
 * Which signal, if any, holds right now.
 *
 * Worst-first over `STALL_SIGNALS`, returning the first that holds — so a lane
 * that is both spinning and now silent reports `silent`, which is the newer
 * and harder fact, and one that is both silent and retrying reports
 * `retrying`, which is the same fact with its cause attached.
 *
 * **`verifying` suppresses everything**, and that is not a nicety. The runner
 * sets `verifying` while it runs the phase's own §Verification commands, which
 * is precisely the stretch where the session has exited and produced nothing
 * for as long as the test suite takes. A `npm test` that runs for twelve
 * minutes is silent and completely fine, and a console that raised a card for
 * it would raise one on every phase of every plan with a real suite.
 *
 * Returns null when nothing holds; the caller compares that against the
 * episode it already had to tell a clear from a quiet.
 */
export function evaluateStall(
  signals: LaneSignals,
  thresholds: StallThresholds,
  now: number,
  context: StallContext = {},
): StallState | null {
  // A deliberate freeze and a running §Verification are the same case: the
  // session is silent because the console arranged for it to be.
  if (signals.verifying || signals.frozen) return null;

  if (signals.idleAttempts >= thresholds.stallStalemateAttempts) {
    return {
      signal: 'stalemate',
      // The episode starts when the attempt that made it true ended, which is
      // the last thing that happened on this lane.
      since: new Date(signals.lastOutputAt).toISOString(),
      detail: `${signals.idleAttempts} attempts in a row ended with nothing committed and a clean tree`,
    };
  }

  // Before `silent`, because a retrying lane IS silent and this says why. The
  // clock is a COUNT rather than a duration on purpose: what makes a retry
  // storm a storm is that nothing got between the retries, and the CLI's
  // cadence is its own business.
  if (signals.retriesSinceProgress >= thresholds.stallRetryBurst) {
    const since = signals.retryBurstSince ?? signals.lastProductiveAt;
    return {
      signal: 'retrying',
      since: new Date(since).toISOString(),
      detail: `${signals.retriesSinceProgress} API retries in a row`
        + (signals.lastRetryCategory ? ` (${signals.lastRetryCategory})` : '')
        + `, nothing produced for ${minutes(now - signals.lastProductiveAt)} min`,
    };
  }

  // A person's card is open on the lane (steady-console phase 15, N-37): a
  // tool approval, a relayed question inside its window, a verification card.
  // The session is held on a person by construction — as a freeze or a
  // §Verification holds it — so nothing below is evidence: no `external-wait`
  // park, no silent nudge or recycle, no spin or loop card. A stalemate and a
  // retry storm are about the session's own record, and stand.
  if (signals.awaitingPerson) return null;

  // Before `silent`, and on a SHORTER clock, because this is the same silence
  // with its cause visible in the command itself. A lane inside `gh run watch`
  // is not working and is not broken — it is waiting, which has a remedy
  // (`waiting-external`: park, release the lock, resume when the window
  // elapses) that `silent`'s "go and look at it" does not name.
  //
  // The threshold is the tool's OWN age, not the productive clock: a session
  // that opened a poll loop three seconds after its last token is waiting from
  // the moment the call went out, and measuring from the last event would just
  // add whatever the session happened to be doing before it.
  const waiting = externalWaitTool(
    signals, now, thresholds.stallExternalWaitMs, context.verifyEnv,
  );
  if (waiting) {
    const age = now - waiting.since;
    const calls = waiting.chain?.calls ?? 1;
    const key = waiting.chain?.key ?? probeSignature(waiting.tool?.summary ?? '');
    const whose = waiting.scope === 'local' ? 'a background job this session started' : 'a clock outside this session';
    return {
      signal: 'external-wait',
      // When the chain's first call went out — the moment the waiting began.
      since: new Date(waiting.since).toISOString(),
      // One card per chain, naming what it waits on (#67).
      detail: waiting.tool && calls === 1
        ? `a Bash call matching \`${waiting.matched}\` has been open for ${minutes(age)} min — it waits on ${whose}: \`${key}\``
        : `${calls} calls on \`${key}\` over ${minutes(age)} min, the newest matching \`${waiting.matched}\` — it waits on ${whose}`,
      scope: waiting.scope,
      source: 'open',
      chain: { key, calls },
      ...(waiting.scope === 'local' && age >= thresholds.stallLocalJobMs ? { overBudget: true as const } : {}),
    };
  }

  // The same signal with no call open, because the console refused it (RCV-5):
  // the lane asked to wait inside its turn, was told no, and is still acting on
  // that wait — asking again, or gone quiet. The local-job ladder reaches it
  // exactly as it reaches an open poll loop.
  const denied = deniedWait(signals, thresholds, now);
  if (denied) {
    return {
      signal: 'external-wait',
      since: new Date(denied.since).toISOString(),
      detail: `the console refused ${denied.count} in-turn wait(s) matching \`${denied.matched}\` since `
        + `${minutes(now - denied.since)} min ago — it waits on `
        + (denied.scope === 'local' ? 'a background job this session started' : 'a clock outside this session'),
      scope: denied.scope,
      source: 'denied',
    };
  }

  // Measured from the PRODUCTIVE clock: a session pinned in a retry loop is
  // heard from constantly and is producing nothing, and it is the second of
  // those that this signal is about.
  //
  // Not while the session's turn has ended on its own subagents or monitors
  // running in the background (no call open, a waker outstanding): it is between two halves of
  // its own work, and their notification starts its next turn. Bounded by the
  // local-job clock, the same allowance a wait on its own job gets — an agent
  // that never reports is silence after all.
  const quietFor = now - signals.lastProductiveAt;
  const awaitingOwnWork = signals.openTools.length === 0
    && quietFor < thresholds.stallLocalJobMs
    && awaitingBackground(signals).length > 0;
  // A wait that landed THIS tick (#523) — its condition already holds, so its
  // open call returns on the loop's next probe — is the session about to
  // speak: its card clears `landed` rather than turning into silence. One tick
  // only: a call still open at the next one reads silent, as any other.
  const justLanded = signals.landedAt === now && signals.stall?.signal === 'external-wait';
  if (quietFor >= thresholds.stallSilentMs && !awaitingOwnWork && !justLanded) {
    const open = signals.openTools[0];
    // WHAT it is quiet inside (#138): the open call's own command, else the
    // last one it ran — a person reads the command, not the tool's name.
    const last = open ? undefined : lastCallOf(signals);
    return {
      signal: 'silent',
      // When the silence began, not when the tick noticed it — otherwise the
      // card's clock restarts every minute and the episode never ages.
      since: new Date(signals.lastProductiveAt).toISOString(),
      detail: `no output for ${minutes(quietFor)} min`
        + (open
          ? `; the oldest open tool call is ${open.name}, out for ${minutes(now - open.since)} min`
            + (open.summary ? ` — \`${open.summary.slice(0, 160)}\`` : '')
          : '; no tool call is open'
            + (last ? ` — the last was ${last.tool}${last.summary ? ` \`${last.summary.slice(0, 160)}\`` : ''}, which ${last.ok ? 'came back ok' : 'failed'}` : '')),
      ...(open
        ? { waitingOn: { tool: open.name, ...(open.summary ? { summary: open.summary } : {}), open: true, since: new Date(open.since).toISOString() } }
        : last ? { waitingOn: last } : {}),
      // Silent with a link and waiting words in its last output: a person's
      // turn, suspected (phase 44) — raised for conversion, never acted on.
      ...(signals.suspectedStep
        ? { suspectedStep: { ...signals.suspectedStep, at: new Date(signals.suspectedStep.at).toISOString() } }
        : {}),
    };
  }

  if (signals.turnsSinceLastTool >= thresholds.stallSpinTurns) {
    return {
      signal: 'spinning',
      since: new Date(signals.lastToolUseAt ?? signals.startedAt).toISOString(),
      detail: `${signals.turnsSinceLastTool} turns with no tool call`,
    };
  }

  // Last, and that is the rank rather than an afterthought. A looping lane is
  // producing output the whole time, so it is neither silent nor spinning and
  // in practice no other signal competes with it — but if one ever does, the
  // other one is the harder fact: silence and a retry storm say the session
  // cannot work at all, while this says it is working on the wrong thing.
  const loop = loopRun(signals.recentCalls ?? []);
  if (loop && loop.count >= thresholds.stallLoopRun) {
    return {
      signal: 'looping',
      // When the FIRST of the run went out — the moment the loop began.
      since: new Date(loop.head.at).toISOString(),
      detail: `${loop.count} identical failing ${loop.head.tool} calls in a row`
        + (loop.head.summary ? `: ${loop.head.summary.slice(0, 120)}` : '')
        + ', each answered the same way',
    };
  }

  return null;
}

/**
 * Which silence a lane is in, on which clock, against which threshold (#28).
 *
 * The same reading `evaluateStall` makes, answered ALWAYS rather than only
 * past a threshold: the detector decides when a silence becomes a card; this
 * names it before then, so a lane row can say "no productive output 12m" or
 * "waiting on its own job 12m (grace 10m)" instead of a bare figure. Undefined
 * while the console itself silenced the lane (verifying, frozen) — the same
 * carve-out the detector makes.
 */
export function silenceOf(signals: LaneSignals, thresholds: StallThresholds = stallThresholds()): LaneSilence | undefined {
  if (signals.verifying || signals.frozen) return undefined;
  // Held on a person's card (N-37): its clock is the oldest card's raise, its
  // threshold the soonest card's expiry — never the silent watchdog's.
  const person = signals.awaitingPerson;
  if (person) return { kind: 'awaiting-person', sinceMs: person.sinceMs, thresholdMs: Math.max(0, person.untilMs - person.sinceMs) };
  const ownJob = (sinceMs: number): LaneSilence => ({
    kind: 'own-job', sinceMs, thresholdMs: thresholds.stallLocalJobMs,
    graceMs: localNudgeAfterMs(thresholds.stallExternalWaitMs),
  });
  // The detector already named a wait: its episode's clock is the tool's own age.
  const stall = signals.stall;
  if (stall?.signal === 'external-wait') {
    const since = Date.parse(stall.since);
    const sinceMs = Number.isFinite(since) ? since : signals.lastProductiveAt;
    return stall.scope === 'local'
      ? ownJob(sinceMs)
      : { kind: 'external-wait', sinceMs, thresholdMs: thresholds.stallExternalWaitMs };
  }
  const sinceMs = signals.lastProductiveAt;
  if (signals.openTools.length > 0) return { kind: 'in-tool', sinceMs, thresholdMs: thresholds.stallSilentMs };
  if (awaitingBackground(signals).length > 0) return ownJob(sinceMs);
  return {
    kind: signals.lastOutputAt > signals.lastProductiveAt ? 'unproductive' : 'no-output',
    sinceMs,
    thresholdMs: thresholds.stallSilentMs,
  };
}

/**
 * The wire view of a lane. Kept beside the evaluator so the two can never
 * disagree about which fields exist. `thresholds` are the ones the detector
 * judged this lane by — the labelled silence quotes them.
 */
export function livenessOf(phase: number, signals: LaneSignals, thresholds?: StallThresholds): LaneLiveness {
  const open = oldestOpenTool(signals);
  const called = lastCallOf(signals);
  const last = called ? { tool: called.tool, ...(called.summary ? { summary: called.summary } : {}), since: called.since, ok: called.ok } : undefined;
  const silence = silenceOf(signals, thresholds);
  const tokens = signals.tokens;
  const stage = tokens ? contextStage(tokens.lastContext, signals.contextWindow) : 'ok';
  return {
    phase,
    ...(signals.attempt ? { attempt: signals.attempt } : {}),
    ...(signals.procStartedAt ? { procStartedAt: new Date(signals.procStartedAt).toISOString() } : {}),
    lastOutputAt: new Date(signals.lastOutputAt).toISOString(),
    ...(signals.lastToolUseAt ? { lastToolUseAt: new Date(signals.lastToolUseAt).toISOString() } : {}),
    turnsSinceLastTool: signals.turnsSinceLastTool,
    commitsSinceStart: signals.commitsSinceStart,
    treeDirty: signals.treeDirty,
    ...(open ? { openTool: open } : {}),
    ...(last ? { lastCall: last } : {}),
    ...(signals.stall ? { stall: signals.stall } : {}),
    ...(signals.retriesSinceProgress > 0
      ? {
        retries: {
          count: signals.retriesSinceProgress,
          since: new Date(signals.retryBurstSince ?? signals.lastProductiveAt).toISOString(),
        },
      }
      : {}),
    ...(tokens && tokens.calls > 0
      ? {
        tokens: {
          context: tokens.lastContext,
          peak: tokens.peakContext,
          calls: tokens.calls,
          rebuilds: tokens.rebuilds,
          input: tokens.input,
          cacheRead: tokens.cacheRead,
          cacheWrite: tokens.cacheWrite,
          output: tokens.output,
          pollCalls: signals.pollLoop?.counts.status ?? 0,
          ...(signals.contextWindow ? { window: signals.contextWindow } : {}),
          ...(stage !== 'ok' ? { stage } : {}),
        },
      }
      : {}),
    ...(silence ? { silence } : {}),
  };
}
