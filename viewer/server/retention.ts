/**
 * One table for every sink this console writes.
 *
 * Before this module the policy existed, but scattered: `log.ts` rotated its
 * own file, `sessions/registry.ts` swept its own records, `state.ts` pruned run
 * records — and transcripts, task ledgers, outcomes, the ignored pile, folded
 * git traces, the supervisor's stdio and the message ledger grew forever with
 * nobody owning the question. "How long is this kept" had a different answer
 * per sink, none of them written down, and "what is using my disk" had no
 * answer at all.
 *
 * **The planner is pure and the executor is separate.** `planRetention` takes
 * an inventory and a clock and returns a list of actions; `applyRetention`
 * performs them. That split is why every row of the table can be asserted on a
 * fake clock in milliseconds, and why the Settings card can show an operator
 * exactly what the next sweep would do before it does it.
 *
 * **Three verbs, chosen per sink, and the choice is the design:**
 *
 * - `delete` — for a file nothing is writing to. The task inbox, an aged
 *   outcome, a raw git-trace leftover, a rotated message ledger.
 * - `rotate` — `rename` to `.1`, for a file whose writer opens it fresh each
 *   time. Cheap and atomic, and safe precisely because nobody holds a
 *   descriptor across it.
 * - `truncate` — copy-truncate, for a file whose writer holds a descriptor for
 *   the life of the process. This is the supervisor's stdout and stderr, opened
 *   ONCE by launchd. Rotating those with `rename` leaves launchd writing to an
 *   unlinked inode: the console keeps logging, the log file stays empty
 *   forever, and nothing anywhere reports an error. Only `ftruncate` on the
 *   same inode keeps the writer's next line.
 *
 * And one non-verb, `oversized`, which acts on nothing. The ruling ledger IS
 * the record and is never pruned; the console log is rotated by the writer that
 * owns it. For both, the honest thing a sweep can do is say the number out
 * loud, so an operator sees it on the card rather than discovering it as a
 * full disk.
 *
 * **A sidecar ages with its run record, never with its own mtime.** A
 * transcript written once at the start of a run is by definition older than the
 * run; aging it on its own clock would delete the transcript of a run whose
 * record is still being kept, which is the evidence-losing failure this whole
 * phase exists to prevent.
 */

import {
  closeSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, join } from 'node:path';

import { LOG_GENERATIONS, log } from './log.ts';
import { isOpenStep, readLedger } from './human-steps.ts';
import { runSidecarId } from './runner/run-paths.ts';
import { RETENTION_DEFAULTS, type RetentionPolicy, type RetentionSink, sanitiseRetention } from './retention-policy.ts';

// The table and its coercion are a leaf both this module and `config.ts` read;
// re-exported here so a caller has one spelling to import.
export { RETENTION_DEFAULTS, sanitiseRetention };
export type { RetentionPolicy, RetentionSink };

/**
 * How often the sweep runs. Daily, because nothing in the table moves faster:
 * the two sinks that can grow quickly are bounded by SIZE, and a size bound
 * crossed at noon costs one day of a bigger file rather than a full disk.
 */
export const RETENTION_SWEEP_MS = 24 * 60 * 60_000;

/* ------------------------------------------------------------------ *
 * The inventory
 * ------------------------------------------------------------------ */

export type InventoryFile = {
  sink: RetentionSink;
  path: string;
  bytes: number;
  /** The clock this file is aged by — its own mtime, or its run record's. */
  at: number;
  /** The plan, for the per-plan caps. */
  slug?: string;
  /** The run, so a sidecar can be found from its record. */
  runId?: string;
  /** A live run is never a candidate, whatever the clock says. */
  live?: boolean;
  finished?: boolean;
  /** Set on the `run-<id>.json` record itself, so the cap counts runs once. */
  record?: boolean;
  /** A kept run worktree whose size is not known yet — counted as 0 bytes until it is. */
  unmeasured?: boolean;
  /** `run-worktrees` only — the size lookup says this tree hit the `du` ceiling (steady-console phase 7, N-61). */
  tooLarge?: boolean;
  /** An append-only ledger pruned row by row: its oldest row's time (ms), read off its first line. */
  oldestAt?: number;
};

export type RetentionInventory = { files: InventoryFile[] };

