/**
 * What the machine is doing, read as it is (one-pool phase 26, #243 #223 #327).
 *
 * Three facts, each a thing the guard was blind to:
 *
 *  - **CPU busy over 30 s.** The 5-minute load average was the guard's only
 *    input, and on macOS it counts every runnable and short-lived process: it
 *    read 36 while 71 % of a 14-core machine was idle (#243), and it lagged a
 *    burst of three suites by the whole five minutes that took the load to
 *    146 (#223). `os.cpus()` is macOS's `host_processor_info` (and Linux's
 *    `/proc/stat`): every core's cumulative user, nice, sys, irq and idle
 *    ticks. Two samples' difference is the share of the machine that was busy
 *    between them, so the guard sees a burst within one window, and it sees
 *    every process on the machine — an in-turn suite, a pre-push hook, another
 *    console's lane — because it reads the cores, not this console's children.
 *    The average is still read, as the reading's CEILING (`loadReading`).
 *
 *  - **The heavy-job budget.** A heavy job — a full test suite, a build, a
 *    `verify:local` — run by any console's baseline or §Verification takes a
 *    token under `<stateHome>/fleet/jobs/` for as long as it runs, the same
 *    shape as the machine's lane tokens (`fleet/lanes/`). Every console reads
 *    every console's tokens, so two instances on one laptop share one budget
 *    (`heavyJobBudget`) instead of each believing it is alone (#223 ask 3). A
 *    token lapses with the process that wrote it.
 *
 *  - **Which commands are heavy (#478).** `heavyOf` — the plan's own word (a
 *    trailing `# heavy`), a full-suite verb (`FULL_SUITE_VERBS`), else the
 *    line's measured history: heavy only when one of its last
 *    `VERIFY_HISTORY_WINDOW` runs took longer than `FAST_LINE_MS`, the fast
 *    gate's own bar. A line never measured keeps `heavyCommand`'s rule — the
 *    leads that start a suite or a build. A `grep` over a handoff, a `gh issue
 *    list` or a two-file `pytest` that runs in a minute is not scheduled; it
 *    costs nothing to run beside anything.
 *
 *  - **One line for the whole machine (#672, #687).** A heavy job that waits
 *    writes a marker under `<stateHome>/fleet/jobs/.waiting/`, and a seat that
 *    frees goes to the machine's oldest eligible waiter — never to whichever
 *    console happened to look first. The seat lock never admits: a console
 *    that cannot take it looks again, and no job runs without its token.
 */

import { cpus } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import { stateHome } from '../shared/instances.mjs';
import { heavyReason } from '../shared/heavy-words.js';
import { cpuTable, pidAlive as processAlive, type CpuRow } from './pid.ts';
import { CPU_WINDOW_MS } from '../shared/orchestration-model.js';
import { foldCommand, segments, tokenize } from './runner/verify.ts';
import { FAST_LINE_MS, sameTier, VERIFY_HISTORY_WINDOW, type LedgerRow } from './runner/verify-ledger.ts';

/** One sample of every core's cumulative ticks: the busy ones and all of them. */
export type CpuSample = { at: number; busy: number; total: number };

/** How often the sampler keeps its window fed while anything reads it. */
export const CPU_SAMPLE_MS = 5_000;

/** The samples kept: a little more than the window, so its far edge always has one. */
const CPU_SAMPLES_KEPT = Math.ceil(CPU_WINDOW_MS / CPU_SAMPLE_MS) + 4;

/**
 * Every core's ticks, summed: busy is user + nice + sys + irq, total adds idle.
 * @param list `os.cpus()`, or a recorded list in a test.
 */
export function cpuTicks(list: ReadonlyArray<{ times: { user: number; nice: number; sys: number; idle: number; irq: number } }>): { busy: number; total: number } {
  let busy = 0;
  let total = 0;
  for (const cpu of list) {
    const t = cpu.times;
    const used = (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.irq || 0);
    busy += used;
    total += used + (t.idle || 0);
  }
  return { busy, total };
}

/**
 * The share of the machine busy over the last `windowMs` of `samples` (oldest
 * first): the difference between the newest sample and the newest one at least
 * `windowMs` older — or the oldest there is, when the history is younger than
 * the window. Null with fewer than two samples, or ticks that did not move.
 */
export function cpuBusyOver(samples: readonly CpuSample[], windowMs: number = CPU_WINDOW_MS): number | null {
  if (samples.length < 2) return null;
  const last = samples[samples.length - 1]!;
  let base = samples[0]!;
  for (const sample of samples) {
    if (last.at - sample.at >= windowMs) base = sample;
    else break;
  }
  const total = last.total - base.total;
  const busy = last.busy - base.busy;
  if (!(total > 0) || busy < 0) return null;
  return Math.min(1, busy / total);
}

