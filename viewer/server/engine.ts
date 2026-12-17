/**
 * The engine wrapper.
 *
 * `scripts/phase-graph.sh` is the only source of truth for done / ready /
 * waiting, session batches, boot prompts, QA regime and lint — the console
 * never recomputes any of that in JavaScript. Everything here shells out to
 * the skill's own scripts and reports what they said.
 *
 * Runs are capped (8 concurrent), time-limited (45 s — 180 s for the two reads
 * that walk the whole plan; see `timeoutFor` — times the machine's load, up to
 * twice, see `ceilingFor`) and cached per plan revision; the file watcher bumps a
 * plan's revision, which invalidates every cached answer for it at once. `--git`
 * is never passed, so nothing here can commit or push.
 *
 * **Unreadable is never an answer** (steady-console phase 2). A read that timed
 * out, died on a signal, exited at 128 or above, exited 70 (`EX_SOFTWARE`, the
 * scripts' one "could not run") or never started is `unreadable` — stamped on the
 * final result by `run()` and `runOutsidePool()`, read through `unreadableOf` /
 * `engineRead`, said by `describeUnreadable`. A read script's unreadable read is
 * tried once more after `ENGINE_RETRY_BACKOFF_MS`; every failed attempt is logged
 * `engine.died` at warn; an unreadable result never stays in the cache.
 *
 * The subprocess environment is built by DENIAL, not by inheritance — see
 * `scriptEnv`. A `PE_*`/`PHASE_*` variable the console happened to inherit is
 * never an answer about the plan in front of it.
 */

import { availableParallelism, loadavg } from 'node:os';
import { join } from 'node:path';

import { BOARD_BUCKETS } from '../shared/status-vocab.js';
import { QA_MODES, QA_RESULTS } from '../shared/plan-vocab.js';
import type { McpPolicy } from '../shared/run-lifecycle.js';
import { parseDecisionsTsv } from '../shared/decisions-model.js';
import type { DecisionRow } from '../shared/decisions-model.js';
import { LANDING_STATES } from '../shared/landing-model.js';
import type { LandingRow } from './parse/folder.ts';
import { NOTE_KINDS, type Note } from './parse/notes.ts';
import { log } from './log.ts';
import { shell } from './shell.ts';
import { envCarrier } from './trace.ts';
import { vettedBash, withVettedShell } from './vetted-bash.ts';

export type EngineResult = {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
  /** The run was killed by the timeout — a non-zero code here means nothing. */
  timedOut: boolean;
  /** The signal that killed the script, when one did — `null` when none did. */
  signal?: NodeJS.Signals | null;
  /**
   * The script could not RUN: it died on a signal, exited in the signal range
   * (≥ 128), or never started (`spawnError`), having decided nothing.
   *
   * A third fact beside `timedOut` and `overflow`, and for the same reason
   * they are separate from each other — each is a different answer to "what
   * is this exit code worth?". A crash is worth NOTHING, and reading it as a
   * verdict is what made the console halt a 71-phase run after every completed
   * phase with a blank where the reason goes (#17): macOS `/bin/bash` 3.2
   * corrupted its own allocator inside the advisory pass and died with no
   * output at all, and `code !== 0` was taken for "this plan is broken".
   *
   * A timeout is deliberately NOT crashed. We killed that one on purpose and
   * we know exactly when; this one died on its own and we know nothing.
   */
  crashed?: boolean;
  /**
   * The run was killed because it wrote more than `maxBuffer`, which is a
   * different fact from a timeout: the script ANSWERED, at length, and we threw
   * the answer away. Kept separate because `timedOut` is read as "proves
   * nothing" while an overflow proves the opposite — there was plenty to say.
   */
  overflow?: boolean;
  /**
   * The process never started — the error that stopped it (`spawn /bin/bash
   * EAGAIN`). `code` then reads 1 only for a reader written before `unreadable`;
   * the fact is here, and `unreadable.why` is `spawn-failed` (#473).
   */
  spawnError?: string;
  /**
   * This read could NOT be read — never an answer (steady-console phase 2).
   * Stamped on the FINAL result by `run()` and `runOutsidePool()`, after the
   * retry a read script gets; read it through `unreadableOf` or `engineRead`.
   */
  unreadable?: Unreadable;
};

/**
 * Why a read could not be read — the five ways a script can fail to answer:
 * it was cut at its ceiling, died on a signal, exited in the signal range
 * (bash's 128 + n for a child that died), exited 70 (`EX_SOFTWARE`, the one
 * code the scripts use for "could not run"), or never started at all.
 *
 * A sixth, `no-answer`, is never the wrapper's: a READER names it (steady-console
 * phase 3) for a read that finished without anything its mode can mean — exit 0
 * with nothing where the mode always says something (a boot prompt, a QA
 * verdict, a gate verdict), or a non-zero exit that said nothing at all. The
 * wrapper cannot know a mode's grammar; `noAnswer` is the reader's door.
 */
export type UnreadableWhy = 'timeout' | 'signal' | 'crash-exit' | 'unrun' | 'spawn-failed' | 'no-answer';

/** A read that could not be read, with everything a caller or a halt may say about it. */
export type Unreadable = {
  why: UnreadableWhy;
  /** The exit code — `null` when there was none (a timeout, a signal, a spawn that never started). */
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** The last 2,048 characters of stderr, else of stdout — empty when the script said nothing at all. */
  stderrTail: string;
  ms: number;
  /** How many times it was tried: a read script's unreadable read is tried twice. */
  attempts: 1 | 2;
  script: string;
  /** The first argument after the slug (`--memory-block`, `claim`), or `''`. */
  mode: string;
};

/** One engine read, as a caller must take it: an answer, or the fact that there was none. */
export type EngineRead = { kind: 'ok'; result: EngineResult } | { kind: 'unreadable'; unreadable: Unreadable };

/** `EX_SOFTWARE` — the scripts' one exit code for "this could not run" (`validate.sh`, `_load_phase_index`). */
export const EX_SOFTWARE = 70;

/** How much of what a dead read said rides an `Unreadable` and its log line. */
const UNREADABLE_TAIL = 2048;

function unreadableWhy(result: EngineResult): UnreadableWhy | null {
  if (result.timedOut) return 'timeout';
  if (result.spawnError !== undefined) return 'spawn-failed';
  if (result.signal) return 'signal';
  if (result.code >= 128) return 'crash-exit';
  if (result.code === EX_SOFTWARE) return 'unrun';
  return null;
}

/**
 * Classify one attempt. A non-zero exit that carries the engine's own words —
 * `ERROR: …`, a `LINT FAIL`, a closed gate, `--closed`'s `open` — is an ANSWER
 * and classifies as nothing. A mode whose empty, exit-0 output is impossible (a
 * boot prompt, a QA verdict) is its reader's to call unreadable.
 */
function classifyAttempt(result: EngineResult, script: string, args: readonly string[], attempts: 1 | 2): Unreadable | null {
  const why = unreadableWhy(result);
  if (!why) return null;
  const said = (result.stderr.trim() ? result.stderr : result.stdout).trim() || (result.spawnError ?? '');
  return {
    why,
    code: why === 'timeout' || why === 'signal' || why === 'spawn-failed' ? null : result.code,
    signal: result.signal ?? null,
    timedOut: result.timedOut,
    stderrTail: said.length > UNREADABLE_TAIL ? said.slice(-UNREADABLE_TAIL) : said,
    ms: result.ms,
    attempts,
    script,
    mode: args[1] ?? '',
  };
}

/**
 * Whether this result could not be read: its stamp when `run()` stamped one,
 * else the same rule applied to the result alone (a reader handed a result
 * some other path built). Non-null exactly for a timeout, a signal, an exit of
 * 128 or above, exit 70 and a spawn that never started.
 */
export function unreadableOf(result: EngineResult): Unreadable | null {
  return result.unreadable ?? classifyAttempt(result, '', [], 1);
}

/** The one shape a caller reads: `ok` with the result, or `unreadable` with why. */
export function engineRead(result: EngineResult): EngineRead {
  const unreadable = unreadableOf(result);
  return unreadable ? { kind: 'unreadable', unreadable } : { kind: 'ok', result };
}

/**
 * One sentence for a person: what was read, how it failed, whether it was
 * tried twice, and the last thing it said —
 * `phase-graph.sh --memory-block died with exit 139, twice, with no output`.
 */
export function describeUnreadable(u: Unreadable): string {
  const what = [u.script, u.mode].filter(Boolean).join(' ') || 'the engine';
  const how = u.why === 'timeout' ? `timed out after ${Math.round(u.ms / 1000)} s`
    : u.why === 'signal' ? `died on ${u.signal ?? 'a signal'}`
      : u.why === 'crash-exit' ? `died with exit ${u.code}`
        : u.why === 'unrun' ? `could not run (exit ${u.code})`
          : u.why === 'no-answer' ? `gave no answer (exit ${u.code})`
            : 'could not be started';
  const lastLine = u.stderrTail.split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? '';
  return `${what} ${how}${u.attempts === 2 ? ', twice' : ''}${lastLine ? ` — ${lastLine.slice(0, 300)}` : ', with no output'}`;
}

