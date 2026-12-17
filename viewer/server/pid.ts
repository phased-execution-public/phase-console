/**
 * The one process probe — a fact, asked once, answered four ways.
 *
 * The console used to hold two of these. `state.ts:pidAlive` was bare
 * `kill(pid, 0)`, and `registry.ts:claudePidAlive` added a `ps -o comm=` check
 * against pid reuse. Neither read the process STATE, so both called a
 * `SIGSTOP`ped process alive — which is how a frozen child that outlived its
 * console was reported `live` on the Sessions page for three hours while the
 * run that owned it had already been parked and its lock released as debris.
 *
 * Three answers were missing, and each one changes what a caller should do:
 *
 *   `running`  the process exists and is scheduled. Wait for it.
 *   `stopped`  it exists and is NOT scheduled (`T`/`t` — SIGSTOP, or a
 *              debugger). Nothing will ever move it on its own, so a caller
 *              that "waits for it to finish" waits forever. This is evidence,
 *              not a queue to join.
 *   `zombie`   it has exited and nobody has reaped it (`Z`). Its work is over;
 *              only its parent's `wait()` is outstanding.
 *   `gone`     no such process — or the pid now belongs to something else.
 *
 * **Identity, not just existence.** macOS has no `pidfd`, so a pid is only as
 * good as the tuple `(pid, start-time)`. `ps -o lstart=` gives the second half
 * for free in the same call, and comparing it is what stops a recycled pid
 * from pinning a run forever against an innocent process. Callers that know
 * when they started their child pass `startedAt`; callers that only know what
 * they started pass `expect`.
 *
 * **Failing to ask is not an answer.** Every path that cannot reach `ps` falls
 * back to what `kill(0)` alone can prove, and `kill(0)` proving existence
 * reads as `running` — the safe direction for a probe whose main use is to
 * decide whether something may be taken away.
 *
 * **Asking must not stop the server.** `ps` used to be shelled with
 * `execFileSync`, and `processState` is reached from a read path: `listRuns`
 * settles every record it loads, and settling asks about every lane's child. A
 * plan detail therefore blocked the event loop on one subprocess per lane
 * before it could render anything — every other request on the console waited
 * behind it. The `ps` read is now asynchronous, and the synchronous entry point
 * answers from the sample cache while a refresh runs behind it. That is a
 * change of TIMING, not of vocabulary: a pid the cache has never seen falls
 * back to exactly the `kill(0)` answer documented above, which is the same
 * answer it has always given when `ps` could not be reached, and the real state
 * lands before the next read.
 */

import { execFile } from 'node:child_process';

export type ProcessState = 'running' | 'stopped' | 'zombie' | 'gone';

export type ProbeOptions = {
  /**
   * When the caller believes this process started. Compared against the
   * kernel's own start time with a tolerance; a mismatch means the pid was
   * recycled and the answer is `gone`.
   */
  startedAt?: string | number | Date;
  /**
   * How far apart `startedAt` and the kernel's start time may be — default
   * `START_SLACK_MS`, sized for a timestamp taken AROUND a spawn. A caller
   * whose `startedAt` was itself read off `ps -o lstart=` (the session
   * registry, #73) compares one kernel value with itself and passes a second
   * or two: a short-lived process's recycled pid is otherwise inside the slack.
   */
  slackMs?: number;
  /**
   * What the caller believes it started, matched against `ps -o comm=`.
   * A mismatch means the pid was recycled and the answer is `gone`.
   */
  expect?: RegExp;
};

/**
 * How far apart the caller's idea of a start time and the kernel's may be
 * before the pid is judged recycled.
 *
 * Generous on purpose: `lstart` has one-second resolution, a caller's
 * timestamp is taken around the spawn rather than inside it, and the cost of
 * the two errors is wildly asymmetric — calling a live child `gone` lets a
 * second session start beside it, while calling a recycled pid `running`
 * merely leaves a run parked until a person looks.
 */
const START_SLACK_MS = 120_000;