/**
 * The CPU-busy sampler: a ring of samples a timer keeps fed (unref'd, so it
 * never holds a process open), and a fresh sample taken on every read, so the
 * window's near edge is always now.
 */
export class CpuSampler {
  private readonly samples: CpuSample[] = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly read: () => { busy: number; total: number };
  private readonly now: () => number;
  private readonly intervalMs: number;

  constructor(opts: { read?: () => { busy: number; total: number }; now?: () => number; intervalMs?: number } = {}) {
    this.read = opts.read ?? (() => cpuTicks(cpus()));
    this.now = opts.now ?? Date.now;
    this.intervalMs = opts.intervalMs ?? CPU_SAMPLE_MS;
  }

  /** Take one sample now. A reading that throws is skipped, never fatal. */
  sample(): void {
    let ticks: { busy: number; total: number };
    try { ticks = this.read(); } catch { return; }
    const at = this.now();
    const last = this.samples[this.samples.length - 1];
    // A read within a second of the last adds nothing but noise.
    if (last && at - last.at < 1_000) return;
    this.samples.push({ at, ...ticks });
    if (this.samples.length > CPU_SAMPLES_KEPT) this.samples.splice(0, this.samples.length - CPU_SAMPLES_KEPT);
  }

  /** The busy share over the window, now. Starts the feeding timer on first use. */
  busy(): number | null {
    this.start();
    this.sample();
    return cpuBusyOver(this.samples);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sample(), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** The process's one sampler — every reading on the machine is the same machine. */
let shared: CpuSampler | null = null;

/** The CPU-busy share over the last 30 s, or null before two samples exist. */
export function cpuBusyNow(): number | null {
  shared ??= new CpuSampler();
  return shared.busy();
}

/* ------------------------------------------------------------------ *
 * This console's own load (steady-console phase 21, N-11).
 * ------------------------------------------------------------------ */

/** What the sampler counts as this console's own: root pids (their whole trees) and process groups. */
export type OwnLoadRoots = { pids: readonly number[]; groups: readonly number[] };

/** How long an own reading is believed with no newer one — a few beats of the sampler. */
const OWN_STALE_MS = 3 * CPU_SAMPLE_MS;

/** `load.own-unread` is logged at most this often. */
export const OWN_UNREAD_LOG_MS = 60_000;

/**
 * The summed `pcpu` of this console's own process trees, as a share of the
 * machine (0–1): the trees under its own pid and under the roots it is handed
 * (live lanes, verification commands, baselines, the descendants its reaper
 * recorded, its seats' token pids), plus every process in the groups it is
 * handed. A person's e2e run or a CI runner's Docker is none of them, so the
 * guard no longer holds this console's lanes for load it did not make.
 *
 * Read from a table `ps` gave every `CPU_SAMPLE_MS` while anything asks
 * (`own()` starts the timer; unref'd). `own()` answers null — "could not be
 * taken" — before the first table, when the last table failed, and when the
 * last good one is stale: an unread figure is never a zero, and the guard then
 * keeps its machine-wide rule. A failure is reported through `onUnread`, at
 * most once a minute.
 */
export class OwnLoadSampler {
  private last: { share: number; at: number } | null = null;
  private failed = false;
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<void> | null = null;
  private lastTold = Number.NEGATIVE_INFINITY;
  private readonly table: () => Promise<CpuRow[] | null>;
  private readonly roots: () => OwnLoadRoots;
  private readonly cores: () => number;
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly onUnread: ((why: string) => void) | undefined;

  constructor(opts: {
    roots: () => OwnLoadRoots; table?: () => Promise<CpuRow[] | null>; cores?: () => number; now?: () => number;
    intervalMs?: number; onUnread?: (why: string) => void;
  }) {
    this.roots = opts.roots;
    this.table = opts.table ?? cpuTable;
    this.cores = opts.cores ?? (() => Math.max(1, cpus().length));
    this.now = opts.now ?? Date.now;
    this.intervalMs = opts.intervalMs ?? CPU_SAMPLE_MS;
    this.onUnread = opts.onUnread;
  }

  /** Take one reading now (one `ps`), after any already under way: the answer reflects the table as it is when this one is read. */
  sample(): Promise<void> {
    const run = (this.inflight ?? Promise.resolve()).then(() => this.take());
    const tail = run.finally(() => { if (this.inflight === tail) this.inflight = null; });
    this.inflight = tail;
    return run;
  }

  private async take(): Promise<void> {
    let rows: CpuRow[] | null = null;
    try { rows = await this.table(); } catch { rows = null; }
    const at = this.now();
    if (!rows) {
      this.failed = true;
      this.last = null;
      if (at - this.lastTold >= OWN_UNREAD_LOG_MS) {
        this.lastTold = at;
        try { this.onUnread?.('ps could not answer'); } catch { /* a log that fails changes nothing */ }
      }
      return;
    }
    this.failed = false;
    const { pids, groups } = this.roots();
    const ownPids = ownTree(rows, [process.pid, ...pids]);
    const ownGroups = new Set(groups.filter((group) => Number.isInteger(group) && group > 1));
    let pcpu = 0;
    for (const row of rows) if (ownPids.has(row.pid) || ownGroups.has(row.pgid)) pcpu += Number.isFinite(row.pcpu) ? row.pcpu : 0;
    this.last = { share: Math.min(1, pcpu / (100 * Math.max(1, this.cores()))), at };
  }

  /** The own share now (0–1), or null when it could not be taken. Starts the timer on first use. */
  own(): number | null {
    this.start();
    const last = this.last;
    return last && this.now() - last.at <= OWN_STALE_MS ? last.share : null;
  }

  /** Is the last attempt a failure — what `load.own-unread` reports. */
  get unread(): boolean { return this.failed; }

  start(): void {
    if (this.timer) return;
    void this.sample();
    this.timer = setInterval(() => { void this.sample(); }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** Every pid at or below any of `roots` in a table, by parent links. */
function ownTree(rows: readonly CpuRow[], roots: readonly number[]): Set<number> {
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const list = children.get(row.ppid);
    if (list) list.push(row.pid);
    else children.set(row.ppid, [row.pid]);
  }
  const out = new Set<number>();
  const queue = roots.filter((pid) => Number.isInteger(pid) && pid > 1);
  while (queue.length) {
    const pid = queue.pop()!;
    if (out.has(pid)) continue;
    out.add(pid);
    for (const child of children.get(pid) ?? []) queue.push(child);
  }
  return out;
}

/**
 * Why a line takes a seat in the heavy-job budget, or does not (#478):
 *  - `plan` — the line ends in the comment `# heavy`: the plan says so;
 *  - `suite` — a full-suite verb (`FULL_SUITE_VERBS`), whatever its history;
 *  - `history` — one of its last measured runs took longer than `FAST_LINE_MS`;
 *  - `light-history` — none did: it runs at once, beside anything;
 *  - `lead` — never measured, and its lead starts a suite or a build;
 *  - `not-a-runner` — never measured, and nothing in it is a runner.
 */
export type HeavyBy = 'plan' | 'suite' | 'history' | 'light-history' | 'lead' | 'not-a-runner';

/** `heavyOf`'s answer: heavy or not, why, and the worst measured run it read (ms). */
export type HeavyVerdict = { heavy: boolean; by: HeavyBy; worstMs?: number };

/**
 * The verbs that run a repository's whole gate (#478) — heavy whatever their
 * history says, because the history of a full suite is no promise about the
 * next tree. `bash scripts/gates.sh --quick` is the quick form, and is not one.
 */
export const FULL_SUITE_VERBS: readonly string[] = Object.freeze([
  'task verify:local',
  'npm|pnpm|yarn [run] verify:local|verify:all',
  'bash scripts/gates.sh (without --quick)',
  'bash tests/run-tests.sh',
]);

/**
 * Is this line HEAVY — does it take a seat in the machine's heavy-job budget
 * (#478)? First match: the plan's `# heavy` (a trailing bash comment, so the
 * line runs unchanged); a full-suite verb; the line's last
 * `VERIFY_HISTORY_WINDOW` un-cut runs of the same tier in `rows` (this
 * console's ledgers), heavy only when the worst took longer than
 * `FAST_LINE_MS` — the fast gate's own bar, so a line the fast gate may run is
 * light by the same measure. A run its clock cut past that bar ran at least
 * that long, so it makes the line heavy too. A line never measured keeps
 * `heavyCommand`'s rule.
 */
export function heavyOf(command: string, rows: readonly LedgerRow[] = [], tier?: 'phase'): HeavyVerdict {
  const { code, comment } = splitComment(command);
  if (comment !== null && /^#\s*heavy\s*$/i.test(comment)) return { heavy: true, by: 'plan' };
  if (fullSuiteVerb(code)) return { heavy: true, by: 'suite' };
  const folded = foldCommand(command);
  const runs = rows.filter((row) => row.command === folded && !row.chain && sameTier(row, tier) && Number.isFinite(row.ms) && row.ms > 0);
  const uncut = runs.filter((row) => !row.timedOut).slice(-VERIFY_HISTORY_WINDOW);
  const cutPast = runs.slice(-VERIFY_HISTORY_WINDOW).filter((row) => row.timedOut && row.ms > FAST_LINE_MS);
  if (uncut.length || cutPast.length) {
    const worstMs = Math.max(...uncut.map((row) => row.ms), ...cutPast.map((row) => row.ms));
    return worstMs > FAST_LINE_MS ? { heavy: true, by: 'history', worstMs } : { heavy: false, by: 'light-history', worstMs };
  }
  return heavyCommand(command) ? { heavy: true, by: 'lead' } : { heavy: false, by: 'not-a-runner' };
}

/** The words of a line that say why it is heavy, for the queue's sentence — the shared words (`heavy-words.js`), which the Queue page reads too. */
export function heavyWhy(verdict: Pick<HeavyVerdict, 'by' | 'worstMs'>): string {
  return heavyReason(verdict.by, verdict.worstMs);
}

/**
 * A line split at its comment: the code before an unquoted `#` that begins a
 * word, and the comment (null when there is none). Quotes are respected, so
 * `echo "# heavy"` has no comment.
 */
export function splitComment(command: string): { code: string; comment: string | null } {
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (quote === '"' && ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\') { i++; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(command[i - 1]!))) {
      return { code: command.slice(0, i).trimEnd(), comment: command.slice(i).trim() };
    }
  }
  return { code: command, comment: null };
}

/**
 * A line's commands, each as its words: split at `&&`, `||`, `;` and `|`
 * outside quotes (`segments`), each part's words read with the extractor's
 * own `tokenize`, so `VAR="a b" task verify:local` is `task verify:local`.
 * A line the reader will not take apart (a subshell, a substitution) falls
 * back to a plain split — never read as less than it was before.
 */
export function commandWords(command: string): string[][] {
  const { code } = splitComment(command);
  const read = segments(code);
  const parts = 'parts' in read ? read.parts : code.split(/&&|\|\||;|\|/);
  return parts.map((part) => {
    const words = tokenize(part.trim().replace(/^\(+/, '').replace(/\)+$/, ''));
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
    if (words[0] === 'env' || words[0] === 'nice' || words[0] === 'time') words.shift();
    while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!) || /^-/.test(words[0]!))) words.shift();
    return words;
  }).filter((words) => words.length > 0);
}

/** A package manager's arguments with its directory flags (`--prefix <dir>`, `-C <dir>`, …) and other flags dropped. */
export function packageArgs(rest: readonly string[]): string[] {
  return rest.filter((word, index) => !word.startsWith('-') && !(index > 0 && /^--?(prefix|dir|filter|cwd|C)$/.test(rest[index - 1]!)));
}

/**
 * The full-suite verbs that bring up their OWN services (steady-console phase
 * 20, #697): `task verify:local` and `npm|pnpm|yarn [run] verify:local`. A
 * phase's `Setup:` says nothing about what such a line measures — it starts
 * what it needs itself — so the baseline's reuse key leaves the Setup out for
 * it (`verifyEnvDigest`), and a verdict's green run stands in for the next
 * phase's baseline on the same tree whatever that phase's Setup says.
 */
export function selfServicedSuite(command: string): boolean {
  for (const [lead, ...rest] of commandWords(command)) {
    const base = lead!.split('/').pop()!;
    if (base === 'task' && rest.find((word) => !word.startsWith('-')) === 'verify:local') return true;
    if (base === 'npm' || base === 'pnpm' || base === 'yarn') {
      const args = packageArgs(rest);
      const verb = args[0] === 'run' || args[0] === 'run-script' ? args[1] : args[0];
      if (verb === 'verify:local') return true;
    }
  }
  return false;
}

/** Is any command of the line a `FULL_SUITE_VERBS` member? */
function fullSuiteVerb(command: string): boolean {
  for (const [lead, ...rest] of commandWords(command)) {
    const base = lead!.split('/').pop()!;
    if (base === 'task' && rest.find((word) => !word.startsWith('-')) === 'verify:local') return true;
    if (base === 'npm' || base === 'pnpm' || base === 'yarn') {
      const args = packageArgs(rest);
      const verb = args[0] === 'run' || args[0] === 'run-script' ? args[1] : args[0];
      if (verb === 'verify:local' || verb === 'verify:all') return true;
    }
    const script = base === 'bash' || base === 'sh' ? rest.find((word) => !word.startsWith('-')) : lead;
    if (script && /(?:^|\/)scripts\/gates\.sh$/.test(script) && !rest.includes('--quick')) return true;
    if (script && /(?:^|\/)tests\/run-tests\.sh$/.test(script)) return true;
  }
  return false;
}

/**
 * Is this §Verification command a HEAVY job — one that runs a suite or a build
 * and so takes a seat in the heavy-job budget (#327)? Read from its leads: any
 * `&&`/`;`/`|` part whose first word (after `env`-style assignments and the
 * `npm --prefix <dir>` shape) starts a test runner, a build or a gate. The rule
 * for a line never measured — `heavyOf` reads the plan and the history first.
 */
export function heavyCommand(command: string): boolean {
  for (const words of commandWords(command)) {
    const [lead, ...rest] = words;
    if (!lead) continue;
    const base = lead.split('/').pop()!;
    if (HEAVY_LEADS.has(base)) return true;
    if (base === 'node' && rest.some((word) => word === '--test' || word.startsWith('--test='))) return true;
    if (base === 'bash' || base === 'sh') {
      const script = rest.find((word) => !word.startsWith('-'));
      if (script && HEAVY_SCRIPTS.test(script)) return true;
    }
    if (PACKAGE_MANAGERS.has(base)) {
      const args = packageArgs(rest);
      const verb = args[0] === 'run' || args[0] === 'run-script' ? args[1] : args[0];
      if (verb && HEAVY_SCRIPT_NAMES.test(verb)) return true;
    }
    if (base === 'task' || base === 'make') {
      const target = rest.find((word) => !word.startsWith('-'));
      if (target && HEAVY_SCRIPT_NAMES.test(target)) return true;
    }
  }
  return false;
}

/** Leads that are a suite or a build by themselves. */
const HEAVY_LEADS = new Set([
  'vitest', 'jest', 'pytest', 'bats', 'playwright', 'tsc', 'cargo', 'go', 'mvn', 'gradle', 'xcodebuild', 'tox',
]);
/** `npm`-shaped runners, whose script name decides. */
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx']);
/** A script or target name that runs a suite, a build, a typecheck or a gate. */
const HEAVY_SCRIPT_NAMES = /^(test|tests|t|ci|build|verify|check|lint|typecheck|e2e|gates?)(?:[:._-]|$)|^(vitest|jest|playwright|tsc)$/;
/** A script file that runs a suite or the gates. */
const HEAVY_SCRIPTS = /(?:^|\/)(run-tests|gates|test|tests|verify[^/]*|rehearse-[^/]*)\.sh$/;

/* ------------------------------------------------------------------ *
 * The machine's heavy-job tokens (#327, #223 ask 3)
 * ------------------------------------------------------------------ */

/** One heavy job running on the machine, as its token records it. */
export type HeavyJobToken = {
  id: string;
  instance: string;
  slug: string;
  phase: number | null;
  runId?: string;
  purpose: string;
  command: string;
  /** Why the line is heavy (`heavyOf`, #478) — absent in a token an older build wrote. */
  heavyBy?: HeavyBy;
  worstMs?: number;
  /** The console process that holds it — the token lapses with it. */
  pid: number;
  at: string;
  file: string;
};

/**
 * One heavy job WAITING for a seat, as its marker records it (#672). Every
 * console writes one for each job it holds in line, under
 * `<stateHome>/fleet/jobs/.waiting/`, and keeps it current while the job
 * waits; every console's `acquire` reads them all, so the machine has one line.
 */
export type HeavyJobMarker = {
  /** The job's id — the token it is seated with carries the same one. */
  id: string;
  instance: string;
  slug: string;
  phase: number | null;
  runId?: string;
  purpose: string;
  command: string;
  /** When it began to wait (epoch ms): its place in the machine's line. */
  since: number;
  /** A phase's verdict waits on it — kept current by its console. */
  urgent: boolean;
  /** Its own console holds it for the machine's load: it would not take a seat now. */
  loadHeld: boolean;
  /** Why it waits, as its console last told it — null before it was told. */
  reason?: 'budget' | 'load' | 'hold' | null;
  /** Why the line is heavy (`heavyOf`, #478), so every console's queue can say. */
  heavyBy?: HeavyBy;
  worstMs?: number;
  /** Its console's process: the marker lapses with it. */
  pid: number;
  /** When its console last wrote it (wall-clock ms): a marker nobody refreshes lapses. */
  seen: number;
  file?: string;
};

/** What a console writes for one of its waiters; the store adds the pid and when it was seen. */
export type HeavyJobWaiter = Omit<HeavyJobMarker, 'pid' | 'seen' | 'file'>;

/** The waiter asking for a seat, and how the machine's line is read for it (#672). */
export type HeavyJobLine = {
  waiter: HeavyJobWaiter;
  /** The asking console's clock — what each waiter's `since` is compared with. */
  now: number;
  /** A waiter that has waited this long goes first with the urgent ones (#680). */
  boundMs: number;
};

/** What `acquire` answers. */
export type HeavyJobAcquire = {
  ok: boolean;
  /** The tokens, and any holders the asking console counts beside them (`also`). */
  holders: Omit<HeavyJobToken, 'file'>[];
  /** The live waiters the machine seats before this one — any console's, in order. */
  ahead?: HeavyJobMarker[];
  /**
   * Another console's `acquire` held the store's lock: nothing was read or
   * written, and nobody was admitted (#687). Look again soon.
   */
  locked?: boolean;
};

/** What the scheduler needs to share the budget across the machine — `MachineJobs`, or a test double. */
export type SchedulerJobs = {
  /** Every heavy job running on the machine, this console's included. */
  running(): HeavyJobToken[];
  /**
   * Take a seat for this job, or be told who holds them all. With `line`, the
   * seat goes to the waiter only in its turn in the machine's line (#672):
   * `ok: false` with `ahead` while an older eligible waiter of any console waits.
   */
  acquire(
    job: Omit<HeavyJobToken, 'pid' | 'at' | 'file'>, budget: number, line?: HeavyJobLine,
    /** Holders this console counts beside the tokens — its lanes kept for a job nobody seated (#477). */
    also?: readonly Omit<HeavyJobToken, 'file'>[],
  ): HeavyJobAcquire;
  release(id: string): void;
  /** Write, or refresh, one waiting job's marker (#672). */
  enqueue?(waiter: HeavyJobWaiter): void;
  /** Remove a waiting job's marker: it was seated, stopped or dropped. */
  dequeue?(id: string): void;
  /** Every live waiter on the machine, oldest first. */
  waiting?(): HeavyJobMarker[];
  /** Drop the markers an earlier process of this console left behind. */
  forget?(instance: string): void;
};

/** A lock older than this is a dead writer's: a live one is held for milliseconds. */
export const HEAVY_LOCK_STALE_MS = 10_000;
/** How many times `acquire` tries a busy lock before it answers `locked` — at once, never by sleeping. */
const HEAVY_LOCK_TRIES = 3;
/** A marker its console has not written for this long is not a waiter (a console rewrites it every 30 s). */
export const HEAVY_MARKER_STALE_MS = 2 * 60_000;

/**
 * The machine's line, as every console reads it (#672): the waiters that
 * could take a seat now — not held back by their own console for the load —
 * urgent ones and any that has waited `boundMs` first (#680), then the rest,
 * each group in order of arrival.
 */
export function machineLine(markers: readonly HeavyJobMarker[], now: number, boundMs: number): HeavyJobMarker[] {
  const first = (marker: HeavyJobMarker): boolean => marker.urgent || now - marker.since >= boundMs;
  return markers
    .filter((marker) => !marker.loadHeld)
    .sort((a, b) => Number(first(b)) - Number(first(a)) || a.since - b.since || a.id.localeCompare(b.id));
}

/** Where every console's running heavy jobs are recorded, one file each. */
export function heavyJobsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(stateHome(env), 'fleet', 'jobs');
}