export type RetentionScan = {
  /** `INSTANCE_STATE_DIR` — console.log, the supervisor stdio, sessions/, git-trace/. */
  instanceDir: string;
  /** `consoleRunsDir(root)` — one directory per plan. `null` with no source directory open. */
  runsDir: string | null;
  /** `<stateHome>/fleet` — Pro; the supervisor's own log. */
  fleetDir?: string | null;
  /** Live run ids by slug. A run a process is driving is never a candidate. */
  live?: Record<string, readonly string[]>;
  /**
   * `<root>/.worktrees/runs` — where the `project` worktree root keeps each
   * plan's run trees, `<slug>/<runId>/`. The `state` root's trees are found in
   * `runsDir` itself, under `<slug>/worktrees/<runId>/`.
   */
  projectWorktrees?: string | null;
  /**
   * A kept tree's size in bytes, or `undefined` when it is not known yet. A
   * LOOKUP, never a measurement: a kept superproject mirror is gigabytes and
   * tens of thousands of files, so the caller measures off the loop
   * (`keptTreeBytes`) and this walk only asks what is known. `live` says the
   * tree's run is being driven — its size is the last known one, never a new
   * scan (control-tower phase 112, #171).
   */
  treeBytes?: (dir: string, facts?: { live: boolean }) => number | undefined;
  /** Whether a tree's last scan hit the ceiling and is being left alone (`treeDiskTooLarge`). */
  tooLarge?: (dir: string) => boolean;
};

/**
 * Kept run worktrees' sizes, as last measured (control-tower phase 56, #75).
 *
 * The retention inventory counted only run SIDECARS, so a console whose
 * `runs/` held 2.8 GB of kept checkouts reported 170 MB against a 2 GiB cap.
 * A tree's size comes from `measure` (`du -sk` through the command seam) run
 * in the background, one tree at a time, and is remembered against the
 * directory's mtime; a read that finds none yet answers `undefined` and the
 * next report has it. A finished run's kept tree does not change, so one
 * measurement is usually its last.
 *
 * 🔴 …which is why a tree that IS changing is not measured at all
 * (control-tower phase 112, #171). The inventory also lists a live run's
 * mirror, whose mtime moves for as long as a session writes into it, and the
 * guard against a second scan was per DIRECTORY — so a mirror's repositories
 * were scanned side by side, back to back, three `du` at once at load 279. A
 * tree whose run is `live`, or whose mtime moved inside `TREE_QUIET_MS`, keeps
 * the size it last had; and at most ONE measurement is in flight across every
 * tree (the measurer, `treeDisk`, holds the same line console-wide).
 */
const treeSizes = new Map<string, { bytes: number; mtime: number }>();
let measuring: string | null = null;

/** How long a tree must sit unwritten before its size is worth a scan. */
export const TREE_QUIET_MS = 10 * 60_000;

export function keptTreeBytes(
  dir: string, measure: (dir: string) => Promise<number | undefined>,
  opts: { live?: boolean; now?: number } = {},
): number | undefined {
  let mtime: number;
  try { mtime = statSync(dir).mtimeMs; } catch { treeSizes.delete(dir); return undefined; }
  const held = treeSizes.get(dir);
  if (held?.mtime === mtime) return held.bytes;
  if (opts.live || (opts.now ?? Date.now()) - mtime < TREE_QUIET_MS) return held?.bytes;
  if (measuring === null) {
    measuring = dir;
    void measure(dir)
      .then((bytes) => { if (bytes !== undefined) treeSizes.set(dir, { bytes, mtime }); })
      .catch(() => undefined)
      .finally(() => { measuring = null; });
  }
  return held?.bytes;
}