/** `ps` is a subprocess, and the scheduler asks per lock per scan. */
const CACHE_MS = 5_000;

/** Above this many samples, a write sweeps the ones past their freshness window. */
const PID_CACHE_SOFT = 256;

/** A hard ceiling for the case where every sample is genuinely fresh. */
const PID_CACHE_MAX = 1024;

type Sample = {
  at: number;
  state: ProcessState;
  comm: string;
  startedMs: number | null;
  rss?: number;
  pcpu?: number;
};

/** What a process is COSTING, as the one `ps` reports it. */
export type ProcessResources = { rssKb: number; cpuPct: number };

const cache = new Map<number, Sample>();

/**
 * Probes in flight, so N callers asking about one pid inside one tick share a
 * single `ps` — the same single-flight the engine cache now uses, for the same
 * reason. `settle` asks per lane, and a plan with several runs asks about the
 * same child from several of them.
 */
const inflight = new Map<number, Promise<Sample | null>>();

/**
 * `comm`, and NOT `ucomm` — measured, not assumed.
 *
 * `ucomm` is the accounting name, and for the Claude CLI that is the versioned
 * binary it execs: `ps -o ucomm= -p <a live session>` answers `2.1.239`, which
 * matches no sensible expectation and would make every real child fail its own
 * identity check. `comm` answers `claude` for the same pid.
 *
 * The caveat that goes with it: in a multi-column `ps`, `comm` is truncated to
 * `MAXCOMLEN` (16) characters, and for a process whose `comm` is a full path
 * (a `node` under a long nvm prefix, say) that leaves `/home/someone/.n` —
 * a prefix, matching nothing. So `expect` may produce a false `gone` for such
 * a process, which is why no caller deciding whether to RECLAIM something
 * passes it. See `reconcileRun`.
 */

export type PsRow = {
  stat: string;
  comm: string;
  lstart: string;
  /** Resident set size in KB, as `ps` reports it. */
  rss?: number;
  /** Percentage of one CPU, as `ps` reports it. */
  pcpu?: number;
};

/**
 * Test seam: the raw `ps` read, so a suite can answer without a real process.
 *
 * A reader may answer synchronously OR with a promise. The shipped one is
 * asynchronous — that is the whole point of this file's `ps` change — while
 * every test seam returns a plain row, and a plain row is used the instant it
 * is produced. So a suite that installs a reader and asks `processState` on the
 * next line still gets that reader's answer, exactly as it did when the shell
 * was synchronous.
 */
export type PsReader = (pid: number) => PsRow | null | Promise<PsRow | null>;

let readPs: PsReader = defaultReadPs;

/**
 * Replace the `ps` reader (tests). Returns the previous one so a suite can
 * restore it; clearing the cache is part of the swap, or the next call would
 * answer from a sample the old reader took.
 */
export function setPsReader(reader: PsReader | null): PsReader {
  const previous = readPs;
  readPs = reader ?? defaultReadPs;
  cache.clear();
  inflight.clear();
  return previous;
}

function defaultReadPs(pid: number): Promise<PsRow | null> {
  // `rss` and `pcpu` ride the ONE `ps` this console is allowed to shell —
  // they are free here and a second probe for them would be a second reader,
  // which `invariants.test.ts` clause 1 refuses and which is exactly how two
  // answers about one process came to disagree. They sit BEFORE `lstart`
  // because `lstart` is the only column with spaces in it and so must stay
  // last for `parsePs` to split on whitespace at all.
  return shellPs(['-o', 'stat=,comm=,rss=,pcpu=,lstart=', '-p', String(pid)])
    .then((stdout) => (stdout === null ? null : parsePs(stdout)));
}

/**
 * The one `ps` this console shells — every reader above and below goes
 * through it. Null when `ps` could not answer: a non-zero exit is `ps` saying
 * "no such process", but so is a missing `ps`, and "could not read" is never
 * an answer (the callers separate the two with `kill(0)`).
 */