/**
 * Where every console's WAITING heavy jobs are recorded, one marker each
 * (#672). Dot-prefixed on purpose: a console built before #672 reclaims every
 * other entry of `fleet/jobs/` under its lock, and its `rmSync` throws on a
 * directory — a plain `waiting/` would send that console to its own-count
 * fallback, seating jobs as if it were alone on the machine.
 */
export function heavyWaitingDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(heavyJobsDir(env), '.waiting');
}

/** A token's console is alive — the one probe (`pid.ts`). */
function pidAlive(pid: unknown): boolean {
  return Number.isInteger(pid) && (pid as number) > 1 && processAlive(pid as number);
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
}

/** A marker whose console is alive and still writing it. */
function liveMarker(marker: HeavyJobMarker | null | undefined, wall: number): marker is HeavyJobMarker {
  return Boolean(marker) && typeof marker === 'object' && typeof marker!.id === 'string'
    && Number.isFinite(marker!.since) && pidAlive(marker!.pid)
    && Number.isFinite(marker!.seen) && wall - marker!.seen <= HEAVY_MARKER_STALE_MS;
}

/**
 * How old the store's lock is: from its `at` stamp when that reads as a time,
 * else from the directory itself — and null once it is gone. A missing or
 * half-written stamp is the moment right after the holder's `mkdir`, never an
 * ancient lock: `Number('')` is 0, and reading that as epoch broke live locks
 * (#687).
 */