/**
 * A read that FINISHED with nothing its mode can mean — exit 0 and blank where
 * the mode always says something, a word outside the mode's grammar, or a
 * non-zero exit that said nothing (steady-console phase 3). The reader names
 * the mode, because the wrapper cannot know its grammar; the wrapper never
 * retries such a read, so it was tried once.
 */
export function noAnswer(result: EngineResult, script: string, mode: string): Unreadable {
  const said = (result.stderr.trim() ? result.stderr : result.stdout).trim();
  return {
    why: 'no-answer',
    code: result.code,
    signal: result.signal ?? null,
    timedOut: false,
    stderrTail: said.length > UNREADABLE_TAIL ? said.slice(-UNREADABLE_TAIL) : said,
    ms: result.ms,
    attempts: 1,
    script,
    mode,
  };
}

/**
 * A read whose CALL threw. `run` never throws (every failure is a result), but
 * a caller that guards the call anyway takes the throw as what it is: a read
 * nobody answered, never an answer (steady-console phase 3).
 */
export function thrownUnreadable(error: unknown, script: string, mode: string): Unreadable {
  const said = String((error as Error)?.message ?? error ?? '').trim();
  return {
    why: 'spawn-failed',
    code: null,
    signal: null,
    timedOut: false,
    stderrTail: said.length > UNREADABLE_TAIL ? said.slice(-UNREADABLE_TAIL) : said,
    ms: 0,
    attempts: 1,
    script,
    mode,
  };
}

export type EngineOptions = {
  scriptsDir: string;
  root: string;
  /**
   * The MCP servers this console has registered, for F15.
   *
   * The engine cannot read the registry — it is a JSON file under the
   * instance's state dir and the scripts target bash 3.2 — so it is TOLD, via
   * `PE_MCP_SERVERS`. Absent (not empty: absent) means "no console here" and
   * disables the check, which is what a bare skill install gets.
   *
   * It joins the cache key because it changes the answer: a plan that lints
   * clean against one registry warns against another.
   */
  mcpServers?: string[];
  /**
   * The console's RUN-LEVEL default MCP policy, for F15 — the same "told, not
   * asked" arrangement as `mcpServers`, and for the same reason.
   *
   * F15 warns that a plan names a server this machine has not registered, and
   * it names the CONSEQUENCE. The consequence depends on the policy, and the
   * policy has three levels: the phase's bullet, the plan's §Session budget
   * line, then the run's setting. bash can read the first two out of the plan
   * in front of it and has no way at all to know the third — so a console set
   * to `require` against a plan that says nothing was told "phases will run
   * without them and report it", while what would actually happen is every
   * phase parking at boarding. A lint that describes behaviour the console does
   * not have is worse than no lint.
   *
   * Absent means "no console here" and the script falls back to its own
   * default, exactly as `PE_MCP_SERVERS` absent turns F15 off: `validate.sh`
   * run by hand has no console default to state, and inventing one would be the
   * same lie in the other direction.
   *
   * It joins the cache key for the same reason `mcpServers` does — it changes
   * the answer.
   */
  mcpPolicy?: McpPolicy;
  /**
   * The credential ids this console currently HOLDS and the account ids it has
   * REGISTERED, for the F15 family's other two advisories (phase 11, ZTD-4 /
   * ACT-9): a plan naming a credential nobody holds, or an account nobody
   * registered, is told so at plan time and still lints `OK`. The same "told,
   * not asked" arrangement as `mcpServers` — bash cannot probe `gh` on every
   * lint and must not read the registry — and the same absent/empty rule:
   * absent turns the check off (`validate.sh` by hand), set-but-empty is a
   * real answer (a console holding nothing warns on everything named). Both
   * join the cache key: they change the answer.
   */
  credentials?: string[];
  /**
   * The skills this console's unattended sessions load, for F47 and the
   * boot prompt's Skill-tool line (measured-console phase 11): `PE_SKILLS`'
   * words — `plugin:name`, a trailing `!` on one marked
   * `disable-model-invocation`. Told, not asked, the `mcpServers` way: absent
   * (a bare install, or `autopilotLoads: operator-config`, whose set the
   * console does not own) leaves names as written and F47 off; it is not in
   * the cache key, because it is passed only where nothing is cached.
   */
  skills?: string[];
  /**
   * The plugins this console's config dir installed, by NAME (the id before
   * `@`), for F47's qualified-name reading (steady-console phase 31, N-17):
   * `PE_SKILL_PLUGINS` — a `plugin:skill` whose plugin is here is `ok`. Told,
   * not asked, the `skills` way: absent leaves F47's old verdict for a
   * qualified name, and it is not in the cache key, because it is passed only
   * where nothing is cached.
   */
  skillPlugins?: string[];
  /**
   * The workflow timeouts this console has learned, for F36
   * `wait-window-short` (control-tower phase 14, #40): `<ref>=<minutes>` per
   * `gh:…#run/<id>` ref it asked GitHub about (`watch-refs.ts`, once per run
   * id). Told, not asked — bash 3.2 does not call GitHub on every lint — and
   * the same absent/empty rule as `mcpServers`: absent turns the advisory off,
   * set-but-empty is an answer (a console that knows no timeout). It joins the
   * cache key, because it changes the answer.
   */
  waitTimeouts?: string[];
  accounts?: string[];
};

// Every engine read but one answers in a fraction of a second — the board, a
// boot prompt, a gate. This is their ceiling, and it is generous for them.
export const ENGINE_TIMEOUT_MS = 45_000;

/**
 * The ceiling for the two reads that walk the WHOLE plan.
 *
 * `validate.sh` re-enters `phase-graph.sh` once per phase, so its cost grows
 * with the graph rather than sitting flat like every other read: ~23 s on a
 * 72-phase plan on an idle laptop, and past 45 s whenever the console is busy.
 * Under the old shared ceiling those reads answered `timedOut` — benign by
 * itself, since a timeout is never a failure, but it meant the `plan-health`
 * decision was never actually evaluated for exactly the plans big enough to
 * need it. A ceiling should bound a hang, not the work.
 *
 * 180 s since control-tower phase 55 (#44): `validate.sh` measured 79.8 s on a
 * 72-phase plan idle and 136 s under load, so 120 s still killed a lint that
 * would have succeeded — and a killed lint is re-run on the next cold read, for
 * ever. The lint is off the page's render path, so a long ceiling holds nobody.
 */
export const LINT_TIMEOUT_MS = 180_000;

/** The two ceilings as `timeoutFor` reads them — a test narrows them (`setEngineTimeouts`). */
let ceilings = { board: ENGINE_TIMEOUT_MS, lint: LINT_TIMEOUT_MS };

/**
 * Test seam: narrow the ceilings so a suite can time a read out without waiting
 * 45 s for it. `null` restores the shipped values. Returns the previous ones.
 */
export function setEngineTimeouts(next: Partial<typeof ceilings> | null): typeof ceilings {
  const previous = ceilings;
  ceilings = next ? { ...ceilings, ...next } : { board: ENGINE_TIMEOUT_MS, lint: LINT_TIMEOUT_MS };
  return previous;
}

/**
 * Which ceiling a given engine call gets — per verb, not one constant. `validate.sh`
 * is a lint whatever its arguments; `phase-graph.sh` is one only under `--lint`.
 */
/**
 * `phase-lock.sh mirror`'s ceiling (control-tower phase 63, #85): the console's
 * lock commit runs off every turn, may wait out the docs root's critical
 * section (30 s) and then commits through that repository's own hooks — on the
 * hub monorepo those alone ran to minutes. Nothing waits on it, so a board
 * read's 45 s would only cut a commit off half-way.
 */
export const MIRROR_TIMEOUT_MS = 180_000;

export function timeoutFor(script: string, args: readonly string[]): number {
  if (script === 'phase-lock.sh' && args[1] === 'mirror') return Math.max(ceilings.board, MIRROR_TIMEOUT_MS);
  return script === 'validate.sh' || args.includes('--lint') ? ceilings.lint : ceilings.board;
}

/**
 * The machine's one-minute load per CPU — the probe the ceiling scales by
 * (N-54). `availableParallelism()` is `cpus().length` without reading every
 * CPU's times on each spawn. A test replaces it (`setEngineLoadProbe`).
 */
const defaultLoadProbe = (): number => loadavg()[0] / Math.max(1, availableParallelism());
let loadProbe: () => number = defaultLoadProbe;