function shellPs(args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    // `'ps'` stays on the same line as the call, deliberately:
    // `invariants.test.ts` greps for `('ps',` and asserts it appears exactly
    // once in `server/`. A line break between them would make the one reader
    // invisible to the lint that exists to keep it the only one.
    execFile('ps', [...args], { encoding: 'utf8', timeout: 2_000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => resolve(error ? null : String(stdout)));
  });
}

/**
 * Is anything left in this process GROUP? (control-tower phase 106, #168.)
 *
 * The leader's own state is `processState`'s question; this is the group's,
 * and the two differ exactly when it matters: tamagui P4's sweep exited — its
 * bash was the group LEADER — while a backgrounded Metro subshell in the same
 * group held the command's stdout, and a ladder that asked only about the
 * leader heard `gone` and signalled nobody for 50 minutes. `kill(-pgid, 0)`:
 * `EPERM` means a member exists and is not ours to signal — still there.
 */
export function groupState(pgid: number): 'alive' | 'gone' {
  if (!Number.isInteger(pgid) || pgid <= 1) return 'gone';
  try {
    process.kill(-pgid, 0);
    return 'alive';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM' ? 'alive' : 'gone';
  }
}

/**
 * The live members of a process group — the processes a command left behind
 * when its leader exited (control-tower phase 106, #168), so the record can
 * NAME them before they are stopped. Zombies are not listed: they have exited
 * and hold nothing. Empty when `ps` could not answer.
 */
export async function groupMembers(pgid: number): Promise<{ pid: number; comm?: string }[]> {
  if (!Number.isInteger(pgid) || pgid <= 1) return [];
  const stdout = await shellPs(['-A', '-o', 'pid=,pgid=,stat=,comm=']);
  if (stdout === null) return [];
  const members: { pid: number; comm?: string }[] = [];
  for (const line of stdout.split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!row || Number(row[2]) !== pgid || stateOf(row[3]) === 'zombie') continue;
    const comm = row[4].trim();
    members.push({ pid: Number(row[1]), ...(comm ? { comm: comm.split('/').pop() ?? comm } : {}) });
  }
  return members;
}

/** One row of the machine's process table (one-pool phase 26, #222). */
export type ProcessRow = { pid: number; ppid: number; pgid: number; startedMs: number | null; command: string };

/** Test seam for `processTable` (steady-console phase 18, #480): a table, or null for "could not ask". */
export type ProcessTableReader = () => ProcessRow[] | null | Promise<ProcessRow[] | null>;

let tableReader: ProcessTableReader | null = null;

/**
 * Replace the process-table read (tests) — a suite that needs a descendant
 * no signal can end wraps the real table with it. Null restores `ps`.
 * Returns the previous seam.
 */
export function setProcessTableReader(reader: ProcessTableReader | null): ProcessTableReader | null {
  const previous = tableReader;
  tableReader = reader;
  return previous;
}

/** The real table, whatever seam is installed — what a seam wraps. */
export function realProcessTable(): Promise<ProcessRow[] | null> {
  return shellTable();
}

/**
 * Every process on the machine — pid, parent, group, when it started and its
 * whole command line — in ONE `ps`, for the session reaper
 * (`runner/reap.ts`), which tracks a session's descendants while it lives and
 * finds the ones that outlived it. `lstart` is a fixed 24-character stamp, so
 * it sits before the command, which is the rest of the line. Null when `ps`
 * could not answer.
 */
export async function processTable(): Promise<ProcessRow[] | null> {
  if (tableReader) {
    try { return await tableReader(); } catch { return null; }
  }
  return shellTable();
}

async function shellTable(): Promise<ProcessRow[] | null> {
  const stdout = await shellPs(['-A', '-ww', '-o', 'pid=,ppid=,pgid=,lstart=,command=']);
  if (stdout === null) return null;
  const rows: ProcessRow[] = [];
  for (const line of stdout.split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.*)$/.exec(line);
    if (!row) continue;
    const started = Date.parse(row[4]!.replace(/\s+/g, ' '));
    rows.push({
      pid: Number(row[1]), ppid: Number(row[2]), pgid: Number(row[3]),
      startedMs: Number.isFinite(started) ? started : null, command: row[5]!.trim(),
    });
  }
  return rows;
}