function lockAge(lock: string, wall = Date.now()): number | null {
  let at = Number.NaN;
  try { at = Number(readFileSync(join(lock, 'at'), 'utf8')); } catch { /* not written yet, or gone */ }
  if (!(at > wall - 24 * 60 * 60_000 && at <= wall + 60_000)) {
    try { at = statSync(lock).mtimeMs; } catch { return null; }
  }
  return wall - at;
}

/**
 * The machine's heavy jobs over `<stateHome>/fleet/jobs/`. `acquire` is atomic
 * across consoles: it takes a directory lock (`mkdir`, which either makes the
 * directory or fails), re-reads every live token and waiting marker, and
 * writes its own token only when the budget has room and the machine's line
 * says it is this waiter's turn. A lock is broken only once it is older than
 * `HEAVY_LOCK_STALE_MS` by its stamp or, with no stamp yet, by the directory's
 * own time; a lock that is merely busy answers `locked` and admits nobody
 * (#687). A store that cannot be made at all still admits — the budget is a
 * courtesy between consoles, and a console that could not write a file must
 * not stop verifying because of it.
 */
export class MachineJobs implements SchedulerJobs {
  private readonly env: NodeJS.ProcessEnv;
  /** The process whose life a token or marker follows: this one, or — for `jobs-cli` — the job's wrapper. */
  private readonly pid: number;