/** Test seam: the load per CPU the ceiling scales by; `null` restores the machine's. Returns the previous probe. */
export function setEngineLoadProbe(probe: (() => number) | null): () => number {
  const previous = loadProbe;
  loadProbe = probe ?? defaultLoadProbe;
  return previous;
}

/**
 * `min(2, max(1, load per CPU))` — 1 on a machine with a CPU to spare, 2 at
 * twice its CPUs' worth of load and above (N-54: pe-hub's boot read 29 engine
 * calls killed at their 45 s ceiling with the pool at 8 active, 11 queued).
 */
export function engineLoadFactor(): number {
  const perCpu = loadProbe();
  return Math.min(2, Math.max(1, Number.isFinite(perCpu) ? perCpu : 1));
}

/**
 * The ceiling one attempt actually runs under: `timeoutFor` times the load
 * factor, read when the script STARTS — so a retry is held to the load at its
 * own start, never to the minute that killed the first attempt.
 */
export function ceilingFor(script: string, args: readonly string[]): number {
  return Math.round(timeoutFor(script, args) * engineLoadFactor());
}

/**
 * The scripts whose reads are retried: they only read, so a second run is free.
 * A write — `phase-lock.sh`, `amend-plan.sh`, `repair-artefacts.sh`, the
 * `writes.ts` verbs — is classified and logged but never run twice, because a
 * write that died may already have written.
 */
export const ENGINE_READ_SCRIPTS: ReadonlySet<string> = new Set(['phase-graph.sh', 'validate.sh', 'next-phase-prompt.sh']);

/** How long a read script's unreadable read waits before its one retry. */
export const ENGINE_RETRY_BACKOFF_MS = 2_000;
let retryBackoffMs = ENGINE_RETRY_BACKOFF_MS;

/** Test seam: the retry's back-off; `null` restores the shipped one. Returns the previous value. */
export function setEngineRetryBackoff(ms: number | null): number {
  const previous = retryBackoffMs;
  retryBackoffMs = ms ?? ENGINE_RETRY_BACKOFF_MS;
  return previous;
}

const MAX_CONCURRENT = 8;

/**
 * Page reads hold at most this many of the `MAX_CONCURRENT` slots (steady-console
 * phase 6, N-59). The hub's plan page waited 53 s on board reads, a cold start
 * made 2 x 213 engine calls, and the runner's own reads queued behind page
 * reads. A runner read is the drive loop deciding what to run: it never waits
 * behind a page that is painting — it takes the next free slot ahead of every
 * queued page read, and the two slots page reads may not hold keep one free for it.
 */
export const PAGE_ENGINE_SLOTS = 6;

/** Who is asking: `page` (the default — the service's reads, converge's, the healer's) or `runner` (`Runner.engine` / `Runner.script`). */
export type EngineClass = 'page' | 'runner';

let active = 0;
let activePage = 0;
const pageQueue: (() => void)[] = [];
const runnerQueue: (() => void)[] = [];

/**
 * The pool right now: reads holding a slot, reads queued behind them, and the
 * slot count — and each class's own figures (N-59). What a page says while its
 * own read waits (#44) — "computing the board (N queued)" is the difference
 * between a slow console and a dead one.
 */
export function engineQueue(): {
  active: number; queued: number; max: number;
  page: { active: number; queued: number; max: number };
  runner: { active: number; queued: number };
} {
  return {
    active, queued: pageQueue.length + runnerQueue.length, max: MAX_CONCURRENT,
    page: { active: activePage, queued: pageQueue.length, max: PAGE_ENGINE_SLOTS },
    runner: { active: active - activePage, queued: runnerQueue.length },
  };
}

function acquire(cls: EngineClass): Promise<void> {
  if (cls === 'runner') {
    if (active < MAX_CONCURRENT) { active++; return Promise.resolve(); }
    return new Promise((go) => runnerQueue.push(() => { active++; go(); }));
  }
  // A page read never jumps a queued runner read; a runner read queues only when the pool is full.
  if (active < MAX_CONCURRENT && activePage < PAGE_ENGINE_SLOTS && runnerQueue.length === 0) {
    active++; activePage++;
    return Promise.resolve();
  }
  return new Promise((go) => pageQueue.push(() => { active++; activePage++; go(); }));
}

/**
 * Un-keyed READS still waiting for a slot, by everything that decides their
 * answer — so an identical read asked meanwhile shares the one subprocess
 * (N-54: a cold console asked the same `--qa-mode` of every plan many times
 * over). A read leaves this map the moment it holds a slot: one that has
 * STARTED is never joined, so no caller is answered from before it asked —
 * the runner's no-cache rule (`runner.ts` `engine()`) holds.
 */
const queuedReads = new Map<string, Promise<EngineResult>>();

/** JSON with every object's keys sorted — two option bags built in different orders are one read. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/** What makes two un-keyed reads the same read: script, arguments, the options (root among them) and the extra env. */
function readIdentity(opts: EngineOptions, script: string, args: readonly string[], extra?: EngineExtra): string {
  // The CLASS is part of it (N-59): a runner read joining a page read that waits
  // for a slot would put the runner back behind the page queue.
  return canonical({ script, args, opts, env: extra?.env ?? null, class: extra?.class ?? 'page' });
}

/** A freed slot: to the oldest queued runner read; else to the oldest queued page read, while fewer than `PAGE_ENGINE_SLOTS` page reads hold slots. */
function release(cls: EngineClass): void {
  active--;
  if (cls === 'page') activePage--;
  while (active < MAX_CONCURRENT) {
    const next = runnerQueue.shift() ?? (activePage < PAGE_ENGINE_SLOTS ? pageQueue.shift() : undefined);
    if (!next) break;
    next();
  }
}

/**
 * Console-vocabulary variables an engine subprocess must never INHERIT.
 *
 * `PE_*` and `PHASE_*` are the words the scripts themselves speak, so whatever
 * launched the console gets a vote on the engine's answers the moment they are
 * spread through: a `PE_MCP_SERVERS` inherited from a runner's shell decides
 * F15 for a plan that never asked, and an inherited `PHASE_EXEC_GATES=1` turns
 * the runner's deliberate, audited opt-in into the default — `--gate-status`
 * would EXECUTE a plan's `cmd` gate on an ordinary display read.
 *
 * The list is a PREFIX rule rather than the four names known to matter today,
 * because the failure is silent and the next `PE_` variable to be added would
 * inherit the bug for free. Anything the engine legitimately needs is passed
 * deliberately, below or through `extra.env`; the opt-in still works because it
 * is applied AFTER this filter, which is the whole point of the distinction.
 *
 * `CLAUDE_CODE_SESSION_ID` rides along for the same reason: the console's own
 * session is never the session a script it shells should claim to be.
 */
const NEVER_INHERIT = /^(?:PE_|PHASE_)/;
const NEVER_INHERIT_EXACT = new Set(['CLAUDE_CODE_SESSION_ID']);

/**
 * The environment an engine script runs in — built by denial, then by
 * deliberate statement. Exported so a test can assert the absence directly
 * rather than by inference from a subprocess's behaviour.
 */
export function scriptEnv(
  opts: EngineOptions,
  extra?: { env?: Record<string, string> },
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (NEVER_INHERIT.test(name) || NEVER_INHERIT_EXACT.has(name)) continue;
    env[name] = value;
  }
  env.DOCS_ROOT = opts.root;
  env.NO_COLOR = '1';
  env.TERM = 'dumb';
  // Set-but-empty is a real answer (a console with nothing registered); absent
  // turns F15 off entirely. So this is assigned conditionally rather than
  // defaulted to '' — and after the filter above, `absent` now genuinely means
  // "this console said nothing", not "something upstream did".
  if (opts.mcpServers) env.PE_MCP_SERVERS = opts.mcpServers.join(' ');
  // A DELIBERATE STATEMENT, like the line above it — never an inheritance. The
  // filter at the top of this function denies every `PE_*` the console happened
  // to be started with, which is what makes an assignment here mean "this
  // console said so" rather than "something upstream did".
  if (opts.mcpPolicy) env.PE_MCP_POLICY = opts.mcpPolicy;
  // The credentials held and the accounts registered — the F15 family's other
  // two inputs, stated the same way (phase 11).
  if (opts.credentials) env.PE_CREDENTIALS = opts.credentials.join(' ');
  if (opts.accounts) env.PE_ACCOUNTS = opts.accounts.join(' ');
  // The skills the console's sessions load (measured-console phase 11), the same way.
  if (opts.skills) env.PE_SKILLS = opts.skills.join(' ');
  // …and the plugins its config dir installed, for F47's qualified-name
  // reading (steady-console phase 31, N-17) — stated the same way.
  if (opts.skillPlugins) env.PE_SKILL_PLUGINS = opts.skillPlugins.join(' ');
  // The workflow timeouts F36 holds a `Waits on:` max to (phase 14), stated
  // the same way: after the denial, so an inherited one never answers.
  if (opts.waitTimeouts) env.PE_WAIT_TIMEOUTS = opts.waitTimeouts.join(' ');
  // AFTER the denial filter, and for the same reason the four lines above are
  // assignments rather than inheritances: the filter denies every `PE_*` this
  // console happened to be STARTED with, and two of these begin `PE_`. Stating
  // them here is what makes them mean "this console said so". The cache key is
  // built in `run()` from script, slug, revision, args and root — never from
  // the env — so a span cannot turn every engine call into a cache miss.
  //
  // And a locale, when nothing above named one (steady-console phase 2, #509):
  // `withVettedShell` adds `LANG=C` to an environment holding neither `LANG`
  // nor `LC_ALL`, and hands its `PATH` on untouched. The engine's per-call
  // `LC_ALL=C` wrappers stay (#410 needs them); with a locale named, their
  // restore can no longer reach CoreFoundation in any bash.
  return withVettedShell({ ...env, ...(extra?.env ?? {}), ...envCarrier() });
}

