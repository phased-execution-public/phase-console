/**
 * A test runner a session started does not outlive it (one-pool phase 26, #222).
 *
 * Two `node --test` runs from control-tower sessions spun at ~70 % CPU for
 * 8 h 23 min and 41 min after their sessions ended, parented by launchd, and
 * every console's load guard on the laptop counted them. The session's own
 * process group could not have reached them: Claude Code runs each Bash
 * command in a process group OF ITS OWN (measured: the tool's zsh is its own
 * group leader, not a member of the `claude` group the console spawned
 * `detached`), so a background `node --test &` is in that command's group, and
 * once the command's shell exits its parent is pid 1 and nothing names the
 * session it came from.
 *
 * So the reaper remembers. While a session lives it samples the machine's
 * process table (`pid.ts` `processTable`, one `ps` for every live session,
 * every `REAP_SAMPLE_MS`) and records each DESCENDANT of the session's leader
 * — its pid and its start time, which together are an identity a recycled pid
 * cannot fake. When the session ends:
 *
 *  1. its own process group (`-leader`) is ended through the signal ladder —
 *     an MCP server or a subagent left in the `claude` group;
 *  2. every recorded descendant that is still alive with the SAME start time,
 *     now ORPHANED (its parent is pid 1) and a TEST RUNNER
 *     (`testRunnerCommand`) is ended through the ladder with its group.
 *
 *     So is an orphan that was SPAWNED BENEATH a test runner — recorded so
 *     while the runner lived (`Seen.underRunner`): Playwright's `webServer`
 *     children, the e2e tour's fixture console and vite, a catalog server.
 *     Once the runner is gone they are neither a runner nor a runner's
 *     holder, and a usage-limit cut left them on the next attempt's ports
 *     (measured-console phase 13, #421).
 *
 * The rule's exceptions are a session that PARKED — declared
 * `waiting-external`: that is how a phase runs a long suite deliberately
 * detached and waits on its file (the plan's phases 12, 33 and 41), so its
 * jobs are SPARED for `REAP_SPARE_MS`, the longest wait a plan budgets — and
 * a job a WATCH names, whoever ended the session (#409): a park tells the
 * reaper what it waits on (`keep`), and a recorded descendant whose command
 * names the watched file — or a sibling of its stem, the job's log — or whose
 * pid the ref probes is spared for the same window. The console's own in-turn
 * wait checkpoint ends the session with no outcome file, and used to end the
 * very job its park then waited on. The
 * sweep (`sweep`, every `REAP_SWEEP_MS`) is the second pass: an orphan of an
 * ended session that is still there — one the end missed, one that came
 * back, one whose spare ran out — is an orphan OLDER THAN ITS SESSION, and is
 * ended the same way. Nothing that started after its session ended is ever
 * touched, and nothing the reaper did not record while the session lived.
 *
 * Every reap is logged `session.reaped`, naming the pids and their commands.
 *
 * The same record answers what a session LEFT RUNNING (steady-console phase
 * 14, #451 #469 #475): `liveJobsOf`, the fact a kept lane holds its tree on
 * while the job lives, and the job its own resume is told about.
 *
 * A session whose PROCESS outlives its word is one more such job
 * (steady-console phase 15, #503): its input closed with the turn's result in
 * and an outcome recorded, and the CLI still waits on a shell it ran in the
 * background. The spawn resolves without it and hands the leader here
 * (`linger`): it is sampled on, answered by `liveJobsOf` as its session's job,
 * and ended through the ladder with its group at the CLI's own ceiling — or
 * before its phase boards or verifies again (`endLingering`) — logged
 * `session.reaped {when: lingered}`, its orphans judged as `ended` judges them.
 */

import { readFileSync } from 'node:fs';

import { killLadder } from './signals.ts';
import { processTable, type ProcessRow } from '../pid.ts';
import { log } from '../log.ts';

/** How often a live session's descendants are recorded. */
export const REAP_SAMPLE_MS = 30_000;
/** How often the ended sessions' orphans are looked for again. */
export const REAP_SWEEP_MS = 5 * 60_000;
/** How long a PARKED session's detached jobs are spared — the plan's longest wait budget, and some. */
export const REAP_SPARE_MS = 12 * 60 * 60_000;
/** How long an ended session is remembered at all. */
export const REAP_FORGET_MS = 24 * 60 * 60_000;