/** One row of the CPU table: a process, its parent and group, and the share of one core it is using (percent). */
export type CpuRow = { pid: number; ppid: number; pgid: number; pcpu: number };

/** Test seam for `cpuTable` (steady-console phase 21, N-11): a table, or null for "could not ask". */
export type CpuTableReader = () => CpuRow[] | null | Promise<CpuRow[] | null>;

let cpuReader: CpuTableReader | null = null;

/** Replace the CPU-table read (tests). Null restores `ps`. Returns the previous seam. */
export function setCpuTableReader(reader: CpuTableReader | null): CpuTableReader | null {
  const previous = cpuReader;
  cpuReader = reader;
  return previous;
}

/**
 * Every process on the machine with the CPU it uses — `ps -A -o
 * pid=,ppid=,pgid=,pcpu=`, ONE call — for the load guard's own-load sampler
 * (`OwnLoadSampler`). Null when `ps` could not answer: an unread table is
 * never an empty one.
 */
export async function cpuTable(): Promise<CpuRow[] | null> {
  if (cpuReader) {
    try { return await cpuReader(); } catch { return null; }
  }
  const stdout = await shellPs(['-A', '-o', 'pid=,ppid=,pgid=,pcpu=']);
  if (stdout === null) return null;
  const rows: CpuRow[] = [];
  for (const line of stdout.split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s*$/.exec(line);
    if (row) rows.push({ pid: Number(row[1]), ppid: Number(row[2]), pgid: Number(row[3]), pcpu: Number(row[4]) });
  }
  return rows.length ? rows : null;
}