/* ------------------------------------------------------------------ *
 * The result cache — single-flight, bounded by age and by size
 * ------------------------------------------------------------------ */

/**
 * The cache holds the **promise**, not the result, and that is what makes it a
 * single-flight.
 *
 * Ten browsers opening one uncached plan at the same moment used to miss the
 * cache ten times, because the entry was only written once the first run had
 * FINISHED: every one of them looked, saw nothing, and spawned its own
 * `phase-graph.sh`. Storing the in-flight promise the moment the run starts
 * collapses that to one process the other nine await. The semaphore above
 * bounded the damage at eight concurrent; it never removed the duplicate work.
 *
 * A REJECTED promise is evicted rather than kept. `run` resolves for every
 * outcome the engine itself can produce — a non-zero exit is a result, not a
 * throw — so a rejection here is something structural, and caching it would
 * make one bad moment permanent for the whole of that plan's revision.
 *
 * So is an UNREADABLE one, the moment it resolves (#497): a read that timed out
 * or died is not this revision's answer, and keeping it ten minutes made the
 * service's 60-second retry re-read the same dead result for ten.
 */
type CacheEntry = {
  /** When the entry was created — the age half of eviction. */
  at: number;
  /** Bytes of stdout+stderr, once known. An in-flight entry counts as 0. */
  bytes: number;
  promise: Promise<EngineResult>;
};

/**
 * Eviction limits.
 *
 * One entry can hold up to `maxBuffer` (8 MB) of stdout, and before this the
 * map was only ever emptied by an explicit `invalidate()`: a console left open
 * for a week accumulated an entry per (script, slug, revision, args) tuple it
 * had ever been asked for, and nothing dropped a plan nobody had looked at
 * since Tuesday. Both bounds are needed — a size cap alone keeps a stale answer
 * for a plan whose revision never moves, and an age cap alone cannot stop a
 * hundred 8 MB lints that all arrive inside the TTL.
 */
export type EngineCacheLimits = { ttlMs: number; maxBytes: number; maxEntries: number };

const DEFAULT_LIMITS: EngineCacheLimits = {
  // Comfortably longer than one page's own request wave, and far shorter than
  // the "open for a week" case. A plan whose files change is invalidated by
  // revision long before this matters; the TTL is for the ones that do not.
  ttlMs: 10 * 60_000,
  // 8 MB is one entry's ceiling, so this is "a few of the worst case" rather
  // than a count of plans.
  maxBytes: 48 * 1024 * 1024,
  maxEntries: 512,
};

let limits: EngineCacheLimits = { ...DEFAULT_LIMITS };

/**
 * Test seam: narrow the limits so a suite can overfill the cache without
 * producing 48 MB of engine output. Returns the previous limits, to restore.
 */
export function setEngineCacheLimits(next: Partial<EngineCacheLimits> | null): EngineCacheLimits {
  const previous = limits;
  limits = next ? { ...limits, ...next } : { ...DEFAULT_LIMITS };
  return previous;
}

/** Insertion-ordered, which is what makes the sweep below oldest-first. */
const cache = new Map<string, CacheEntry>();
let cachedBytes = 0;

function drop(key: string): void {
  const entry = cache.get(key);
  if (!entry) return;
  cachedBytes -= entry.bytes;
  cache.delete(key);
}

/** Evict by AGE first, then by size and by count — oldest insertion first. */
function evict(now: number): void {
  for (const [key, entry] of [...cache]) {
    if (now - entry.at >= limits.ttlMs) drop(key);
  }
  // `cache.keys()` yields in insertion order and an entry is never re-inserted
  // on a hit, so the head of the map is always the oldest thing in it.
  while (cache.size > limits.maxEntries || cachedBytes > limits.maxBytes) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    drop(oldest.value);
  }
}

/** What the cache is holding right now — for the eviction test. */
export function engineCacheStats(): { entries: number; bytes: number; limits: EngineCacheLimits } {
  return { entries: cache.size, bytes: cachedBytes, limits: { ...limits } };
}

/**
 * Drop cached answers: every one, a plan's, or — with `script` — only that
 * script's for that plan (steady-console phase 4, #487: a red `validate.sh`
 * the service asks again with no file changed must not be answered from here
 * under the same revision).
 */
export function invalidate(slug?: string, script?: string): void {
  if (!slug) { cache.clear(); cachedBytes = 0; return; }
  for (const key of [...cache.keys()]) {
    if (script ? key.startsWith(`${script}\u0000${slug}\u0000`) : key.includes(`\u0000${slug}\u0000`)) drop(key);
  }
}

/** `run`'s fifth argument: extra environment, and which class of the pool the read belongs to (N-59). */
export interface EngineExtra {
  env?: Record<string, string>;
  class?: EngineClass;
  /**
   * `false`: a read KILLED AT ITS LIMIT is not tried again at once
   * (steady-console phase 48, #685). A crash still is — it says nothing about
   * the machine — but a run the clock cut on a busy machine is cut by the same
   * clock two seconds later: the post-finish lint measured four 6-minute runs,
   * two a chain, and held a verified phase for all four. The caller decides
   * when asking again could answer.
   */
  retryTimeout?: boolean;
}

export async function run(
  opts: EngineOptions,
  script: string,
  args: string[],
  cacheKey?: { slug: string; revision: number },
  extra?: EngineExtra,
): Promise<EngineResult> {
  if (args.includes('--git')) throw new Error('refusing to run a script with --git');

  // An env-bearing run (e.g. the runner's PHASE_EXEC_GATES=1 gate check) never
  // shares the cache with plain runs — the answer can legitimately differ.
  const key = cacheKey && !extra?.env
    // The registry joins the key because it changes the answer: a plan that
    // lints clean against one set of registered servers warns against another.
    ? `${script}\u0000${cacheKey.slug}\u0000${cacheKey.revision}\u0000${args.join(' ')}`
      + (opts.mcpServers ? `\u0000mcp:${[...opts.mcpServers].sort().join(',')}` : '')
      + (opts.mcpPolicy ? `\u0000mcppolicy:${opts.mcpPolicy}` : '')
      + (opts.credentials ? `\u0000cred:${[...opts.credentials].sort().join(',')}` : '')
      + (opts.accounts ? `\u0000acct:${[...opts.accounts].sort().join(',')}` : '')
      + (opts.waitTimeouts ? `\u0000wt:${[...opts.waitTimeouts].sort().join(',')}` : '')
      // The ROOT joins the key for the same reason the registry does: it changes the
      // answer. `<slug>` at `<revision>` under one source directory is a different plan
      // from the same name under another, and `invalidate(slug)` cannot help — nothing
      // about the plan changed, only which tree is being asked about. Appended AFTER the
      // args so `invalidate`'s `\u0000<slug>\u0000` match still holds.
      + `\u0000root:${opts.root}`
    : null;
  const now = Date.now();
  if (key) {
    const hit = cache.get(key);
    // The in-flight promise IS the hit. Everything else about this function is
    // unchanged; what moved is the moment the entry appears.
    //
    // A hit is checked for age on its own rather than by sweeping the map: a
    // warm console serves these constantly, and a full sweep per read would put
    // the eviction cost on the path this whole change exists to make cheap.
    // The sweep runs on INSERT, which is the only moment the map can grow.
    if (hit && now - hit.at < limits.ttlMs) return hit.promise;
    if (hit) drop(key);
  }

  // An un-keyed READ identical to one still waiting for a slot shares it (N-54).
  const identity = !key && ENGINE_READ_SCRIPTS.has(script) ? readIdentity(opts, script, args, extra) : null;
  if (identity) {
    const waiting = queuedReads.get(identity);
    if (waiting) return waiting;
  }
  let started = false;
  const promise: Promise<EngineResult> = attempted(opts, script, args, extra, () => {
    // Holding a slot: from here this read is running, and nothing joins it.
    started = true;
    if (identity && queuedReads.get(identity) === promise) queuedReads.delete(identity);
  });
  if (identity && !started) {
    queuedReads.set(identity, promise);
    // A read that settles without ever holding a slot (it cannot today) must not linger.
    void promise.finally(() => { if (queuedReads.get(identity) === promise) queuedReads.delete(identity); });
  }
  if (key) {
    const entry: CacheEntry = { at: now, bytes: 0, promise };
    cache.set(key, entry);
    evict(now);
    promise.then(
      (result) => {
        // Only account for the entry that is still ours: an `invalidate()` (or
        // an eviction) between the spawn and the resolve has already subtracted
        // this entry's bytes, and adding to `cachedBytes` afterwards would leak
        // the counter upward until the cache evicted itself empty.
        if (cache.get(key) !== entry) return;
        // Unreadable is never this revision's answer (#497): out at once.
        if (result.unreadable) { drop(key); return; }
        entry.bytes = Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr);
        cachedBytes += entry.bytes;
        evict(Date.now());
      },
      () => { if (cache.get(key) === entry) drop(key); },
    );
  }
  return promise;
}