/**
 * Is this a test runner's command line? The leads that start a suite and are
 * the class #222 measured spinning: `node --test`, vitest, jest, mocha, bats,
 * pytest, playwright — directly or through `npx`/`pnpm exec`/a `node_modules/.bin` path.
 */
export function testRunnerCommand(command: string): boolean {
  const words = command.trim().split(/\s+/).filter(Boolean);
  const base = (word: string): string => word.split('/').pop() ?? '';
  let i = 0;
  while (i < words.length && (WRAPPERS.has(base(words[i]!)) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!) || words[i]!.startsWith('-'))) i++;
  const program = base(words[i] ?? '');
  const rest = words.slice(i + 1);
  const script = rest.find((word) => !word.startsWith('-')) ?? '';
  if (TEST_RUNNERS.has(program)) return true;
  if (/^node\d*$/.test(program)) {
    return rest.some((word) => word === '--test' || word.startsWith('--test='))
      || RUNNER_MODULE.test(script) || TEST_RUNNERS.has(base(script).replace(/\.[cm]?js$/, ''));
  }
  if (/^python\d*(\.\d+)?$/.test(program)) return rest[rest.indexOf('-m') + 1] === 'pytest' && rest.includes('-m');
  if (program === 'bash' || program === 'sh') return TEST_RUNNERS.has(base(script));
  return false;
}

const TEST_RUNNERS = new Set(['vitest', 'jest', 'mocha', 'bats', 'pytest', 'py.test', 'playwright', 'ava']);
/** Words that launch the program after them. */
const WRAPPERS = new Set(['npx', 'pnpm', 'exec', 'yarn', 'bunx', 'env', 'nice', 'nohup', 'time']);
/** A runner's own entry module, run by node. */
const RUNNER_MODULE = /\/node_modules\/(?:vitest|jest|jest-cli|mocha|@playwright\/test|playwright|ava)\//;

/** Every descendant of `leader` in a process table, by parent links. */
export function descendantsOf(rows: readonly ProcessRow[], leader: number): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    const list = children.get(row.ppid);
    if (list) list.push(row);
    else children.set(row.ppid, [row]);
  }
  const out: ProcessRow[] = [];
  const queue = [leader];
  const seen = new Set<number>([leader]);
  while (queue.length) {
    const pid = queue.shift()!;
    for (const child of children.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      out.push(child);
      queue.push(child.pid);
    }
  }
  return out;
}

/**
 * A descendant as recorded: its identity, what it was, and whether a test
 * runner was above it when it was seen (#421) — once that runner is gone, the
 * orphan's own command no longer says so.
 */
type Seen = { startedMs: number | null; command: string; underRunner?: boolean };

type Tracked = {
  leader: number;
  sessionId?: string;
  slug?: string;
  phase?: number | null;
  startedAt: number;
  endedAt?: number;
  /** Spared until — a parked session's detached jobs. */
  spareUntil?: number;
  /** A leader that outlived its settle (#503): ended through the ladder at this instant (ms) if still alive. */
  lingerUntil?: number;
  /** …and whether its session parked, read when it lingered: its jobs spared, as `ended` spares a park's. */
  lingerSpare?: boolean;
  seen: Map<number, Seen>;
};

/** Why a lingering leader was ended (#503): its ceiling, or its phase boarding or verifying again. */
export type LingerEnd = 'ceiling' | 'boarding' | 'verification';

/** What one reap ended. */
export type Reaped = { pid: number; command: string; ending: string };

/**
 * The orphans of an ended session in a process table: recorded descendants
 * still alive with the same start time, parented by pid 1, started before the
 * session ended, that ARE a test runner or hold one below them — the shell a
 * `bash -c "node --test …"` left is the orphan, and the suite is its child.
 * Pure — the rule, without the processes.
 */