function sizeOf(path: string): { bytes: number; at: number } | null {
  try {
    const stat = statSync(path);
    return { bytes: stat.size, at: stat.mtimeMs };
  } catch {
    return null;
  }
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** A run id as the run files spell it — the same 8..32 hex `state.ts` uses. */
const RUN_FILE = /^run-([0-9a-f]{8,32})\.json$/;

function push(files: InventoryFile[], file: InventoryFile | null): void {
  if (file) files.push(file);
}

function plain(sink: RetentionSink, path: string, extra: Partial<InventoryFile> = {}): InventoryFile | null {
  const stat = sizeOf(path);
  return stat ? { sink, path, bytes: stat.bytes, at: stat.at, ...extra } : null;
}

/**
 * Walk the console's directories and report every file a policy row names.
 *
 * Reads sizes and times only — never content, with one exception: a run record
 * is opened to learn whether the run is finished and when it last moved, which
 * is the clock its sidecars age by.
 */
export function collectRetention(scan: RetentionScan): RetentionInventory {
  const files: InventoryFile[] = [];
  // Each plan's run clocks, for the kept trees that age with their run.
  const runClocks = new Map<string, { recordAt: Map<string, number>; finished: Map<string, boolean>; liveIds: Set<string> }>();

  // ---- the instance directory
  push(files, plain('console-log', join(scan.instanceDir, 'console.log')));
  push(files, plain('console-log', join(scan.instanceDir, 'console.log.1')));
  // The writer's compressed generations (steady-console phase 7, N-60/N-61): counted in the sink's
  // bytes, never flagged — the planner reads only the live file's name.
  for (let n = 2; n <= LOG_GENERATIONS; n += 1) {
    push(files, plain('console-log', join(scan.instanceDir, `console.log.${n}.gz`)));
  }
  for (const name of ['console.out.log', 'console.err.log']) {
    push(files, plain('supervisor-stdio', join(scan.instanceDir, name)));
  }

  const sessionsDir = join(scan.instanceDir, 'sessions');
  for (const name of listDir(sessionsDir)) {
    if (!name.endsWith('.events.ndjson')) continue;
    const sessionId = name.slice(0, -'.events.ndjson'.length);
    push(files, plain('session-events', join(sessionsDir, name), {
      // `live` here means "the record it belongs to is still on disk" — an
      // events log is pruned WITH its record, never before it.
      live: existsSync(join(sessionsDir, `${sessionId}.json`)),
    }));
  }

  const consoleTraceDir = join(scan.instanceDir, 'git-trace', 'console');
  for (const name of listDir(consoleTraceDir)) {
    push(files, plain('git-trace', join(consoleTraceDir, name)));
  }

  // The crash ledger bounds its own length; the heap snapshots beside it do
  // not, and each one is the size of the heap that wrote it.
  // The lock history ledger (#24): the live file, and the copy its last rotation left.
  push(files, plain('locks', join(scan.instanceDir, 'locks.ndjson')));
  push(files, plain('locks', join(scan.instanceDir, 'locks.ndjson.1')));
  // The human-step ledger (control-tower phase 41): the live file and the copy
  // its last rotation left, which its reader still folds in.
  push(files, plain('human-steps', join(scan.instanceDir, 'human-steps.ndjson')));
  push(files, plain('human-steps', join(scan.instanceDir, 'human-steps.ndjson.1')));
  push(files, plain('grants', join(scan.instanceDir, 'grants.ndjson')));
  push(files, plain('grants', join(scan.instanceDir, 'grants.ndjson.1')));
  push(files, plain('handled', join(scan.instanceDir, 'handled.ndjson')));
  push(files, plain('handled', join(scan.instanceDir, 'handled.ndjson.1')));
  // …and the sessions' own file beside it, rotated the same way.
  push(files, plain('handled', join(scan.instanceDir, 'handled-sessions.ndjson')));
  push(files, plain('handled', join(scan.instanceDir, 'handled-sessions.ndjson.1')));
  // What a person attached to an item (control-tower phase 133), one file per
  // content hash.
  const evidenceDir = join(scan.instanceDir, 'turn-evidence');
  for (const name of listDir(evidenceDir)) {
    if (/^[0-9a-f]{64}$/.test(name)) push(files, plain('turn-evidence', join(evidenceDir, name)));
  }
  push(files, plain('crashes', join(scan.instanceDir, 'crashes.json')));
  const diagDir = join(scan.instanceDir, 'diag');
  for (const name of listDir(diagDir)) {
    push(files, plain('crashes', join(diagDir, name)));
  }

  // ---- one directory per plan
  for (const slug of scan.runsDir ? listDir(scan.runsDir) : []) {
    const planDir = join(scan.runsDir as string, slug);
    let entries: string[];
    try {
      if (!statSync(planDir).isDirectory()) continue;
      entries = readdirSync(planDir).sort();
    } catch {
      continue;
    }
    const liveIds = new Set(scan.live?.[slug] ?? []);

    // The records first: their clock is what every sidecar ages by.
    const recordAt = new Map<string, number>();
    const finished = new Map<string, boolean>();
    runClocks.set(slug, { recordAt, finished, liveIds });
    for (const name of entries) {
      const id = RUN_FILE.exec(name)?.[1];
      if (!id) continue;
      const path = join(planDir, name);
      const stat = sizeOf(path);
      if (!stat) continue;
      let at = stat.at;
      let done = false;
      try {
        const state = JSON.parse(readFileSync(path, 'utf8')) as { status?: string; updatedAt?: string; createdAt?: string };
        done = state.status === 'finished';
        const stamp = Date.parse(state.updatedAt ?? state.createdAt ?? '');
        if (Number.isFinite(stamp)) at = stamp;
      } catch {
        // An unreadable record is evidence of something worth looking at: it is
        // reported, and `finished` stays false, so nothing sweeps it.
      }
      recordAt.set(id, at);
      finished.set(id, done);
      files.push({
        sink: 'run-records',
        path,
        bytes: stat.bytes,
        at,
        slug,
        runId: id,
        live: liveIds.has(id),
        finished: done,
        record: true,
      });
    }

    for (const name of entries) {
      const path = join(planDir, name);
      if (RUN_FILE.test(name)) continue;

      if (name === 'rulings.ndjson') {
        push(files, plain('rulings', path, { slug }));
        continue;
      }
      if (name === 'messages.ndjson' || name === 'messages.ndjson.1') {
        push(files, plain('messages', path, { slug }));
        continue;
      }
      if (name === 'tasks') {
        for (const leaf of listDir(path)) push(files, plain('task-inbox', join(path, leaf), { slug }));
        continue;
      }
      if (name === 'outcomes') {
        for (const leaf of listDir(path)) {
          const inner = join(path, leaf);
          if (leaf === 'ignored') {
            for (const deep of listDir(inner)) push(files, plain('outcome-inbox', join(inner, deep), { slug }));
            continue;
          }
          push(files, plain('outcome-inbox', inner, { slug }));
        }
        continue;
      }
      if (name === 'worktrees') {
        // The `state` worktree root's run trees: `worktrees/<runId>/`.
        for (const runId of listDir(path)) keptTree(files, scan, join(path, runId), slug, runId);
        continue;
      }
      if (name === 'git-trace') {
        // `git-trace/<runId>/` — raw Trace2 files the drain has not folded.
        for (const runId of listDir(path)) {
          const inner = join(path, runId);
          for (const leaf of listDir(inner)) {
            push(files, plain('git-trace', join(inner, leaf), { slug, runId, live: liveIds.has(runId) }));
          }
        }
        continue;
      }

      // A run sidecar: `run-<id>.jsonl`, the replays (`run-<id>.log.jsonl`,
      // `run-<id>.pN.log.jsonl`) and their archives (`.old`, `.full-<stamp>`),
      // `run-<id>-pN-tasks.ndjson`, `run-<id>-pN-outcome.json`,
      // `run-<id>.git.ndjson` — `runSidecarId`, the one pattern `pruneRuns` and
      // the debug bundle read too. The id is matched EXACTLY — a prefix match
      // takes the files of a run whose id merely starts the same way.
      const id = runSidecarId(name);
      if (!id) continue;
      const stat = sizeOf(path);
      if (!stat) continue;
      files.push({
        sink: 'run-records',
        path,
        bytes: stat.bytes,
        at: recordAt.get(id) ?? stat.at,
        slug,
        runId: id,
        live: liveIds.has(id),
        // A sidecar with no record left is an orphan: the record was swept and
        // this outlived it, so it is as finished as anything gets.
        finished: finished.get(id) ?? true,
      });
    }
  }

  // ---- the `project` worktree root: `<root>/.worktrees/runs/<slug>/<runId>/`
  for (const slug of scan.projectWorktrees ? listDir(scan.projectWorktrees) : []) {
    const home = join(scan.projectWorktrees as string, slug);
    for (const runId of listDir(home)) keptTree(files, scan, join(home, runId), slug, runId);
  }

  return { files };

  /** One run's checkout directory, aged by its run record like a sidecar. */
  function keptTree(into: InventoryFile[], from: RetentionScan, dir: string, slug: string, runId: string): void {
    let at: number;
    try {
      const stat = statSync(dir);
      if (!stat.isDirectory()) return;
      at = stat.mtimeMs;
    } catch {
      return;
    }
    const clocks = runClocks.get(slug);
    // Live first, and handed to the lookup: a tree a run is writing into is
    // never the subject of a new scan (#171).
    const live = clocks?.liveIds.has(runId) ?? (from.live?.[slug] ?? []).includes(runId);
    const bytes = from.treeBytes?.(dir, { live });
    into.push({
      sink: 'run-worktrees',
      path: dir,
      bytes: bytes ?? 0,
      at: clocks?.recordAt.get(runId) ?? at,
      slug,
      runId,
      live,
      // A tree whose record is gone is an orphan of a swept run: as finished as anything gets.
      finished: clocks?.finished.get(runId) ?? true,
      ...(bytes === undefined ? { unmeasured: true } : {}),
      ...(bytes === undefined && from.tooLarge?.(dir) ? { tooLarge: true } : {}),
    });
  }
}

/* ------------------------------------------------------------------ *
 * The planner
 * ------------------------------------------------------------------ */

export type RetentionAction = {
  kind: 'delete' | 'rotate' | 'truncate' | 'oversized' | 'prune';
  sink: RetentionSink;
  path: string;
  bytes: number;
  /** `truncate` only — how much of the tail survives. */
  keepBytes?: number;
  /** `prune` only — the rows at or after this instant (ms) are kept. */
  keepAfter?: number;
  /** One line an operator can read on the card. */
  why: string;
};

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

function olderThan(file: InventoryFile, now: number, ms: number): boolean {
  return now - file.at > ms;
}

/**
 * The table, applied. Pure: same inventory and same clock, same list — which is
 * what lets the Settings card show an operator the next sweep before it runs.
 */
export function planRetention(
  inventory: RetentionInventory,
  policy: RetentionPolicy,
  now: number,
): RetentionAction[] {
  const actions: RetentionAction[] = [];
  const of = (sink: RetentionSink): InventoryFile[] => inventory.files.filter((one) => one.sink === sink);

  // ---- console.log: the writer owns the rotation; a sweep only says the number.
  for (const file of of('console-log')) {
    // Only the live file: a rotated generation is what the writer already did about it, and a
    // sweep that flagged `console.log.1` said so every day for ever (steady-console phase 7, N-61).
    if (basename(file.path) !== 'console.log') continue;
    if (file.bytes > policy.consoleLogMaxBytes) {
      actions.push({
        kind: 'oversized',
        sink: 'console-log',
        path: file.path,
        bytes: file.bytes,
        why: `past ${policy.consoleLogMaxBytes} bytes; the console rotates this file itself`,
      });
    }
  }

  // ---- the supervisor's stdio, and the fleet's: copy-truncate, never rename.
  for (const sink of ['supervisor-stdio', 'fleet-log'] as const) {
    for (const file of of(sink)) {
      if (file.bytes <= policy.supervisorLogMaxBytes) continue;
      actions.push({
        kind: 'truncate',
        sink,
        path: file.path,
        bytes: file.bytes,
        keepBytes: policy.supervisorLogKeepBytes,
        why: `past ${policy.supervisorLogMaxBytes} bytes; the last ${policy.supervisorLogKeepBytes} are kept`,
      });
    }
  }

  // ---- session event logs: pruned WITH the record, plus an orphan sweep.
  for (const file of of('session-events')) {
    if (file.live) continue;
    actions.push({
      kind: 'delete',
      sink: 'session-events',
      path: file.path,
      bytes: file.bytes,
      why: 'the session record it belongs to is gone',
    });
  }

  // ---- raw git traces: a leftover nobody drained, and a directory cap.
  const traces = of('git-trace').filter((one) => !one.live);
  const leftovers = new Set<string>();
  for (const file of traces) {
    if (!olderThan(file, now, policy.gitTraceLeftoverHours * HOUR)) continue;
    leftovers.add(file.path);
    actions.push({
      kind: 'delete',
      sink: 'git-trace',
      path: file.path,
      bytes: file.bytes,
      why: `no drain folded it within ${policy.gitTraceLeftoverHours} h`,
    });
  }
  const remaining = traces.filter((one) => !leftovers.has(one.path)).sort((a, b) => a.at - b.at);
  let traceBytes = remaining.reduce((sum, one) => sum + one.bytes, 0);
  for (const file of remaining) {
    if (traceBytes <= policy.gitTraceDirMaxBytes) break;
    traceBytes -= file.bytes;
    actions.push({
      kind: 'delete',
      sink: 'git-trace',
      path: file.path,
      bytes: file.bytes,
      why: `the trace directory is past ${policy.gitTraceDirMaxBytes} bytes`,
    });
  }

  // ---- crash diagnostics: age only, and never the ledger itself.
  // The ledger is twenty entries and is the thing a person reads; a snapshot
  // is four gigabytes and is the thing they read it FOR, which stops being
  // worth its disk long before the line that names it does.
  for (const file of of('crashes')) {
    if (file.path.endsWith('crashes.json')) continue;
    if (!olderThan(file, now, policy.crashRetainDays * DAY)) continue;
    actions.push({
      kind: 'delete',
      sink: 'crashes',
      path: file.path,
      bytes: file.bytes,
      why: `a heap snapshot older than ${policy.crashRetainDays} days`,
    });
  }

  // ---- the task inbox: age only. A ledger a session wrote and nobody consumed.
  for (const file of of('task-inbox')) {
    if (!olderThan(file, now, policy.taskInboxDays * DAY)) continue;
    actions.push({
      kind: 'delete',
      sink: 'task-inbox',
      path: file.path,
      bytes: file.bytes,
      why: `older than ${policy.taskInboxDays} days`,
    });
  }

  // ---- the outcome inbox: age, then a per-plan count, oldest first.
  const outcomes = of('outcome-inbox');
  const aged = new Set<string>();
  for (const file of outcomes) {
    if (!olderThan(file, now, policy.outcomeInboxDays * DAY)) continue;
    aged.add(file.path);
    actions.push({
      kind: 'delete',
      sink: 'outcome-inbox',
      path: file.path,
      bytes: file.bytes,
      why: `older than ${policy.outcomeInboxDays} days`,
    });
  }
  const byPlan = new Map<string, InventoryFile[]>();
  for (const file of outcomes) {
    if (aged.has(file.path)) continue;
    const list = byPlan.get(file.slug ?? '') ?? [];
    list.push(file);
    byPlan.set(file.slug ?? '', list);
  }
  for (const [, list] of byPlan) {
    if (list.length <= policy.outcomeInboxMax) continue;
    const oldestFirst = [...list].sort((a, b) => a.at - b.at);
    for (const file of oldestFirst.slice(0, list.length - policy.outcomeInboxMax)) {
      actions.push({
        kind: 'delete',
        sink: 'outcome-inbox',
        path: file.path,
        bytes: file.bytes,
        why: `more than ${policy.outcomeInboxMax} outcomes on one plan`,
      });
    }
  }

  // ---- kept run worktrees: no action here at all (steady-console phase 7, N-61). They used to be
  // `oversized` rows, warned every day for ever with nothing to press; `keptRunTrees` lists them for
  // the report, the inbox raises one item, and its Prune removes them through `sweepStale`.

  // ---- rulings: reported, never pruned. The file IS the record.
  for (const file of of('rulings')) {
    if (file.bytes <= policy.rulingsOversizedBytes) continue;
    actions.push({
      kind: 'oversized',
      sink: 'rulings',
      path: file.path,
      bytes: file.bytes,
      why: `past ${policy.rulingsOversizedBytes} bytes; the ruling ledger is never pruned`,
    });
  }

  // ---- messages: rotate the live ledger, age out the rotated copy.
  for (const file of of('messages')) {
    if (file.path.endsWith('.ndjson.1')) {
      if (olderThan(file, now, policy.messagesRetainDays * DAY)) {
        actions.push({
          kind: 'delete',
          sink: 'messages',
          path: file.path,
          bytes: file.bytes,
          why: `older than ${policy.messagesRetainDays} days`,
        });
      }
      continue;
    }
    if (file.bytes > policy.messagesRotateBytes) {
      actions.push({
        kind: 'rotate',
        sink: 'messages',
        path: file.path,
        bytes: file.bytes,
        why: `past ${policy.messagesRotateBytes} bytes`,
      });
    }
  }

  // ---- the lock ledger: rotated past its cap. The rotated copy is replaced by
  // the next rotation rather than aged out — the ledger is bounded at twice the cap.
  for (const file of of('locks')) {
    if (file.path.endsWith('.1') || file.bytes <= policy.locksRotateBytes) continue;
    actions.push({
      kind: 'rotate',
      sink: 'locks',
      path: file.path,
      bytes: file.bytes,
      why: `past ${policy.locksRotateBytes} bytes`,
    });
  }


  // ---- the human-step ledger: rotated past its cap like the lock ledger; the
  // rotated copy is replaced by the next rotation, so every OPEN step's lines
  // the old copy holds are carried into the new one (EI-6).
  for (const file of of('human-steps')) {
    if (file.path.endsWith('.1') || file.bytes <= policy.humanStepsRotateBytes) continue;
    actions.push({
      kind: 'rotate',
      sink: 'human-steps',
      path: file.path,
      bytes: file.bytes,
      why: `past ${policy.humanStepsRotateBytes} bytes`,
    });
  }

  // ---- the grant ledger (control-tower phase 149): rotated past its cap like
  // the human-step ledger. Nothing live is lost: the engine's next read carries
  // a live grant the rotated copy alone holds into the current file.
  for (const file of of('grants')) {
    if (file.path.endsWith('.1') || file.bytes <= policy.grantsRotateBytes) continue;
    actions.push({
      kind: 'rotate',
      sink: 'grants',
      path: file.path,
      bytes: file.bytes,
      why: `past ${policy.grantsRotateBytes} bytes`,
    });
  }

  // ---- what the AI handled (control-tower phase 136): rotated past its cap
  // like the grant ledger; the reader folds `.1` and the live file, so a row
  // written before a rotation still reads after it.
  for (const file of of('handled')) {
    if (file.path.endsWith('.1') || file.bytes <= policy.handledRotateBytes) continue;
    actions.push({
      kind: 'rotate',
      sink: 'handled',
      path: file.path,
      bytes: file.bytes,
      why: `past ${policy.handledRotateBytes} bytes`,
    });
  }

  // ---- what a person attached (control-tower phase 133): age, then the
  // directory's cap, oldest first. A ledger line naming a swept piece still
  // reads — its record says what it was; only the bytes are gone.
  const evidence = of('turn-evidence');
  const agedEvidence = new Set<string>();
  for (const file of evidence) {
    if (!olderThan(file, now, policy.turnEvidenceRetainDays * DAY)) continue;
    agedEvidence.add(file.path);
    actions.push({
      kind: 'delete',
      sink: 'turn-evidence',
      path: file.path,
      bytes: file.bytes,
      why: `older than ${policy.turnEvidenceRetainDays} days`,
    });
  }
  const kept = evidence.filter((file) => !agedEvidence.has(file.path));
  let held = kept.reduce((sum, one) => sum + one.bytes, 0);
  for (const file of [...kept].sort((a, b) => a.at - b.at)) {
    if (held <= policy.turnEvidenceMaxBytes) break;
    held -= file.bytes;
    actions.push({
      kind: 'delete',
      sink: 'turn-evidence',
      path: file.path,
      bytes: file.bytes,
      why: `the evidence directory is past ${policy.turnEvidenceMaxBytes} bytes`,
    });
  }

  // ---- runs: the GLOBAL byte cap. Age and count are `pruneRuns`'s, per plan,
  // because only it knows how to settle a record; this is the floor under it.
  const runs = of('run-records');
  const total = runs.reduce((sum, one) => sum + one.bytes, 0);
  if (total > policy.runsMaxBytes) {
    const byRun = new Map<string, { at: number; files: InventoryFile[]; live: boolean; finished: boolean }>();
    for (const file of runs) {
      const key = `${file.slug ?? ''}\u0000${file.runId ?? ''}`;
      const group = byRun.get(key) ?? { at: file.at, files: [], live: false, finished: true };
      group.at = Math.min(group.at, file.at);
      group.live = group.live || file.live === true;
      group.finished = group.finished && file.finished !== false;
      group.files.push(file);
      byRun.set(key, group);
    }
    const candidates = [...byRun.values()]
      .filter((group) => !group.live && group.finished)
      .sort((a, b) => a.at - b.at);
    let over = total - policy.runsMaxBytes;
    const kept = new Set<string>();
    for (const group of candidates) {
      if (over <= 0) break;
      for (const file of group.files) {
        if (kept.has(file.path)) continue;
        kept.add(file.path);
        over -= file.bytes;
        actions.push({
          kind: 'delete',
          sink: 'run-records',
          path: file.path,
          bytes: file.bytes,
          why: `every run together is past ${policy.runsMaxBytes} bytes`,
        });
      }
    }
  }

  // A stable order, so two plans over one tree compare equal and an operator
  // reading the card twice sees the same list in the same places.
  return actions.sort((a, b) => a.sink.localeCompare(b.sink) || a.path.localeCompare(b.path));
}

/**
 * Rotate the human-step ledger past its cap (EI-6): the live file becomes `.1`,
 * and every line of a step still OPEN whose birth only the old `.1` holds — the
 * birth and each move after it, in order — is carried to the head of the new
 * `.1`, so a second rotation never orphans a live step. The live file is renamed
 * first, so a declare racing the sweep lands in a fresh live file. Here, not in
 * `human-steps.ts`, whose one file read is its own ledger's (HS-5).
 */
export function rotateHumanStepLedger(file: string): void {
  const open = new Set([...readLedger(file).steps.values()].filter(isOpenStep).map((step) => step.id));
  const moving = `${file}.rotating`;
  renameSync(file, moving);
  let older = '';
  try { older = readFileSync(`${file}.1`, 'utf8'); } catch { /* no rotated copy yet */ }
  const carried = older.split('\n').filter((line) => {
    if (!line.trim()) return false;
    try { return open.has(String((JSON.parse(line) as { id?: unknown }).id)); } catch { return false; }
  });
  const head = carried.length ? `${carried.join('\n')}\n` : '';
  writeFileSync(`${file}.1.tmp`, head + readFileSync(moving, 'utf8'));
  renameSync(`${file}.1.tmp`, `${file}.1`);
  rmSync(moving, { force: true });
  if (!existsSync(file)) writeFileSync(file, '');
}

/* ------------------------------------------------------------------ *
 * The executor
 * ------------------------------------------------------------------ */

export type RetentionResult = {
  swept: number;
  bytes: number;
  oversized: number;
  failed: { path: string; error: string }[];
};

/**
 * Keep the last `keepBytes` of a file and drop the head, on the SAME inode.
 *
 * The narrow window is deliberate and named: between the `ftruncate` and the
 * write-back, an `O_APPEND` writer's line lands at offset 0 and is then
 * overwritten. Losing at most one line of a supervisor log at the moment it is
 * trimmed is the price of not orphaning the writer's descriptor for the rest of
 * the process's life, which is what `rename` does here.
 */
function copyTruncate(path: string, keepBytes: number): void {
  const fd = openSync(path, 'r+');
  try {
    const size = fstatSync(fd).size;
    if (size <= keepBytes) return;
    const tail = Buffer.alloc(keepBytes);
    readSync(fd, tail, 0, keepBytes, size - keepBytes);
    // Start on a whole line: a tail that begins mid-line is a first row no
    // parser can read and no person can trust.
    const newline = tail.indexOf(0x0a);
    const body = newline >= 0 ? tail.subarray(newline + 1) : tail;
    ftruncateSync(fd, 0);
    writeSync(fd, body, 0, body.length, 0);
  } finally {
    closeSync(fd);
  }
}

/**
 * One kept finished run tree past its age or the byte budget — what the inbox's one item lists and
 * Prune sweeps (steady-console phase 7, N-61). `bytes` is `null` when the tree is not measured, and
 * `tooLarge` says why: its scan hit the ceiling, so "too large to measure" is the honest size.
 */
export type KeptTree = {
  slug: string;
  runId: string;
  path: string;
  bytes: number | null;
  tooLarge: boolean;
  ageDays: number;
  why: string;
};

/**
 * The kept finished trees past `runWorktreeRetainDays`, or over `runWorktreesMaxBytes` together
 * (oldest first until they fit). A live run's tree is in use, not kept, and a tree not measured
 * yet has no bytes to be over budget with. Pure, like the planner beside it.
 */
export function keptRunTrees(inventory: RetentionInventory, policy: RetentionPolicy, now: number): KeptTree[] {
  const trees = inventory.files
    .filter((file) => file.sink === 'run-worktrees' && file.finished && !file.live)
    .sort((a, b) => a.at - b.at);
  const out = new Map<string, KeptTree>();
  const add = (file: InventoryFile, why: string): void => {
    if (out.has(file.path)) return;
    out.set(file.path, {
      slug: file.slug ?? '',
      runId: file.runId ?? '',
      path: file.path,
      bytes: file.unmeasured ? null : file.bytes,
      tooLarge: file.tooLarge === true,
      ageDays: Math.floor((now - file.at) / DAY),
      why,
    });
  };
  for (const file of trees) {
    if (olderThan(file, now, policy.runWorktreeRetainDays * DAY)) add(file, `a kept run worktree past ${policy.runWorktreeRetainDays} days`);
  }
  let treeBytes = trees.reduce((sum, file) => sum + file.bytes, 0);
  for (const file of trees) {
    if (treeBytes <= policy.runWorktreesMaxBytes) break;
    if (file.unmeasured) continue;
    treeBytes -= file.bytes;
    add(file, `kept run worktrees past ${policy.runWorktreesMaxBytes} bytes together; oldest finished first`);
  }
  return [...out.values()];
}

/** Perform a plan. Every failure is reported rather than thrown: a sweep that stops at the first unremovable file leaves the rest of the disk full. */
export function applyRetention(actions: readonly RetentionAction[]): RetentionResult {
  const result: RetentionResult = { swept: 0, bytes: 0, oversized: 0, failed: [] };
  for (const action of actions) {
    try {
      if (action.kind === 'oversized') {
        result.oversized += 1;
        log.warn('retention.oversized', {
          sink: action.sink,
          path: basename(action.path),
          bytes: action.bytes,
          why: action.why,
        });
        continue;
      }
      if (action.kind === 'delete') {
        if (!existsSync(action.path)) continue;
        rmSync(action.path, { recursive: true, force: true });
      } else if (action.kind === 'rotate') {
        if (!existsSync(action.path)) continue;
        if (action.sink === 'human-steps') rotateHumanStepLedger(action.path);
        else renameSync(action.path, `${action.path}.1`);
      } else {
        if (!existsSync(action.path)) continue;
        copyTruncate(action.path, action.keepBytes ?? RETENTION_DEFAULTS.supervisorLogKeepBytes);
      }
      result.swept += 1;
      result.bytes += action.bytes;
    } catch (error) {
      result.failed.push({ path: action.path, error: (error as Error).message });
    }
  }
  if (result.failed.length > 0) {
    log.warn('retention.failed', { count: result.failed.length, first: result.failed[0] });
  }
  if (result.swept > 0) {
    log.info('retention.swept', { count: result.swept, bytes: result.bytes });
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * The report
 * ------------------------------------------------------------------ */

export type RetentionSinkReport = {
  sink: RetentionSink;
  files: number;
  bytes: number;
  /** Files whose size is not known yet — kept run worktrees still being measured. */
  unmeasured?: number;
  /** The rows the next sweep would act on, so the card can say so before it runs. */
  due: number;
};

export type RetentionReport = {
  at: string;
  policy: RetentionPolicy;
  sinks: RetentionSinkReport[];
  bytes: number;
  actions: RetentionAction[];
  /** Kept finished run trees past their age or byte budget (steady-console phase 7, N-61). */
  keptTrees: KeptTree[];
};

const SINKS: readonly RetentionSink[] = [
  'console-log',
  'supervisor-stdio',
  'fleet-log',
  'run-records',
  'task-inbox',
  'outcome-inbox',
  'rulings',
  'session-events',
  'git-trace',
  'messages',
  'crashes',
  'locks',
  'run-worktrees',
  'turn-evidence',
];

/** What `GET /api/debug/retention` answers: every sink's bytes, its policy, and what is due. */
export function retentionReport(
  inventory: RetentionInventory,
  policy: RetentionPolicy,
  now: number,
): RetentionReport {
  const actions = planRetention(inventory, policy, now);
  const sinks = SINKS.map((sink) => {
    const files = inventory.files.filter((one) => one.sink === sink);
    const unmeasured = files.filter((one) => one.unmeasured).length;
    return {
      sink,
      files: files.length,
      bytes: files.reduce((sum, one) => sum + one.bytes, 0),
      ...(unmeasured ? { unmeasured } : {}),
      due: actions.filter((one) => one.sink === sink).length,
    };
  });
  return {
    at: new Date(now).toISOString(),
    policy,
    sinks,
    bytes: sinks.reduce((sum, one) => sum + one.bytes, 0),
    actions,
    keptTrees: keptRunTrees(inventory, policy, now),
  };
}