/**
 * One read, to its final result: an attempt, and — when it could not be read
 * and the script only reads — one more, `ENGINE_RETRY_BACKOFF_MS` later,
 * through the pool again and under the ceiling of its own start. #509's "retry
 * at least twice" is answered by the vetted bash making the second death
 * impossible, not by a third attempt.
 */
async function attempted(
  opts: EngineOptions,
  script: string,
  args: string[],
  extra: EngineExtra | undefined,
  onStart: () => void,
): Promise<EngineResult> {
  const first = await spawn(opts, script, args, extra, onStart);
  const died = classifyAttempt(first, script, args, 1);
  if (!died) return first;
  const retrying = ENGINE_READ_SCRIPTS.has(script) && !(died.why === 'timeout' && extra?.retryTimeout === false);
  noteDied(died, args, 1, retrying);
  if (!retrying) return { ...first, unreadable: died };
  await new Promise((resolve) => setTimeout(resolve, retryBackoffMs));
  // The retry keeps the read's class (N-59).
  const second = await spawn(opts, script, args, extra);
  const diedAgain = classifyAttempt(second, script, args, 2);
  if (!diedAgain) return second;
  noteDied(diedAgain, args, 2, false);
  return { ...second, unreadable: diedAgain };
}

/**
 * `engine.died` — one warn line per attempt that could not be read, with no
 * debug switch needed (#473: every such death used to be a debug line, so no
 * log on any console showed one exit 139).
 */
function noteDied(u: Unreadable, args: readonly string[], attempt: 1 | 2, retrying: boolean): void {
  log.warn('engine.died', {
    script: u.script, mode: u.mode, slug: args[0] ?? null, why: u.why, code: u.code, signal: u.signal,
    ms: u.ms, attempt, retrying, stderrTail: u.stderrTail,
  });
}

/** How many reads the pool has seated since the process started — each read's `PE_ENGINE_SEAT`. */
let seated = 0;

/** One engine subprocess, from `acquire()` to `release()`; `onStart` once it holds its slot. */
async function spawn(
  opts: EngineOptions,
  script: string,
  args: string[],
  extra?: EngineExtra,
  onStart?: () => void,
): Promise<EngineResult> {
  const cls = extra?.class ?? 'page';
  await acquire(cls);
  try {
    onStart?.();
    seated += 1;
    return await spawnUnpooled(opts, script, args, extra, { cls, seat: seated });
  } finally {
    release(cls);
  }
}

/**
 * One engine subprocess that does NOT queue behind the pool — for a lane's
 * lease keepalive alone (control-tower phase 56, #77).
 *
 * The pool is eight slots, and plan-page reads saturate it: a refresh queued
 * behind them could spend its whole cadence waiting for a slot while the lease
 * it exists to extend ran down. A refresh is one short `phase-lock.sh claim`
 * per live lane every ten minutes, so it cannot starve the pool by running
 * beside it — and it never reads the cache: a claim is a write.
 */
export async function runOutsidePool(
  opts: EngineOptions,
  script: string,
  args: string[],
): Promise<EngineResult> {
  if (args.includes('--git')) throw new Error('refusing to run a script with --git');
  const result = await spawnUnpooled(opts, script, args);
  // A claim is a WRITE: classified and logged, never run twice.
  const died = classifyAttempt(result, script, args, 1);
  if (!died) return result;
  noteDied(died, args, 1, false);
  return { ...result, unreadable: died };
}

/** The subprocess itself, and how its end reads. Callers decide about the pool. */
async function spawnUnpooled(
  opts: EngineOptions,
  script: string,
  args: string[],
  extra?: { env?: Record<string, string> },
  pooled?: { cls: EngineClass; seat: number },
): Promise<EngineResult> {
  // The vetted bash by path, never `bash` through PATH (#509, N-53).
  const run = await shell(vettedBash(), [join(opts.scriptsDir, script), ...args], {
    channel: 'engine',
    intent: script,
    // The ceiling at THIS start, scaled by the machine's load (N-54).
    timeout: ceilingFor(script, args),
    cwd: opts.root,
    // `scriptEnv` has already applied the denial filter; the seam's trace
    // carrier is spread AFTER it, so the four ids reach the script even
    // though two of them begin `PE_`. The cache key is computed in `run()`
    // and is untouched by any of this.
    // …and how the pool seated the read (steady-console phase 44, #667) — its
    // class and its place in the order the pool granted slots — stated like
    // every `PE_*` of `scriptEnv` and never inherited. What the pool did, said
    // by the read itself: a replay counts page reads by the class, never by
    // what a tag looks like, and reads the pool's order from the seat, never
    // from which subprocess a loaded machine started first.
    env: {
      ...scriptEnv(opts, extra),
      ...(pooled ? { PE_ENGINE_CLASS: pooled.cls, PE_ENGINE_SEAT: String(pooled.seat) } : {}),
    } as NodeJS.ProcessEnv,
    // `head`: every reader below parses this output line by line.
    capture: { keep: 8 * 1024 * 1024, mode: 'head' },
    // A non-zero exit is how the engine says `LINT FAIL`, `--closed`, or
    // "this gate is blocked". Every one of them is read as a value.
    expectFailure: true,
  });
  // An overflow is NOT a timeout, and the difference decides the verdict: a
  // killed-at-45 s run proves nothing, while a run that overran 8 MB of
  // output proves there was a great deal to report. Reporting the second as
  // the first turned the loudest possible lint failure into `ok: true`.
  // Under the seam the two are separate facts rather than one `killed` flag
  // that had to be disambiguated by an error code string.
  const code = run.code ?? 1;
  // A process that never started is not an exit 1 (#473): the seam's error is
  // kept, and `unreadable` reads it as `spawn-failed`.
  const neverStarted = !run.timedOut && run.code === null && run.signal === null && run.error !== undefined;
  return {
    code,
    stdout: run.stdout,
    stderr: run.stderr,
    ms: run.ms,
    timedOut: run.timedOut,
    signal: run.signal,
    // A timeout is excluded by name: `shell` reports one as `code: null`
    // with the signal IT sent, so without this every timed-out read would
    // also read as a crash and the two facts would collapse back into one.
    crashed: !run.timedOut && (neverStarted || run.signal != null || code >= 128),
    overflow: run.truncatedBytes > 0,
    ...(neverStarted ? { spawnError: run.error?.message ?? 'the engine could not be started' } : {}),
  };
}

/* ------------------------------------------------------------------ *
 * Typed readings of the machine modes
 * ------------------------------------------------------------------ */

/**
 * The five board buckets `phase-graph.sh --memory-block` emits, as a type.
 * Members come from `shared/status-vocab.js`'s `BOARD_BUCKETS`, which is the
 * one place they are written down; the parser below accepts exactly these.
 */
export type PhaseState = (typeof BOARD_BUCKETS)[number];

export type Board = {
  /** False when the plan has no parsable `## Phase graph` — a document, not a plan. */
  phased: boolean;
  error?: string;
  /** The read hit its ceiling: `error` says so, and nothing else here is an answer. */
  timedOut?: boolean;
  /**
   * The read could not be read — of any `why`, a timeout included; `error` is
   * `describeUnreadable`'s sentence. Nothing else on such a board is an answer:
   * its empty buckets are the absence of a board, never an empty plan.
   */
  unreadable?: Unreadable;
  /**
   * Set only where a page is served the LAST GOOD board because this read timed
   * out (#44): when that good read landed, and how old it was when served.
   * Every other field is that read's answer, not the current revision's.
   */
  stale?: { at: number; ageMs: number };
  states: Record<number, PhaseState>;
  done: number[];
  inProgress: number[];
  stuck: number[];
  ready: number[];
  waiting: number[];
  /**
   * Per waiting phase, the dependencies that are NOT yet satisfied. The board's
   * five buckets say a phase waits; this says on what — the difference between
   * "waiting on work that is about to happen" and "waiting for ever".
   */
  blockedBy: Record<number, number[]>;
  /**
   * Per BLOCKING phase, the QA verdict that is holding it back (`fail`,
   * `pending`, `none`, …). Keyed by the phase whose verdict is the problem, not
   * by the phase it blocks — a single failed verdict usually holds several.
   */
  qa: Record<number, string>;
};