export function orphansOf(rows: readonly ProcessRow[], seen: ReadonlyMap<number, Seen>, endedAt: number): ProcessRow[] {
  const same = (row: ProcessRow): boolean => {
    const was = seen.get(row.pid);
    if (!was) return false;
    if (was.startedMs !== null && row.startedMs !== null && Math.abs(was.startedMs - row.startedMs) > 1_000) return false;
    return row.startedMs === null || row.startedMs <= endedAt;
  };
  return rows.filter((row) => row.ppid === 1 && same(row)
    && (testRunnerCommand(row.command) || seen.get(row.pid)?.underRunner === true
      || descendantsOf(rows, row.pid).some((below) => same(below) && testRunnerCommand(below.command))));
}

/**
 * What a watch ref names a job by (#409): the absolute paths it reads — each
 * also as its STEM, `/tmp/p6s3/line7.` for `/tmp/p6s3/line7.exit`, so the job
 * that writes `line7.log` beside it is named too — and the pids it probes
 * (`kill -0 N`, `ps -p N`). Pure.
 */
export function namedByRefs(refs: readonly string[]): { paths: string[]; pids: number[] } {
  const paths = new Set<string>();
  const pids = new Set<number>();
  for (const ref of refs) {
    for (const m of ref.matchAll(/(?:^|[\s'"=>(:])(\/[^\s'";&|)<>]+)/g)) {
      const path = m[1]!.replace(/\\+$/, '');
      if (path.startsWith('/dev/') || path.split('/').filter(Boolean).length < 2) continue;
      paths.add(path);
      const dot = path.lastIndexOf('.');
      if (dot > path.lastIndexOf('/') + 1) paths.add(path.slice(0, dot + 1));
    }
    for (const m of ref.matchAll(/\b(?:kill\s+-0|ps\s+-p)\s+(\d+)\b/g)) pids.add(Number(m[1]));
  }
  return { paths: [...paths], pids: [...pids] };
}

/**
 * The orphans a watch keeps: one whose pid a ref probes, or which — or
 * anything recorded below it — names a watched path. Pure.
 */
export function keptBy(rows: readonly ProcessRow[], seen: ReadonlyMap<number, Seen>, orphans: readonly ProcessRow[], refs: readonly string[]): Set<number> {
  const kept = new Set<number>();
  if (!refs.length) return kept;
  const { paths, pids } = namedByRefs(refs);
  const names = (pid: number, command: string): boolean => pids.includes(pid)
    || paths.some((path) => command.includes(path) || (seen.get(pid)?.command ?? '').includes(path));
  for (const orphan of orphans) {
    if (names(orphan.pid, orphan.command) || descendantsOf(rows, orphan.pid).some((below) => names(below.pid, below.command))) kept.add(orphan.pid);
  }
  return kept;
}

/** A job a session left running, as a kept lane records it (steady-console phase 14). */
export type LiveJob = { pid: number; command: string; startedAt: string | null };

/** One session's span for `liveJobs`: its leader, and when it began and ended (`to` absent while it lives), in ms. */
export type SessionSpan = { leader: number; from: number; to?: number };

/**
 * The jobs a session started that are still alive (steady-console phase 14,
 * #451 #469 #475) — read from the reaper's record and the clock, never from a
 * ref's text alone:
 *  1. every RECORDED descendant alive with the same start time, outside the
 *     leader's own process group (that group ends with the session), and
 *  2. any orphan (parent pid 1) started inside the session's span whose
 *     command names a path the probe names, or whose pid it probes
 *     (`namedByRefs`, stems included) — a job orphaned between two samples
 *     was never recorded, and is the session's all the same.
 * Only the top of each surviving tree is answered: the suite below a
 * recorded shell is the same job. Pure.
 */
export function liveJobs(rows: readonly ProcessRow[], seen: ReadonlyMap<number, Seen>, span: SessionSpan, refs: readonly string[] = []): ProcessRow[] {
  const outside = (row: ProcessRow): boolean => row.pid !== span.leader && row.pgid !== span.leader;
  const jobs = new Map<number, ProcessRow>();
  for (const row of rows) {
    const was = seen.get(row.pid);
    if (!was || !outside(row)) continue;
    if (was.startedMs !== null && row.startedMs !== null && Math.abs(was.startedMs - row.startedMs) > 1_000) continue;
    jobs.set(row.pid, row);
  }
  const { paths, pids } = namedByRefs(refs);
  if (paths.length || pids.length) {
    const inSpan = (row: ProcessRow): boolean => row.startedMs !== null && row.startedMs >= span.from - 1_000
      && (span.to === undefined || row.startedMs <= span.to + 1_000);
    for (const row of rows) {
      if (row.ppid !== 1 || jobs.has(row.pid) || !outside(row) || !inSpan(row)) continue;
      if (pids.includes(row.pid) || paths.some((path) => row.command.includes(path))) jobs.set(row.pid, row);
    }
  }
  return [...jobs.values()].filter((row) => !jobs.has(row.ppid));
}

export type ReaperDeps = {
  table?: () => Promise<ProcessRow[] | null>;
  /** Ends one process and its group; the ladder with no interrupt rung by default. */
  end?: (pid: number) => Promise<string>;
  now?: () => number;
};

/** The reaper. One per process: every session this console spawns, in one table read. */
export class SessionReaper {
  private readonly sessions = new Map<number, Tracked>();
  /** The watch refs each session's park named, by session id — kept apart, so a keep may come before or after its session is seen (#409). */
  private readonly keeps = new Map<string, { refs: Set<string>; at: number }>();
  private timer: NodeJS.Timeout | null = null;
  private lastSweep = 0;
  private readonly deps: ReaperDeps;

  constructor(deps: ReaperDeps = {}) {
    this.deps = deps;
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private table(): Promise<ProcessRow[] | null> {
    return (this.deps.table ?? processTable)().catch(() => null).then((rows) => {
      if (rows) this.lastTable = { rows, at: this.now() };
      return rows;
    });
  }

  /** The last process table read, and when — `liveJobsOf` reuses one at most `REAP_SAMPLE_MS` old. */
  private lastTable: { rows: readonly ProcessRow[]; at: number } | null = null;

  /**
   * Which of these recorded jobs still run — the same pid with the same start
   * time (steady-console phase 14, #475). Read from the process table alone,
   * so a keep recorded before a console restart is still answered for. A table
   * `ps` could not give answers every job alive: the rule's default is the
   * keep, until a reading says otherwise.
   */
  async stillRunning(jobs: readonly LiveJob[]): Promise<LiveJob[]> {
    if (!jobs.length) return [];
    const cached = this.lastTable && this.now() - this.lastTable.at <= REAP_SAMPLE_MS ? this.lastTable.rows : null;
    const table = cached ?? await this.table();
    if (!table) return [...jobs];
    return jobs.filter((job) => table.some((row) => row.pid === job.pid && (job.startedAt === null || row.startedMs === null
      || Math.abs(Date.parse(job.startedAt) - row.startedMs) <= 1_000)));
  }

  /**
   * The jobs session `sessionId` started that are still alive (steady-console
   * phase 14, #451 #469 #475): `liveJobs` over every leader that ran under the
   * id — a resume keeps its session's id — with `probe` (the refs a park
   * names; by default the ones `keep` was told) naming what an orphan the
   * samples missed would carry. Read from one process table at most
   * `REAP_SAMPLE_MS` old. Empty when the reaper never saw the session (a
   * console restarted since): it answers only for what it recorded.
   */
  async liveJobsOf(sessionId: string | null | undefined, probe?: readonly string[]): Promise<LiveJob[]> {
    if (!sessionId) return [];
    const sessions = [...this.sessions.values()].filter((session) => session.sessionId === sessionId);
    if (!sessions.length) return [];
    const cached = this.lastTable && this.now() - this.lastTable.at <= REAP_SAMPLE_MS ? this.lastTable.rows : null;
    const table = cached ?? await this.table();
    if (!table) return [];
    const refs = probe ?? this.keptRefs(sessionId);
    const out = new Map<number, LiveJob>();
    for (const session of sessions) {
      const span: SessionSpan = { leader: session.leader, from: session.startedAt, ...(session.endedAt !== undefined ? { to: session.endedAt } : {}) };
      const found = liveJobs(table, session.seen, span, refs);
      // A leader that outlived its settle is its session's job (#503), and the
      // shell it waits on below it is the same job: the top is answered.
      const self = session.lingerUntil !== undefined && session.endedAt === undefined ? this.leaderRow(session, table) : null;
      for (const row of self ? [self, ...found.filter((job) => job.ppid !== self.pid)] : found) {
        out.set(row.pid, { pid: row.pid, command: row.command.slice(0, 200), startedAt: row.startedMs === null ? null : new Date(row.startedMs).toISOString() });
      }
    }
    return [...out.values()];
  }

  /** The session's leader in a table, by pid and a start inside its first seconds — never a recycled pid. */
  private leaderRow(session: Tracked, table: readonly ProcessRow[]): ProcessRow | null {
    const row = table.find((one) => one.pid === session.leader);
    if (!row) return null;
    return row.startedMs === null || Math.abs(row.startedMs - session.startedAt) <= 60_000 ? row : null;
  }

  private end(pid: number): Promise<string> {
    return (this.deps.end ?? ((id: number) => killLadder(id, { interrupt: false, killAfterMs: 5_000 })))(pid);
  }

  /** A session's leader is up: record its descendants from now on. */
  begin(leader: number, facts: { sessionId?: string; slug?: string; phase?: number | null } = {}): void {
    if (!Number.isInteger(leader) || leader <= 1) return;
    this.sessions.set(leader, { leader, ...facts, startedAt: this.now(), seen: new Map() });
    this.arm();
  }

  /** Record every live session's descendants now. */
  async observe(rows?: readonly ProcessRow[] | null): Promise<void> {
    const live = [...this.sessions.values()].filter((session) => session.endedAt === undefined);
    if (!live.length) return;
    if (rows) this.lastTable = { rows, at: this.now() };
    const table = rows ?? await this.table();
    if (!table) return;
    for (const session of live) {
      const below = descendantsOf(table, session.leader);
      const byPid = new Map(below.map((row) => [row.pid, row]));
      // Was a test runner above it, between it and the leader (#421)?
      const underRunner = (row: ProcessRow): boolean => {
        for (let up = byPid.get(row.ppid); up; up = byPid.get(up.ppid)) if (testRunnerCommand(up.command)) return true;
        return false;
      };
      for (const row of below) {
        const was = session.seen.get(row.pid);
        if (!was) session.seen.set(row.pid, { startedMs: row.startedMs, command: row.command, ...(underRunner(row) ? { underRunner: true } : {}) });
        else if (!was.underRunner && underRunner(row)) was.underRunner = true;
      }
    }
  }

  /**
   * A park names what it waits on (#409): the jobs of session `sessionId`
   * that these refs name are spared — by `ended` and by the sweep — for
   * `REAP_SPARE_MS` from the session's end, whoever ended it. Called by the
   * runner whenever it parks a phase on refs, the console's own checkpoint
   * included; the order against the session's close does not matter.
   */
  keep(sessionId: string | null | undefined, refs: readonly (string | null | undefined)[]): void {
    if (!sessionId) return;
    const named = refs.filter((ref): ref is string => typeof ref === 'string' && ref.length > 0);
    if (!named.length) return;
    const entry = this.keeps.get(sessionId) ?? { refs: new Set<string>(), at: this.now() };
    for (const ref of named) entry.refs.add(ref);
    entry.at = this.now();
    this.keeps.set(sessionId, entry);
  }

  /**
   * The session's leader has exited: end what is left of its group, and its
   * orphaned test runners unless it parked (`spare`). Answers what was ended.
   */
  async ended(leader: number, opts: { spare?: boolean } = {}): Promise<Reaped[]> {
    const session = this.sessions.get(leader);
    // Once: a lingering leader the reaper ended itself has been judged (#503).
    if (!session || session.endedAt !== undefined) return [];
    session.endedAt = this.now();
    // A lingering session's park was read when it lingered: the runner has consumed the file since.
    const spare = opts.spare === true || session.lingerSpare === true;
    delete session.lingerUntil;
    if (spare) session.spareUntil = session.endedAt + REAP_SPARE_MS;
    const reaped: Reaped[] = [];
    const table = await this.table();
    // The leader's own group — whatever stayed in the `claude` group.
    const members = (table ?? []).filter((row) => row.pgid === leader && row.pid !== leader);
    if (members.length) {
      const ending = await this.end(leader);
      for (const row of members) reaped.push({ pid: row.pid, command: row.command.slice(0, 200), ending });
    }
    if (!spare && table) reaped.push(...await this.reapOrphans(session, table));
    this.report(session, reaped, 'ended');
    return reaped;
  }

  /**
   * A session's leader outlived its settle (steady-console phase 15, #503):
   * its input closed with its word recorded, and the CLI still waits on what it
   * ran in the background. The reaper owns it from here — it is sampled on,
   * `liveJobsOf` answers it as its session's job, and once `until` passes it is
   * ended through the ladder with its group (`endLingering`). `spare` is the
   * park `ended` would have read at its close.
   */
  linger(leader: number, until: number, opts: { spare?: boolean } = {}): void {
    const session = this.sessions.get(leader);
    if (!session || session.endedAt !== undefined) return;
    session.lingerUntil = until;
    if (opts.spare) session.lingerSpare = true;
    this.arm();
  }

  /**
   * End a lingering leader now (#503) — at its ceiling, or before its phase
   * boards or verifies again, so a resume never meets its previous process:
   * the leader and its group through the ladder, then what it left judged as
   * `ended` judges it, once it is gone and its jobs are orphans. Logged
   * `session.reaped {when: lingered, why}`. Nothing when it never lingered, or
   * has ended already.
   */
  async endLingering(leader: number, why: LingerEnd): Promise<Reaped[]> {
    const session = this.sessions.get(leader);
    if (!session || session.endedAt !== undefined || session.lingerUntil === undefined) return [];
    // Ended first, so a close that lands meanwhile finds it judged once.
    session.endedAt = this.now();
    delete session.lingerUntil;
    if (session.lingerSpare) session.spareUntil = session.endedAt + REAP_SPARE_MS;
    const before = await this.table();
    const self = before ? this.leaderRow(session, before) : null;
    const reaped: Reaped[] = [];
    if (self) {
      const group = before!.filter((row) => row.pid === leader || row.pgid === leader);
      const ending = await this.end(leader);
      for (const row of group) reaped.push({ pid: row.pid, command: row.command.slice(0, 200), ending });
    }
    const after = session.lingerSpare ? null : await this.table();
    if (after) reaped.push(...await this.reapOrphans(session, after));
    this.report(session, reaped, 'lingered', why);
    return reaped;
  }

  /** The lingering leaders whose ceiling has passed, ended — on every sample. */
  private async endDueLingerers(): Promise<void> {
    const now = this.now();
    for (const session of [...this.sessions.values()]) {
      if (session.lingerUntil === undefined || session.endedAt !== undefined || now < session.lingerUntil) continue;
      await this.endLingering(session.leader, 'ceiling');
    }
  }

  /** The second pass: orphans of ended sessions still there, older than their session. */
  async sweep(): Promise<Reaped[]> {
    const now = this.now();
    this.lastSweep = now;
    for (const [leader, session] of this.sessions) {
      if (session.endedAt !== undefined && now - session.endedAt > REAP_FORGET_MS) this.sessions.delete(leader);
    }
    for (const [id, entry] of this.keeps) if (now - entry.at > REAP_FORGET_MS) this.keeps.delete(id);
    const due = [...this.sessions.values()].filter((session) => session.endedAt !== undefined && !(session.spareUntil && session.spareUntil > now));
    if (!due.length) return [];
    const table = await this.table();
    if (!table) return [];
    const all: Reaped[] = [];
    for (const session of due) {
      const reaped = await this.reapOrphans(session, table);
      this.report(session, reaped, 'sweep');
      all.push(...reaped);
    }
    return all;
  }

  private async reapOrphans(session: Tracked, table: readonly ProcessRow[]): Promise<Reaped[]> {
    const out: Reaped[] = [];
    const orphans = orphansOf(table, session.seen, session.endedAt ?? this.now());
    // A watched job is spared until the spare window from its session's end runs out (#409).
    const refs = session.sessionId ? [...(this.keeps.get(session.sessionId)?.refs ?? [])] : [];
    const spared = (session.endedAt ?? this.now()) + REAP_SPARE_MS > this.now()
      ? keptBy(table, session.seen, orphans, refs) : new Set<number>();
    if (spared.size) this.reportSpared(session, orphans.filter((row) => spared.has(row.pid)), refs);
    for (const row of orphans) {
      if (spared.has(row.pid)) continue;
      const ending = await this.end(row.pid);
      session.seen.delete(row.pid);
      out.push({ pid: row.pid, command: row.command.slice(0, 200), ending });
    }
    return out;
  }

  private report(session: Tracked, reaped: readonly Reaped[], when: 'ended' | 'sweep' | 'lingered', why?: LingerEnd): void {
    if (!reaped.length) return;
    log.warn('session.reaped', {
      when, ...(why ? { why } : {}), leader: session.leader,
      ...(session.sessionId ? { sessionId: session.sessionId } : {}),
      ...(session.slug ? { slug: session.slug } : {}),
      ...(session.phase !== undefined && session.phase !== null ? { phase: session.phase } : {}),
      pids: reaped.map((row) => row.pid), commands: reaped.map((row) => row.command), endings: reaped.map((row) => row.ending),
    });
  }

  /** Once per job: why a job a watch names was left running (#409). */
  private readonly sparedSaid = new Set<number>();

  private reportSpared(session: Tracked, rows: readonly ProcessRow[], refs: readonly string[]): void {
    const fresh = rows.filter((row) => !this.sparedSaid.has(row.pid));
    if (!fresh.length) return;
    for (const row of fresh) this.sparedSaid.add(row.pid);
    log.info('reap.spared', {
      leader: session.leader,
      ...(session.sessionId ? { sessionId: session.sessionId } : {}),
      ...(session.slug ? { slug: session.slug } : {}),
      pids: fresh.map((row) => row.pid), commands: fresh.map((row) => row.command.slice(0, 200)), watch: refs.slice(0, 8),
    });
  }

  /** Keep sampling while anything is tracked; sweep on the slower clock. */
  private arm(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void (async () => {
        await this.observe();
        await this.endDueLingerers();
        if (this.now() - this.lastSweep >= REAP_SWEEP_MS) await this.sweep();
        if (!this.sessions.size) this.stop();
      })().catch((error) => log.warn('session.reap-failed', { error: String(error) }));
    }, REAP_SAMPLE_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The refs a session's parks named — for a test, and for nothing else. */
  keptRefs(sessionId: string): string[] {
    return [...(this.keeps.get(sessionId)?.refs ?? [])];
  }

  /**
   * Which session's tree this process was seen in (steady-console phase 18,
   * N-33): the plan and phase of the session whose descendants held it — the
   * same pid with the same start time — or null. What names the owner of a
   * port a §Verification line found taken.
   */
  recordedBy(pid: number, startedMs: number | null): { leader: number; slug?: string; phase?: number | null } | null {
    for (const session of this.sessions.values()) {
      const seen = session.seen.get(pid);
      if (!seen || (startedMs !== null && seen.startedMs !== null && seen.startedMs !== startedMs)) continue;
      return {
        leader: session.leader,
        ...(session.slug ? { slug: session.slug } : {}),
        ...(session.phase !== undefined ? { phase: session.phase } : {}),
      };
    }
    return null;
  }

  /**
   * Every descendant recorded under a live session (steady-console phase 21,
   * N-11) — the processes the load guard counts as this console's own even
   * after a parent exit has handed them to init.
   */
  recordedPids(): number[] {
    const out = new Set<number>();
    for (const session of this.sessions.values()) {
      // A live session's tree, and the detached jobs a parked one was spared for.
      if (session.endedAt !== undefined && !(session.spareUntil !== undefined && session.spareUntil > this.now())) continue;
      out.add(session.leader);
      for (const pid of session.seen.keys()) out.add(pid);
    }
    return [...out];
  }

  /** What is tracked — for a test, and for nothing else. */
  tracked(leader: number): ReadonlyMap<number, Seen> | undefined {
    return this.sessions.get(leader)?.seen;
  }
}

/**
 * Did the session that wrote this outcome file PARK — declare
 * `waiting-external`, the shape of a deliberately detached job waited on?
 * Read at the session's close, before the runner consumes the file. Anything
 * unreadable is "no": the rule's default is the reap.
 */
export function parkedOutcome(file: string | undefined): boolean {
  if (!file) return false;
  try {
    const outcome = JSON.parse(readFileSync(file, 'utf8')) as { status?: unknown };
    return outcome?.status === 'waiting-external';
  } catch {
    return false;
  }
}

/** The process's one reaper. */
export const sessionReaper = new SessionReaper();