function parsePs(out: string): PsRow | null {
  const line = out.split('\n').find((row) => row.trim() !== '');
  if (!line) return null;
  // `stat`, `comm`, `rss` and `pcpu` are single tokens; `lstart` is the rest,
  // and it contains spaces ("Sat Aug 22 20:30:07 2026"), so it cannot be split
  // on whitespace and has to stay last.
  const wide = /^\s*(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
  if (wide) {
    const rss = Number(wide[3]);
    const pcpu = Number(wide[4]);
    return {
      stat: wide[1], comm: wide[2], lstart: wide[5].trim(),
      ...(Number.isFinite(rss) ? { rss } : {}),
      ...(Number.isFinite(pcpu) ? { pcpu } : {}),
    };
  }
  // A reader that answers the three-column shape — every test seam written
  // before the two columns were added, and any `ps` that will not print them.
  // Kept rather than migrated: the resources are a decoration, and losing the
  // state, the identity and the start time to gain them would be a bad trade.
  const narrow = /^\s*(\S+)\s+(\S+)\s+(.*)$/.exec(line);
  if (!narrow) return null;
  return { stat: narrow[1], comm: narrow[2], lstart: narrow[3].trim() };
}

/** Does the process exist at all? `EPERM` means it does and is not ours. */
function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The first character of `ps -o stat=` is the state; the rest are flags
 * (`s` session leader, `+` foreground, `N` niced, `<` high priority).
 * `T` is stopped by a signal and `t` is stopped by a tracer — both mean "not
 * scheduled". `Z` is a zombie. Everything else (`R` `S` `I` `D` `U`) runs.
 */
function stateOf(stat: string): ProcessState {
  const head = stat.charAt(0);
  if (head === 'T' || head === 't') return 'stopped';
  if (head === 'Z') return 'zombie';
  return 'running';
}

/** macOS `lstart` ("Sat Aug 22 20:30:07 2026") parses directly. */
function parseStart(lstart: string): number | null {
  const ms = Date.parse(lstart);
  return Number.isFinite(ms) ? ms : null;
}

function store(pid: number, now: number, raw: PsRow | null): Sample | null {
  if (!raw) return null;
  const sample: Sample = {
    at: now,
    state: stateOf(raw.stat),
    comm: raw.comm,
    startedMs: parseStart(raw.lstart),
    ...(raw.rss === undefined ? {} : { rss: raw.rss }),
    ...(raw.pcpu === undefined ? {} : { pcpu: raw.pcpu }),
  };
  cache.set(pid, sample);
  evictStale(now);
  return sample;
}

/**
 * Drop samples nothing will read again.
 *
 * Every entry here is freshness-checked at read time, so a stale one was never
 * *wrong* — it was simply immortal. A pid is a small key and a `Sample` a small
 * value, but the map gained one entry per process this console ever probed:
 * every session, every child, every lane, for the life of the process, and the
 * scheduler probes per lock per scan. Swept on write rather than on a timer, so
 * it costs nothing on an idle console and cannot be a clock that keeps one up.
 */
function evictStale(now: number): void {
  if (cache.size <= PID_CACHE_SOFT) return;
  for (const [pid, sample] of cache) {
    // Anything past its freshness window would be re-probed on the next read
    // anyway; keeping it buys nothing.
    if (now - sample.at > CACHE_MS) cache.delete(pid);
  }
  // Every sample fresh and still over the cap means a genuine burst of live
  // pids. Insertion-order-oldest go, and they simply re-probe if asked again.
  while (cache.size > PID_CACHE_MAX) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

/**
 * Take a sample, synchronously if the reader can and in the background if not.
 *
 * Returns the sample when it was available without waiting (a test seam), and
 * `null` when a probe is now in flight — the caller falls back to whatever it
 * already knows, which is what keeps this off the event loop.
 */
function refresh(pid: number, now: number): Sample | null {
  // A probe already out IS the refresh: asking the reader again would start a
  // second `ps` whose answer nobody keeps. Checked BEFORE the reader runs —
  // checked after, the map deduplicated the bookkeeping and not the
  // subprocess, and a burst of asks on a busy loop spawned one `ps` each until
  // the process ran out of descriptors (control-tower phase 123).
  if (inflight.has(pid)) return null;

  const raw = readPs(pid);
  if (!isThenable(raw)) return store(pid, now, raw);

  const settled = raw.then(
    (row) => store(pid, Date.now(), row),
    // A reader that threw is a reader that could not answer, which is the
    // same fact as `ps` failing: null, never a state.
    () => null,
  ).finally(() => { inflight.delete(pid); });
  inflight.set(pid, settled);
  return null;
}

function isThenable(value: unknown): value is Promise<PsRow | null> {
  return typeof (value as { then?: unknown } | null)?.then === 'function';
}

/** Apply the caller's identity checks to a sample. */
function judge(sample: Sample, options: ProbeOptions): ProcessState {
  if (options.expect && sample.comm !== '' && !options.expect.test(sample.comm)) return 'gone';
  if (options.startedAt != null && sample.startedMs != null) {
    const raw = options.startedAt;
    const claimed = typeof raw === 'number' ? raw
      : raw instanceof Date ? raw.getTime()
      : Date.parse(String(raw));
    if (Number.isFinite(claimed) && Math.abs(claimed - sample.startedMs) > (options.slackMs ?? START_SLACK_MS)) return 'gone';
  }
  return sample.state;
}

/**
 * The awaited probe — the accurate one, for any caller that can afford to wait.
 *
 * `processState` below is the same question asked without blocking, and answers
 * from the cache this fills. Prefer this one wherever the call site is already
 * asynchronous; the synchronous one exists because dozens of call sites are not.
 */
export async function processStateAsync(pid: number, options: ProbeOptions = {}): Promise<ProcessState> {
  if (!Number.isInteger(pid) || pid <= 0) return 'gone';
  if (!exists(pid)) return 'gone';

  const now = Date.now();
  const hit = cache.get(pid);
  if (hit && now - hit.at < CACHE_MS) return judge(hit, options);

  const immediate = refresh(pid, now);
  const sample = immediate ?? (await (inflight.get(pid) ?? Promise.resolve(null)));
  // `kill(0)` says it is there; `ps` could not say more. Existence is the most
  // the probe can prove, and `running` is the safe direction for it.
  return sample ? judge(sample, options) : 'running';
}

/**
 * Warm the sample cache for a set of pids, concurrently, without blocking.
 *
 * The read path's companion to `processState`: a caller that is about to make
 * many synchronous probes can await this first and have every one of them hit
 * a fresh sample. Never throws — a pid that cannot be read is simply not warmed.
 */
export async function warmPids(pids: Iterable<number>): Promise<void> {
  const unique = [...new Set([...pids].filter((pid) => Number.isInteger(pid) && pid > 0))];
  await Promise.all(unique.map((pid) => processStateAsync(pid).catch(() => 'gone' as const)));
}

/**
 * What is this pid doing?
 *
 * The single implementation. `state.ts:pidAlive` and
 * `registry.ts:claudePidAlive` are re-exports built on it, and nothing else in
 * `server/` may call `kill(pid, 0)` or shell `ps` — `test/invariants.test.ts`
 * greps for both.
 */
export function processState(pid: number, options: ProbeOptions = {}): ProcessState {
  if (!Number.isInteger(pid) || pid <= 0) return 'gone';
  if (!exists(pid)) return 'gone';

  const now = Date.now();
  const hit = cache.get(pid);
  if (hit && now - hit.at < CACHE_MS) return judge(hit, options);

  // Stale or missing: start a refresh and answer from what is already known.
  // The previous sample is used even past its TTL — a five-second-old reading
  // of a process that still exists is a far better answer than the `kill(0)`
  // floor, and the fresh one lands before the next read.
  const immediate = refresh(pid, now);
  const sample = immediate ?? hit;
  // `kill(0)` says it is there; `ps` could not say more. Existence is the most
  // the probe can prove, and `running` is the safe direction for it.
  if (!sample) return 'running';
  return judge(sample, options);
}

/**
 * Is there a process to talk to at all?
 *
 * `stopped` counts: a stopped process is very much still there, still holds
 * its files and its session, and must never be treated as free. Callers that
 * need the difference — and every caller deciding whether to WAIT for one does
 * — ask `processState` directly.
 */
export function pidAlive(pid: number, options?: ProbeOptions): boolean {
  return processState(pid, options) !== 'gone';
}

/**
 * Is this process still holding WORK — a session that could still be editing
 * the tree, or one that could be made to?
 *
 * The other half of `pidAlive`, and the difference is the zombie. Every caller
 * asking "is a lane still in flight" wrote `processState(...) !== 'gone'`,
 * which answers a question about EXISTENCE, and a `Z` process very much still
 * exists: it has exited, its files are closed, its work is over, and all that
 * is outstanding is its parent's `wait()`. Counting that as work in flight is
 * how a phase whose session had already exited went on reading `running` — the
 * claim outliving the fact, which is the whole of B2.
 *
 *   `running`  yes — it is scheduled and working.
 *   `stopped`  yes — it is NOT scheduled, but it still holds its files, its
 *              cwd and its session id, and a single `kill -CONT` puts it back
 *              to work. Settling its record would contradict the `kill -CONT`
 *              advice the console prints on the same screen (`orphanAdvice`).
 *   `zombie`   NO — it has exited. Nothing it holds can change again.
 *   `gone`     no.
 *
 * Deliberately NOT the probe used to decide whether something can be SIGNALLED
 * (`signals.ts`) or whether a pid exists at all (`pidAlive`): a zombie is still
 * a member of its process group and its reaping is still someone's job. Those
 * two ask about existence and must keep asking about existence.
 */
export function pidHoldsWork(pid: number, options?: ProbeOptions): boolean {
  const state = processState(pid, options);
  return state === 'running' || state === 'stopped';
}

/**
 * What this process is costing, from the sample the state probe already took.
 *
 * Never shells anything of its own — it reads the cache `processState` fills,
 * so asking is free and asking about a pid nobody has probed answers `null`
 * rather than starting a subprocess on a read path. "I have not looked" and
 * "it is using nothing" are different facts and this returns the first as
 * absence, which is the same posture the rest of this file takes.
 */
/**
 * When the kernel says this pid's process started, from a FRESH sample — or
 * null when nothing sampled it lately (`warmPids` fills the cache). The half of
 * the `(pid, start-time)` identity a caller can RECORD, so a later probe can
 * tell the same process from a stranger holding its recycled pid. Fresh only,
 * because an old sample of this pid may describe the process it was recycled
 * FROM, and recording that would vouch for the wrong one.
 */
export function processStartedMs(pid: number): number | null {
  const sample = cache.get(pid);
  if (!sample || Date.now() - sample.at >= CACHE_MS) return null;
  return sample.startedMs;
}

export function processResources(pid: number): ProcessResources | null {
  const sample = cache.get(pid);
  if (!sample || sample.rss === undefined || sample.pcpu === undefined) return null;
  return { rssKb: sample.rss, cpuPct: sample.pcpu };
}

/** The CLI's own processes, for a probe that only knows what it started. */
export const CLAUDE_COMM = /claude|node|bun/i;

/** Drop cached samples (tests, and any caller that has just signalled a pid). */
export function forgetPid(pid?: number): void {
  if (pid == null) { cache.clear(); inflight.clear(); return; }
  cache.delete(pid);
  inflight.delete(pid);
}

/**
 * One TCP listener on the machine (steady-console phase 18, #480 · N-33): the
 * port, the process holding it and what that process is.
 */
export type Listener = { port: number; pid: number; command: string };

/** Test seam for `listeners()`: an answer, or null for "could not ask". */
export type ListenersReader = () => Listener[] | null | Promise<Listener[] | null>;

let readListeners: ListenersReader = defaultListeners;

/** Replace the listener reader (tests). Returns the previous one so a suite can restore it. */
export function setListenersReader(reader: ListenersReader | null): ListenersReader {
  const previous = readListeners;
  readListeners = reader ?? defaultListeners;
  return previous;
}

/**
 * Every TCP port something listens on, with the pid and command holding it —
 * asked HERE because this file is the one place that asks about a process.
 * A cut §Verification line's dev server that outlived the ladder is named by
 * it (#480), and a line red on `EADDRINUSE` learns who holds the port (N-33).
 * `lsof -nP -iTCP -sTCP:LISTEN`, else `ss -ltnp` where there is no `lsof`;
 * null when neither could answer — "could not read" is never "nothing listens".
 */
export async function listeners(): Promise<Listener[] | null> {
  try {
    return await readListeners();
  } catch {
    return null;
  }
}

function defaultListeners(): Promise<Listener[] | null> {
  return new Promise((resolve) => {
    execFile('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '+c', '0', '-Fpcn'], { encoding: 'utf8', timeout: 5_000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        // `lsof` exits 1 having found nothing (or with a warning beside what it
        // found) — an answer either way; only a missing `lsof` falls through.
        if (!error || typeof (error as { code?: unknown }).code === 'number') {
          resolve(parseLsofListeners(String(stdout ?? '')));
          return;
        }
        execFile('ss', ['-ltnpH'], { encoding: 'utf8', timeout: 5_000, maxBuffer: 8 * 1024 * 1024 },
          (ssError, ssOut) => resolve(ssError ? null : parseSsListeners(String(ssOut))));
      });
  });
}

/** `lsof -F pcn`: a `p<pid>` line, its `c<command>`, then one `n<address>:<port>` per socket. */
export function parseLsofListeners(stdout: string): Listener[] {
  const out: Listener[] = [];
  const seen = new Set<string>();
  let pid = 0;
  let command = '';
  for (const line of stdout.split('\n')) {
    const tag = line.charAt(0);
    const value = line.slice(1).trim();
    if (tag === 'p') { pid = Number(value); command = ''; continue; }
    if (tag === 'c') { command = value; continue; }
    if (tag !== 'n' || !pid) continue;
    const port = Number(/:(\d+)$/.exec(value)?.[1]);
    if (!Number.isInteger(port) || port <= 0) continue;
    const key = `${pid}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ port, pid, command });
  }
  return out;
}

/** `ss -ltnpH`: `LISTEN 0 511 127.0.0.1:3101 0.0.0.0:* users:(("node",pid=1234,fd=20))`. */
export function parseSsListeners(stdout: string): Listener[] {
  const out: Listener[] = [];
  for (const line of stdout.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const port = Number(/:(\d+)$/.exec(cols[3] ?? '')?.[1]);
    if (!Number.isInteger(port) || port <= 0) continue;
    for (const user of line.matchAll(/\("([^"]*)",pid=(\d+)/g)) {
      out.push({ port, pid: Number(user[2]), command: user[1] ?? '' });
    }
  }
  return out;
}

/** Test seam for `cwdOf`: a directory, or null for "could not ask". */
export type CwdReader = (pid: number) => string | null | Promise<string | null>;

let readCwd: CwdReader = defaultCwd;

/** Replace the working-directory reader (tests). Returns the previous one. */
export function setCwdReader(reader: CwdReader | null): CwdReader {
  const previous = readCwd;
  readCwd = reader ?? defaultCwd;
  return previous;
}

/**
 * The working directory of a live process, or null (N-33) — what tells whose
 * a port's holder is: a console's run tree, its verification export, a plan's
 * repository. `/proc/<pid>/cwd` on Linux, `lsof -a -p <pid> -d cwd` elsewhere.
 */
export async function cwdOf(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  try {
    return await readCwd(pid);
  } catch {
    return null;
  }
}

function defaultCwd(pid: number): Promise<string | null> {
  if (process.platform === 'linux') {
    return import('node:fs').then((fs) => {
      try { return fs.readlinkSync(`/proc/${pid}/cwd`); } catch { return null; }
    });
  }
  return new Promise((resolve) => {
    execFile('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 5_000 },
      (error, stdout) => {
        if (error) { resolve(null); return; }
        const line = String(stdout).split('\n').find((row) => row.startsWith('n'));
        resolve(line ? line.slice(1).trim() || null : null);
      });
  });
}

/* ------------------------------------------------------------------ *
 * Who holds a file open (steady-console phase 24, N-29)
 * ------------------------------------------------------------------ */

/** The pids that hold a file open, or `unreadable` when `lsof` could not answer — never read as "nobody" (Rule 1). */
export type FileHolders = number[] | 'unreadable';

/** Test seam for `fileHolders`, as `setPsReader` is for `ps`. */
export type FileHoldersReader = (path: string) => FileHolders | Promise<FileHolders>;

let holdersReader: FileHoldersReader | null = null;

/** Replace the holder read (tests); null restores `lsof`. Returns the previous seam. */
export function setFileHoldersReader(reader: FileHoldersReader | null): FileHoldersReader | null {
  const previous = holdersReader;
  holdersReader = reader;
  return previous;
}

/**
 * The processes that hold `path` open — `lsof -t -- <path>`, asked before the
 * console removes an `index.lock` of its own (N-29). `lsof` exits 1 having
 * found nobody: with nothing printed on either stream that is an empty
 * answer. One that cannot start, times out, or fails with words of its own is
 * `unreadable`, and the lock it asked about stays where it is.
 */
export async function fileHolders(path: string): Promise<FileHolders> {
  if (holdersReader) {
    try { return await holdersReader(path); } catch { return 'unreadable'; }
  }
  return new Promise((resolve) => {
    execFile('lsof', ['-t', '--', path], { encoding: 'utf8', timeout: 5_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        const pids = String(stdout ?? '').split('\n').map((line) => Number(line.trim())).filter((pid) => Number.isInteger(pid) && pid > 0);
        if (!error) { resolve(pids); return; }
        const code = (error as { code?: unknown }).code;
        if (code === 1 && !pids.length && !String(stderr ?? '').trim()) { resolve([]); return; }
        resolve(pids.length ? pids : 'unreadable');
      });
  });
}