const EMPTY_BOARD: Board = {
  phased: false, states: {}, done: [], inProgress: [], stuck: [], ready: [], waiting: [],
  blockedBy: {}, qa: {},
};

function numbers(csv: string): number[] {
  return csv.split(',').map((s) => Number.parseInt(s.trim(), 10)).filter(Number.isFinite);
}

/**
 * One `blocked:` entry: `4<-2(not-done),3(qa:pending)`.
 *
 * Parsed defensively and independently per entry — this line is additive, and a
 * board that cannot read it must still be a board. Anything unparsable is
 * dropped rather than thrown: losing the reason costs a worse message, losing
 * the board costs the run.
 */
function readBlocked(spec: string, blockedBy: Record<number, number[]>, qa: Record<number, string>): void {
  for (const entry of spec.trim().split(/\s+/).filter(Boolean)) {
    const [left, right] = entry.split('<-');
    const phase = Number.parseInt((left ?? '').trim(), 10);
    if (!Number.isFinite(phase) || !right) continue;
    const deps: number[] = [];
    for (const part of right.split(',')) {
      const m = /^\s*(\d+)\s*(?:\(([^)]*)\))?\s*$/.exec(part);
      if (!m) continue;
      const dep = Number.parseInt(m[1], 10);
      if (!Number.isFinite(dep)) continue;
      deps.push(dep);
      // `qa:<verdict>` is the only reason that names a fact about the DEP
      // rather than about the board; `not-done` is already the board's word.
      const reason = m[2] ?? '';
      if (reason.startsWith('qa:')) qa[dep] = reason.slice(3);
    }
    if (deps.length) blockedBy[phase] = deps;
  }
}

/**
 * The board's word for one phase as a record or a prompt may carry it
 * (steady-console phase 3, #522's sweep): `unreadable` when the read gave no
 * board — a dead read, or the engine's own error — never `unknown`, which a
 * reader takes for a word about the phase; `absent` for a board that read and
 * does not list it.
 */
export function boardWordOf(board: Board, phase: number): string {
  if (board.unreadable || board.error) return 'unreadable';
  return board.states[phase] ?? 'absent';
}

/** Why a board gave no word (`boardWordOf` read `unreadable`): the read's own facts, or the engine's error. */
export function boardUnreadWhy(board: Board): string {
  return board.unreadable ? describeUnreadable(board.unreadable) : board.error ?? 'no board';
}

/**
 * `--memory-block` is the whole live classification in one run:
 *   done: 1, 2 / in-progress: 3 / stuck: 4 / ready: 5 / waiting: 6
 *   blocked: 2<-1(qa:fail) 4<-2(not-done),3(qa:pending)
 */
export function readMemoryBlock(result: EngineResult): Board {
  // Unreadable first, whatever its `why` (#473, #522): an empty board here is
  // the absence of a board, and `unreadable` says so to every caller.
  const unreadable = unreadableOf(result);
  if (unreadable) {
    return {
      ...EMPTY_BOARD, error: describeUnreadable(unreadable), unreadable,
      ...(unreadable.why === 'timeout' ? { timedOut: true } : {}),
    };
  }
  if (result.code !== 0) {
    return { ...EMPTY_BOARD, error: (result.stderr.split('\n')[0] || 'engine error').replace(/^ERROR:\s*/, '') };
  }
  const board: Board = {
    ...EMPTY_BOARD, phased: true, states: {}, done: [], inProgress: [], stuck: [], ready: [], waiting: [],
    blockedBy: {}, qa: {},
  };
  for (const line of result.stdout.split('\n')) {
    const blocked = /^blocked:\s*(.*)$/.exec(line.trim());
    if (blocked) { readBlocked(blocked[1], board.blockedBy, board.qa); continue; }
    const m = /^(done|in-progress|stuck|ready|waiting):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const phases = numbers(m[2]);
    const bucket = m[1] as PhaseState;
    for (const p of phases) board.states[p] = bucket;
    if (bucket === 'done') board.done = phases;
    else if (bucket === 'in-progress') board.inProgress = phases;
    else if (bucket === 'stuck') board.stuck = phases;
    else if (bucket === 'ready') board.ready = phases;
    else board.waiting = phases;
  }
  return board;
}

/**
 * `unknown` is a FOURTH answer, and the reason this type is not three words.
 *
 * Every other reader in this file already guards the two ways a script can fail
 * to answer — `readMemoryBlock` returns an `error` board, `readLint` refuses to
 * call a killed run a failure, `readGateStatus` clears only on code 0. This one
 * looked at stdout alone, so a timeout, a crash, or a plan the engine could not
 * parse all came back as the confident, load-bearing word `off`: QA does not
 * gate here, dependents may proceed, no reviewer is owed. That is the most
 * permissive answer in the vocabulary, produced by the absence of an answer.
 */
export type QaMode = {
  mode: (typeof QA_MODES)[number]; reason?: string; error?: string;
  /** The read could not answer (steady-console phase 2, #497): `unknown` for a minute, never for the revision. */
  unreadable?: Unreadable;
};

export function readQaMode(result: EngineResult): QaMode {
  // Unreadable first, of any `why` (#497): `unknown`, saying how, and marked so
  // the service keeps it `BOARD_RETRY_MS` at most rather than for the revision.
  const unreadable = unreadableOf(result);
  if (unreadable) {
    return {
      mode: 'unknown', unreadable,
      error: unreadable.why === 'timeout'
        ? 'the engine timed out reading this plan’s QA regime'
        : describeUnreadable(unreadable),
    };
  }
  if (result.code !== 0) {
    const why = (result.stderr.split('\n')[0] || 'engine error').replace(/^ERROR:\s*/, '');
    return { mode: 'unknown', error: why };
  }
  const line = result.stdout.trim();
  const m = /^(off|on|waived)(?:\s*\((.*)\))?$/.exec(line);
  // A zero exit that said nothing we recognise is still not `off` — the engine
  // answers this mode with one of three words and no others.
  if (!m) return { mode: 'unknown', error: line ? `unrecognised QA regime: ${line}` : 'the engine said nothing' };
  return { mode: m[1] as QaMode['mode'], reason: m[2] };
}

/**
 * `--decisions [N]` — one TSV row per decision that holds, in `DECISION_KEYS`
 * order (see `shared/decisions-model.js` for the merge the engine performs).
 * A failed or timed-out read is an EMPTY manifest with an `error`, never a
 * silent `[]`: phase 11's prelude must not read "nothing outstanding" out of
 * an engine that could not answer.
 */
export type Decisions = { rows: DecisionRow[]; error?: string };

export function readDecisions(result: EngineResult, phase: number | null = null): Decisions {
  if (result.timedOut) return { rows: [], error: 'the engine timed out reading this plan’s decisions' };
  if (result.code !== 0) {
    const why = (result.stderr.split('\n')[0] || 'engine error').replace(/^ERROR:\s*/, '');
    return { rows: [], error: why };
  }
  return { rows: parseDecisionsTsv(result.stdout, phase) };
}

/**
 * `--wait-budget [N]` — `minutes<TAB>phase|plan`, or undefined for silence (the
 * console's own default then applies) and for an engine that could not answer.
 */
export function readWaitBudget(result: EngineResult): { minutes: number; source: 'phase' | 'plan' } | undefined {
  if (result.timedOut || result.code !== 0) return undefined;
  const [minutesText, source] = result.stdout.trim().split('\t');
  const minutes = Number(minutesText);
  if (!Number.isSafeInteger(minutes) || minutes <= 0) return undefined;
  return source === 'phase' || source === 'plan' ? { minutes, source } : undefined;
}

/**
 * `--verify-timeout [N]` — `minutes<TAB>phase|plan`: how long one §Verification
 * command may run before the console cuts it (control-tower phase 83, #95).
 * Undefined is silence, and the runner then scales the limit from the line's
 * measured history. The JS twin is `verifyTimeoutFor` in parse/plan.ts.
 */
export function readVerifyTimeout(result: EngineResult): { minutes: number; source: 'phase' | 'plan' } | undefined {
  return readWaitBudget(result);
}

/** `--verification-tier N` — `impact|full<TAB>phase|plan`, or undefined when the plan is silent (measured-console phase 15). */
export function readVerificationTier(result: EngineResult): { tier: 'impact' | 'full'; source: 'phase' | 'plan' } | undefined {
  if (result.timedOut || result.code !== 0) return undefined;
  const [tier, source] = result.stdout.trim().split('\t');
  if ((tier !== 'impact' && tier !== 'full') || (source !== 'phase' && source !== 'plan')) return undefined;
  return { tier, source };
}