  constructor(env: NodeJS.ProcessEnv = process.env, opts: { pid?: number } = {}) {
    this.env = env;
    this.pid = opts.pid ?? process.pid;
  }

  running(): HeavyJobToken[] {
    const dir = heavyJobsDir(this.env);
    let names: string[];
    try { names = readdirSync(dir); } catch { return []; }
    const out: HeavyJobToken[] = [];
    for (const name of names) {
      if (name.startsWith('.') || name.includes('.tmp.')) continue;
      try {
        const token = JSON.parse(readFileSync(join(dir, name), 'utf8')) as HeavyJobToken;
        if (token && typeof token === 'object' && pidAlive(token.pid)) out.push({ ...token, file: name });
      } catch {
        /* half-written or foreign: not a job */
      }
    }
    return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }

  acquire(
    job: Omit<HeavyJobToken, 'pid' | 'at' | 'file'>, budget: number, line?: HeavyJobLine,
    also: readonly Omit<HeavyJobToken, 'file'>[] = [],
  ): HeavyJobAcquire {
    const dir = heavyJobsDir(this.env);
    try { mkdirSync(dir, { recursive: true }); } catch { return { ok: true, holders: [] }; }
    const lock = this.lock(dir);
    // Busy: another console is counting. Nobody is admitted without a token —
    // the job looks again (#687).
    if (!lock) return { ok: false, holders: this.running(), locked: true };
    try {
      // A dead console's token is not a job: reclaimed under the lock.
      for (const name of readdirSync(dir)) {
        if (name.startsWith('.') || name.includes('.tmp.')) continue;
        try {
          const held = JSON.parse(readFileSync(join(dir, name), 'utf8')) as HeavyJobToken;
          if (!pidAlive(held?.pid)) rmSync(join(dir, name), { force: true });
        } catch {
          rmSync(join(dir, name), { force: true });
        }
      }
      const tokens = this.running();
      const holders = [...tokens, ...also];
      const free = Math.max(1, budget) - holders.length;
      // The machine's line (#672): this waiter's place among every console's.
      let ahead: HeavyJobMarker[] | undefined;
      if (line) {
        const wall = Date.now();
        const others = this.reclaimWaiting(wall).filter((marker) => marker.id !== line.waiter.id);
        const me: HeavyJobMarker = { ...line.waiter, loadHeld: false, pid: this.pid, seen: wall };
        const order = machineLine([...others, me], line.now, line.boundMs);
        ahead = order.slice(0, order.findIndex((marker) => marker.id === me.id));
      }
      if (free <= 0 || (ahead && ahead.length >= free)) return { ok: false, holders, ...(ahead ? { ahead } : {}) };
      const file = join(dir, `${safeName(job.instance)}-${safeName(job.id)}.json`);
      const tmp = `${file}.tmp.${this.pid}`;
      try {
        writeFileSync(tmp, `${JSON.stringify({ ...job, pid: this.pid, at: new Date().toISOString() })}\n`, 'utf8');
        renameSync(tmp, file);
      } catch {
        try { rmSync(tmp, { force: true }); } catch { /* the temp file is not the point */ }
      }
      // Seated: out of the line under the same lock, so no console counts it twice.
      if (line) this.dequeue(line.waiter.id);
      return { ok: true, holders };
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }

  /**
   * Take the store's lock, or answer null while another console holds it. A
   * few tries at once, never a sleep — the caller looks again on its own
   * clock. Only a lock past `HEAVY_LOCK_STALE_MS` is broken (#687).
   */
  private lock(dir: string): string | null {
    const lock = join(dir, '.lock');
    for (let attempt = 0; attempt < HEAVY_LOCK_TRIES; attempt++) {
      try {
        mkdirSync(lock);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
        const age = lockAge(lock);
        if (age !== null && age > HEAVY_LOCK_STALE_MS) {
          try { rmSync(lock, { recursive: true, force: true }); } catch { /* another console broke it first */ }
        }
        continue;
      }
      try { writeFileSync(join(lock, 'at'), String(Date.now())); } catch { /* the lock is the directory */ }
      return lock;
    }
    return null;
  }

  /** The live waiting markers, read under the lock; a dead or abandoned one is removed. */
  private reclaimWaiting(wall: number): HeavyJobMarker[] {
    const dir = heavyWaitingDir(this.env);
    let names: string[];
    try { names = readdirSync(dir); } catch { return []; }
    const out: HeavyJobMarker[] = [];
    for (const name of names) {
      if (name.startsWith('.') || name.includes('.tmp.')) continue;
      try {
        const marker = JSON.parse(readFileSync(join(dir, name), 'utf8')) as HeavyJobMarker;
        if (liveMarker(marker, wall)) out.push({ ...marker, file: name });
        else rmSync(join(dir, name), { force: true });
      } catch {
        try { rmSync(join(dir, name), { force: true }); } catch { /* lapses on its own */ }
      }
    }
    return out;
  }

  /** Write, or refresh, one waiting job's marker (#672). A marker that cannot be written leaves the job in its console's own line. */
  enqueue(waiter: HeavyJobWaiter): void {
    const dir = heavyWaitingDir(this.env);
    const file = join(dir, `${safeName(waiter.instance)}-${safeName(waiter.id)}.json`);
    const tmp = `${file}.tmp.${this.pid}`;
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(tmp, `${JSON.stringify({ ...waiter, pid: this.pid, seen: Date.now() })}\n`, 'utf8');
      renameSync(tmp, file);
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* the temp file is not the point */ }
    }
  }

  /** Remove this process's marker for a job: seated, stopped or dropped. */
  dequeue(id: string): void {
    const dir = heavyWaitingDir(this.env);
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (!name.endsWith(`-${safeName(id)}.json`)) continue;
      try {
        const held = JSON.parse(readFileSync(join(dir, name), 'utf8')) as HeavyJobMarker;
        if (held?.pid === this.pid && held.id === id) rmSync(join(dir, name), { force: true });
      } catch { /* a marker that could not be removed lapses with this process */ }
    }
  }

  /** Every live waiter on the machine, oldest first. */
  waiting(): HeavyJobMarker[] {
    const dir = heavyWaitingDir(this.env);
    let names: string[];
    try { names = readdirSync(dir); } catch { return []; }
    const wall = Date.now();
    const out: HeavyJobMarker[] = [];
    for (const name of names) {
      if (name.startsWith('.') || name.includes('.tmp.')) continue;
      try {
        const marker = JSON.parse(readFileSync(join(dir, name), 'utf8')) as HeavyJobMarker;
        if (liveMarker(marker, wall)) out.push({ ...marker, file: name });
      } catch { /* half-written or foreign: not a waiter */ }
    }
    return out.sort((a, b) => a.since - b.since || a.id.localeCompare(b.id));
  }

  /**
   * Drop this console's markers that an EARLIER process of it wrote — a
   * console that restarted holds none of them, and a reused pid must not
   * keep a dead console's waiter at the head of the line.
   */
  forget(instance: string): void {
    const dir = heavyWaitingDir(this.env);
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (name.startsWith('.') || name.includes('.tmp.')) continue;
      try {
        const marker = JSON.parse(readFileSync(join(dir, name), 'utf8')) as HeavyJobMarker;
        if (marker?.instance === instance && marker.pid !== this.pid) rmSync(join(dir, name), { force: true });
      } catch { /* not this console's to judge */ }
    }
  }

  release(id: string): void {
    const dir = heavyJobsDir(this.env);
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(`-${safeName(id)}.json`)) continue;
        const held = JSON.parse(readFileSync(join(dir, name), 'utf8')) as HeavyJobToken;
        if (held?.pid === this.pid && held.id === id) rmSync(join(dir, name), { force: true });
      }
    } catch {
      /* a token that could not be removed dies with this process's pid */
    }
  }
}

/** A job id no other console will mint. */
export function heavyJobId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 16);
}