/** `--waits-on N` — the refs the phase's `Waits on:` bullet names, one per line; empty when none. */
export function readWaitsOn(result: EngineResult): string[] {
  if (result.timedOut || result.code !== 0) return [];
  return result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
}

/** `--credentials [N]` — the csv the engine prints, as ids; empty when it names none. */
export function readCredentials(result: EngineResult): string[] {
  if (result.timedOut || result.code !== 0) return [];
  return result.stdout.trim().split(',').map((s) => s.trim()).filter(Boolean);
}

/** A resolved 5.1.0 directive: the word, and which level of the plan said it. */
export type Directive = { value: string; source: 'phase' | 'plan' | 'default' };

/**
 * `--land [N]` / `--gitlink [N]` / `--isolation [N]` / `--issues [N]` /
 * `--conflict-policy` / `--messaging` / `--base-branch` — one
 * `value<TAB>source` line, or nothing.
 *
 * `undefined` on a failed read AND on an empty one, which is the same answer
 * on purpose: both mean "the engine did not tell me", and the caller's
 * fallback is its own default either way. That is honest here, unlike
 * `readDecisions`, because these directives HAVE defaults — there is nothing a
 * caller could do differently with the distinction, and inventing an `error`
 * field nobody branches on is how a shape that looks careful stops being read.
 * `--isolation` legitimately prints nothing (the run decides), so a silent
 * `undefined` is the expected answer there rather than a degraded one.
 */
export function readDirective(result: EngineResult): Directive | undefined {
  if (result.timedOut || result.code !== 0) return undefined;
  const [value, source] = result.stdout.trim().split('\t');
  if (!value) return undefined;
  return source === 'phase' || source === 'plan' || source === 'default'
    ? { value, source }
    : { value, source: 'default' };
}

/** `--land [N]`, named for its caller — the same read, so the shape cannot drift. */
export const readLand = readDirective;
/** `--issues [N]`. */
export const readIssues = readDirective;

/**
 * `--landing N` — the landing LEDGER's rows for one phase, as TSV in
 * `LANDING_COLUMNS` order.
 *
 * An empty array from a SUCCESSFUL read is the load-bearing answer here: it is
 * what "this phase has not landed" looks like, and it is what a `landed N`
 * gate blocks on. A failed read returns the same empty array rather than an
 * error object because the gate is evaluated by the engine itself — this
 * reader feeds display, and a display that invents rows is worse than one that
 * shows none.
 */
export function readLanding(result: EngineResult): LandingRow[] {
  if (result.timedOut || result.code !== 0) return [];
  const out: LandingRow[] = [];
  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue;
    const cells = line.split('\t');
    const phase = Number(cells[0]);
    if (!Number.isInteger(phase)) continue;
    const at = (i: number) => (cells[i] ?? '').trim().replace(/^-$/, '');
    const state = at(2).toLowerCase();
    out.push({
      phase,
      repo: at(1),
      state: (LANDING_STATES as readonly string[]).includes(state) ? (state as LandingRow['state']) : 'unknown',
      policy: at(3),
      ref: at(4),
      sha: at(5),
      pr: at(6),
      by: at(7),
      recorded: at(8),
      note: at(9),
    });
  }
  return out;
}

/**
 * `--notes N` — `source<TAB>kind<TAB>id<TAB>at<TAB>text` per line.
 *
 * All three sources, in the order the phase should read them: urgent mail
 * first, then oldest to newest, bounded, with a `trailer` row when the bound
 * dropped anything. The row type is `parse/notes.ts`'s, which is the JS twin
 * of this arm — `viewer/test/notes-boot-parity.test.ts` holds the two to each
 * other, so there is exactly one shape and one order in the system.
 */
export function readNotes(result: EngineResult): Note[] {
  if (result.timedOut || result.code !== 0) return [];
  return result.stdout.split('\n')
    .map((line) => line.split('\t'))
    .filter((cells) => cells.length >= 5 && cells[4].trim())
    .map((cells) => ({
      source: cells[0].trim(),
      kind: (NOTE_KINDS as readonly string[]).includes(cells[1].trim())
        ? (cells[1].trim() as Note['kind'])
        : 'handoff',
      id: cells[2].trim(),
      at: cells[3].trim(),
      text: cells.slice(4).join('\t').trim(),
    }));
}

export type SessionGroup = {
  index: number;
  phases: number[];
  kind: 'solo' | 'batch';
  weight?: string;
  gated: boolean;
  note?: string;
};

export type SessionPlan = {
  budget?: string;
  /** `1 phase ≥ 1 session` — the unit the console runs in (control-tower phase 59, #83). */
  unit?: string;
  /** The phases left, forecast from measured sessions per phase — never the batches below. */
  forecast?: { sessions: number; phases: number };
  excluded: number[];
  /** The batches a person driving by hand may run; the console's autopilot runs none of them. */
  groups: SessionGroup[];
  raw: string;
};

/** Parse `--session-plan` output into groups. */
export function readSessionPlan(result: EngineResult): SessionPlan {
  const raw = result.stdout;
  const plan: SessionPlan = { excluded: [], groups: [], raw };
  plan.budget = /budget ~([^\s·)]+)/i.exec(raw)?.[1];
  const unit = /^Unit: (1 phase ≥ 1 session)/m.exec(raw)?.[1];
  if (unit) plan.unit = unit;
  const forecast = /^Forecast: ≈ (\d+) sessions for (\d+) phases/m.exec(raw);
  if (forecast) plan.forecast = { sessions: Number(forecast[1]), phases: Number(forecast[2]) };

  const excluded = /already done, excluded:\s*([^)]*)\)/i.exec(raw)?.[1];
  if (excluded) plan.excluded = numbers(excluded);

  for (const line of raw.split('\n')) {
    const m = /^\s*Session (\d+)\s+(batch|solo)\s*\(~([^)]*)\):\s*(.*)$/.exec(line);
    if (!m) continue;
    const body = m[4];
    // The group's MEMBERS end where the flags begin.
    //
    // phase-graph.sh builds each line as `<members><flags>`, and every flag it
    // appends starts with two spaces and a glyph (`  ⚠ waiting on: 2`,
    // `  🔒 GATED — …`, `  ⚠ over budget — split`). Sweeping the whole line for
    // digits therefore read the UNMET DEPENDENCY numbers as members of the
    // batch: a solo session for phase 3 that is waiting on phase 2 came back as
    // `phases: [3, 2]`, and the route map drew its session line straight through
    // phase 2 — a bystander that is not in the batch at all, which is the exact
    // failure the dag component's own comment says it exists to avoid.
    const head = body.split(/\s{2}[⚠🔒]/)[0];
    const phases = [...head.matchAll(/(?:Phase\s*)?(\d+)/g)]
      .map((x) => Number(x[1]))
      .filter((n, i, arr) => arr.indexOf(n) === i);
    // `gated` and `note` are properties of the FLAGS, so they keep reading the
    // whole line — the em-dash they look for only ever appears in a flag.
    plan.groups.push({
      index: Number(m[1]),
      kind: m[2] as 'solo' | 'batch',
      weight: m[3],
      phases,
      gated: /GATED/.test(body),
      note: /—\s*(.*)$/.exec(body)?.[1]?.trim(),
    });
  }
  return plan;
}

export type LintResult = {
  ok: boolean; issues: string[]; summary: string; timedOut: boolean;
  /** The engine could not RUN — this reading proves nothing about the plan. */
  crashed: boolean;
  /** Why it could not run, when the read itself was unreadable (steady-console phase 2). */
  unreadable?: Unreadable;
  /**
   * Set only where a page is served the last verdict that proved something,
   * because the current revision's is still running or timed out (#44): when
   * that verdict landed, and the revision it was computed against.
   */
  stale?: { at: number; revision: number };
};

export function readLint(result: EngineResult): LintResult {
  const text = `${result.stdout}\n${result.stderr}`.trim();
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // The LAST verdict line, not the first: `validate.sh` prints the plan's
  // `LINT OK` before it reads the handoffs and its `VALIDATE FAIL` after, and
  // a halt that quoted the first told the operator a parked run was fine
  // (many-plans-one-repo phase 17, live rehearsal 4).
  const verdicts = lines.filter((l) => /^(LINT|VALIDATE)\s+(OK|FAIL)/.test(l));
  const summary = verdicts.at(-1) ?? lines.at(-1) ?? '';
  // An overflow is NOT a timeout, and the difference decides the verdict: a
  // killed-at-45 s run proves nothing, while a run that overran 8 MB of output
  // proves there was a great deal to report. Reporting the second as the first
  // turned the loudest possible lint failure into `ok: true`.
  if (result.overflow) {
    return {
      ok: false,
      issues: lines.filter((l) => !/^(LINT|VALIDATE)\s+(OK|FAIL)/.test(l)),
      summary: 'validation produced more output than the console can hold — run scripts/validate.sh yourself',
      timedOut: false,
      crashed: false,
    };
  }
  // COULD NOT RUN — the third answer, and the one this function used to lack.
  //
  // Three ways to reach it, all the same claim: the engine died on a signal,
  // it exited in the signal range, or it came back without ever printing a
  // `LINT`/`VALIDATE` verdict. The last is the load-bearing one: it catches a
  // death this process never saw the signal for, and it is the shape that
  // reached the runner as `ok: false, summary: ''` — a halt announced with a
  // blank where its reason goes. A verdict is a LINE, not an exit code, so
  // the absence of the line is the absence of a verdict.
  //
  // `ok: true` because a reading that proves nothing must never be read as
  // proof of a broken plan, and the summary always says what happened: an
  // empty one is what made the measured halt unactionable.
  //
  // A FOURTH way since steady-console phase 2 (#474): exit 70 (`EX_SOFTWARE`) or
  // a `VALIDATE UNRUN` line anywhere — even after a `LINT OK` line, which
  // `validate.sh` prints before it reads the handoffs — is a sub-call the
  // engine could not read, and the plan was never judged.
  const unrun = lines.find((l) => /^VALIDATE UNRUN\b/.test(l));
  const unreadable = unreadableOf(result);
  if (!result.timedOut && (result.crashed || !verdicts.length || unrun || result.code === EX_SOFTWARE)) {
    const why = unrun ? unrun.replace(/^VALIDATE UNRUN:?\s*/, '')
      : result.spawnError !== undefined ? `the engine could not be started (${result.spawnError})`
        : result.signal ? `the engine died on ${result.signal}`
          : result.crashed ? `the engine died with exit ${result.code}`
            : `the engine exited ${result.code} without a verdict`;
    return {
      ok: true,
      issues: [],
      summary: `validation could not run: ${why}`
        + ' — run scripts/validate.sh yourself, or under bash 5',
      timedOut: false,
      crashed: true,
      ...(unreadable ? { unreadable } : {}),
    };
  }
  return {
    // A killed run proves nothing either way — never report it as a failure.
    ok: result.timedOut ? true : result.code === 0,
    issues: result.timedOut ? [] : lines.filter((l) => !/^(LINT|VALIDATE)\s+(OK|FAIL)/.test(l)),
    summary: result.timedOut ? 'validation timed out — run scripts/validate.sh yourself' : summary,
    timedOut: result.timedOut,
    crashed: false,
    ...(result.timedOut && unreadable ? { unreadable } : {}),
  };
}

/**
 * A gate's verdict. `kind: 'unreadable'` (steady-console phase 3, #508) is the
 * read the engine could not answer — never a closed gate: `clear` is false
 * because nothing cleared it, and every reader branches on `unreadable` BEFORE
 * it reads `clear`, so the verdict is neither stored, nor parked on, nor shown
 * as a gate to approve.
 */
export type GateStatus = { clear: boolean; kind: string; detail: string; unreadable?: Unreadable };

export function readGateStatus(result: EngineResult): GateStatus {
  const text = (result.stdout || result.stderr).trim();
  const kind = (text.split(':')[0] ?? '').trim();
  // Rule 1 (#508): a read that died, timed out or never ran — or one that
  // finished having said NOTHING, which this mode never does (every verdict is
  // a line: `clear (…)`, `manual: …`, `blocked: …`) — is not a verdict. It used
  // to be: a dead read's empty text became `{clear: false, kind: 'none'}`, which
  // parked the phase `gated` behind a gate the plan never had, and an empty
  // exit 0 read as CLEAR — the most permissive answer there is, from no answer.
  const unreadable = unreadableOf(result) ?? (!kind ? noAnswer(result, 'phase-graph.sh', '--gate-status') : null);
  if (unreadable) return { clear: false, kind: 'unreadable', detail: describeUnreadable(unreadable), unreadable };
  if (result.code === 0) {
    // Every clear verdict is `clear (<reason>)`, sometimes with a trailing
    // `: <cmd>`. Fold the reason into detail so `kind` stays a clean token —
    // `clear (cmd ok): true` used to leak the parenthetical into kind and the
    // phase page rendered it twice.
    const reason = /^clear\s*\(([^)]*)\)/.exec(text)?.[1];
    return { clear: true, kind: 'clear', detail: (reason ?? text).trim() };
  }
  const rest = text.split(':').slice(1);
  return { clear: false, kind, detail: rest.join(':').trim() || text };
}

/** `--boot-prompt` as a reader must take it (#504): the prompt, the engine's own refusal, or no answer. */
export type BootPromptRead =
  | { kind: 'ok'; prompt: string }
  | { kind: 'error'; error: string }
  | { kind: 'unreadable'; unreadable: Unreadable };

/**
 * A boot prompt is STDOUT of a read that exited 0 and said something
 * (steady-console phase 3, #504). Everything else is not a prompt: a dead,
 * timed-out or never-started read, or one that exited 0 having printed
 * nothing, is `unreadable` — the machine, waited out like a dead board; a
 * non-zero exit with the engine's own words (`ERROR: …`) is the plan's
 * `error`. A failed read's stderr used to become the prompt (`readText`).
 */
export function readBootPrompt(result: EngineResult): BootPromptRead {
  const unreadable = unreadableOf(result);
  if (unreadable) return { kind: 'unreadable', unreadable };
  const prompt = result.stdout.replace(/\s+$/, '');
  if (result.code === 0 && prompt.trim()) return { kind: 'ok', prompt };
  const said = result.code !== 0 ? (result.stderr.trim() || result.stdout.trim()) : '';
  if (said) {
    const line = said.split('\n').map((text) => text.trim()).find(Boolean) ?? said;
    return { kind: 'error', error: line.replace(/^ERROR:\s*/, '').slice(0, 300) };
  }
  return { kind: 'unreadable', unreadable: noAnswer(result, 'phase-graph.sh', '--boot-prompt') };
}

/**
 * The words `--qa-result` answers: a recorded verdict, `none` for no row, or
 * `-` for a row nobody filled (`qa_result` in phase-graph.sh prints the row's
 * own cell, with `–` and `—` folded to `-`).
 */
export type QaResultWord = (typeof QA_RESULTS)[number] | 'none' | '-';

/** `--qa-result` as a reader must take it (#535): one of its six words, or no answer at all. */
export type QaResultRead = { kind: 'ok'; verdict: QaResultWord } | { kind: 'unreadable'; unreadable: Unreadable };

/**
 * `--qa-result N` prints one word — `pass`, `fail`, `pending`, `waived`,
 * `none` when no row exists (steady-console phase 3, #535), or `-` when the
 * row exists and nobody filled it (phase 5, #570: the reviewer died with a
 * checkpointed session and left `| 5 | - | - |`). `-` is an ANSWER — the read
 * worked, and it says no verdict is recorded — so it is owed a review like
 * `pending`; read as unreadable, the post-finish chase blamed the engine and
 * boarded nothing. Anything else — a dead read, an empty one, a word outside
 * the six — is unreadable: a failed read used to read as `''`, which
 * `maybeQaVerdict` took for "verdict owed" and spent a QA round on a phase
 * already recorded `pass`.
 */
export function readQaResult(result: EngineResult): QaResultRead {
  const unreadable = unreadableOf(result);
  if (unreadable) return { kind: 'unreadable', unreadable };
  const word = result.code === 0 ? result.stdout.trim().toLowerCase() : '';
  if (word === 'none' || word === '-' || (QA_RESULTS as readonly string[]).includes(word)) return { kind: 'ok', verdict: word as QaResultWord };
  return { kind: 'unreadable', unreadable: noAnswer(result, 'phase-graph.sh', '--qa-result') };
}

/**
 * Boot prompts and the end-of-phase banner, exactly as the script printed
 * them — never rewritten. The only change is the trailing newline, dropped so
 * a pasted prompt does not carry a blank line into whatever receives it.
 */
export function readText(result: EngineResult): string {
  return (result.stdout || result.stderr).replace(/\s+$/, '');
}

/**
 * The human board, kept for the "what the terminal shows" panel.
 *
 * A read the engine cut at its ceiling is served as what it printed, under a
 * first line that says so (steady-console phase 6, N-59): a half-drawn board
 * read as the whole one says the phases it never reached do not exist.
 */
export function readBoardText(result: EngineResult): string {
  if (result.timedOut) {
    const printed = result.stdout.replace(/\s+$/, '');
    const head = `[partial — the engine was cut after ${Math.round(result.ms / 1000)} s; this is what it printed]`;
    return printed ? `${head}\n${printed}` : head;
  }
  return result.code === 0 ? result.stdout.replace(/\s+$/, '') : readText(result);
}
