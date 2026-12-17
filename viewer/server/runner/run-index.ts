/**
 * The run index (steady-console phase 6, N-56): one small summary per stored
 * run, held in memory, so a build that needs to know WHICH runs a plan has —
 * and what each of them ended as — never parses a run file to find out.
 *
 * Every inbox build used to hand out every run record of every plan twice
 * (`allRuns()`, then `listRuns` per plan inside `context()`), and the plans
 * page a third time: 660 records, structured-cloned out of the parse cache, for
 * an estate of 165 run files, on every `run:state` event. What those builds
 * read of a run is a handful of fields; this is that handful.
 *
 *  - **Cold pass** — the first question about a plan lists its run directory
 *    and parses each file once (uncached: the parse cache is for records a
 *    reader is handed, not for this). That is the cost of opening a console.
 *  - **Kept by saves** — `writeRun` tells the index what it wrote, from
 *    memory (`noteRunWritten`); a save never costs a re-parse.
 *  - **Re-statted once a minute** (`RUN_INDEX_RESTAT_MS`) — on the next
 *    question after the minute, every run file's stamp is compared with the one
 *    the summary was taken at, and a file that moved (another process wrote it,
 *    a person edited it) is parsed again; one that went is dropped.
 *
 * Summaries are taken from the record as WRITTEN, never settled: settling asks
 * which runs are live, which only the service knows, and a summary that
 * reconciled a live run would be a lie the index told on the runner's behalf.
 * A reader that needs the settled record loads it — `loadRun`, one file.
 *
 * Records are not shared: a summary is a copy of a few fields, and every
 * reader that needs a run still gets its own (RFC-3).
 */
import { readdirSync, statSync } from 'node:fs';

import { runDeltaFile, runDir, runFile } from './run-paths.ts';
import type { PhaseRecord, RunState, RunVerifyApprovals } from './state.ts';

/** How often the index re-stats a plan's run files for writes it was not told of. */
export const RUN_INDEX_RESTAT_MS = 60_000;
let restatMs = RUN_INDEX_RESTAT_MS;

/** Tests move the restat clock; nothing else does. */
export function setRunIndexRestat(ms: number): void {
  restatMs = Math.max(0, ms);
}

/**
 * One phase record, as far as a build reads it: its status, its clocks
 * (`planSpan`) and its session (the registry's correlation, `runsForCorrelation`).
 */
export type RunSummaryPhase = {
  phase: number;
  status: PhaseRecord['status'];
  startedAt?: string;
  endedAt?: string;
  attemptEndedAt?: string;
  sessionId?: string;
};

export type RunSummary = {
  id: string;
  slug: string;
  status: RunState['status'];
  /** Annotated dealt-with (`RunState.resolved`) — by a person or the board resolver. */
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
  activePhase: number | null;
  /** The halt's kind, when the run carries one. */
  haltKind?: string;
  /** One entry per phase record, keyed as the record is. */
  phases: Record<string, RunSummaryPhase>;
  /** The run holds a person to an errand that is due (`inbox.ts` `errandsOf` finds one). */
  errand: boolean;
  /** The run's start-door answers for §Verification — plan health reads them. */
  verifyApprovals?: RunVerifyApprovals;
};

/**
 * An errand slot the inbox raises: a phase's (a numeric key), due now — an
 * act not due yet is the ledger's *Coming up* row (control-tower phase 121).
 * `inbox.ts` `errandsOf` filters by this, so the index and the inbox agree on
 * which runs hold a person to something.
 */
export function isDueErrand(key: string, slot: { errand?: { upcoming?: unknown } | null } | null | undefined): boolean {
  return Boolean(slot?.errand && !slot.errand.upcoming && /^\d+$/.test(key));
}

/** Can this run raise an inbox item? Not finished and not resolved — or it holds an errand. */
export function canRaise(summary: Pick<RunSummary, 'status' | 'resolved' | 'errand'>): boolean {
  return (summary.status !== 'finished' && !summary.resolved) || summary.errand;
}

export function summarise(state: RunState): RunSummary {
  const phases: Record<string, RunSummaryPhase> = {};
  for (const [key, record] of Object.entries(state.phases ?? {})) {
    if (!record) continue;
    phases[key] = {
      phase: record.phase, status: record.status,
      ...(record.startedAt ? { startedAt: record.startedAt } : {}),
      ...(record.endedAt ? { endedAt: record.endedAt } : {}),
      ...(record.attemptEndedAt ? { attemptEndedAt: record.attemptEndedAt } : {}),
      ...(record.sessionId ? { sessionId: record.sessionId } : {}),
    };
  }
  const recoveries = (state.recoveries ?? {}) as Record<string, { errand?: { upcoming?: unknown } | null } | null | undefined>;
  return {
    id: state.id,
    slug: state.slug,
    status: state.status,
    resolved: Boolean(state.resolved),
    createdAt: state.createdAt ?? '',
    updatedAt: state.updatedAt ?? '',
    activePhase: state.activePhase ?? null,
    ...(state.halt?.kind ? { haltKind: state.halt.kind } : {}),
    phases,
    errand: Boolean(state.errand) || Object.entries(recoveries).some(([key, slot]) => isDueErrand(key, slot)),
    ...(state.verifyApprovals ? { verifyApprovals: structuredClone(state.verifyApprovals) } : {}),
  };
}

/* ------------------------------------------------------------------ *
 * The index
 * ------------------------------------------------------------------ */

type Entry = { stamp: string; summary: RunSummary };
type Plan = {
  files: Map<string, Entry>;
  /** When the files were last compared with the disk. */
  checkedAt: number;
  generation: number;
  /** `files` newest first, built on demand. */
  sorted: RunSummary[] | null;
};

const plans = new Map<string, Plan>();
/** One counter for every plan: a generation is never reused, even across a forget. */
let tick = 0;
const stats = { coldPasses: 0, restats: 0, parses: 0 };

/**
 * The parser the index reads a file with — `state.ts`'s own, without its parse
 * cache, registered when that module loads (a plain import would be a cycle:
 * `state.ts` tells this module of every save).
 */
let parse: ((file: string) => RunState | null) | null = null;
export function useRunParser(fn: (file: string) => RunState | null): void {
  parse = fn;
}

const keyOf = (root: string, slug: string): string => `${root}\u0000${slug}`;

/** `mtime:size` of the base, and of the delta log when it holds anything — `readRunFile`'s own stamp. */
function stampOf(file: string): string | null {
  const base = statSync(file, { throwIfNoEntry: false });
  if (!base) return null;
  let stamp = `${base.mtimeMs}:${base.size}`;
  const delta = statSync(runDeltaFile(file), { throwIfNoEntry: false });
  if (delta && delta.size > 0) stamp += `:${delta.mtimeMs}:${delta.size}`;
  return stamp;
}

function idsIn(dir: string): string[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  const ids: string[] = [];
  for (const name of names) {
    const id = /^run-([0-9a-f]{8,32})\.json$/.exec(name)?.[1]; // 8..32 — `listRuns`' own pattern
    if (id) ids.push(id);
  }
  return ids;
}

function read(file: string): RunSummary | null {
  if (!parse) return null;
  stats.parses += 1;
  const state = parse(file);
  return state ? summarise(state) : null;
}

/** Compare a plan's files with the disk; parse what moved; drop what went. Answers whether anything changed. */
function sync(root: string, slug: string, plan: Plan): boolean {
  let changed = false;
  const present = new Set(idsIn(runDir(root, slug)));
  for (const id of [...plan.files.keys()]) {
    if (!present.has(id)) { plan.files.delete(id); changed = true; }
  }
  for (const id of present) {
    const file = runFile(root, slug, id);
    const stamp = stampOf(file);
    if (!stamp) { if (plan.files.delete(id)) changed = true; continue; }
    if (plan.files.get(id)?.stamp === stamp) continue;
    const summary = read(file);
    if (!summary) { if (plan.files.delete(id)) changed = true; continue; }
    plan.files.set(id, { stamp, summary });
    changed = true;
  }
  return changed;
}

/** The plan's entry: built by a cold pass on first use, re-statted when the minute is up. */
function ensure(root: string, slug: string): Plan {
  const key = keyOf(root, slug);
  let plan = plans.get(key);
  const now = Date.now();
  if (!plan) {
    plan = { files: new Map(), checkedAt: now, generation: ++tick, sorted: null };
    plans.set(key, plan);
    stats.coldPasses += 1;
    sync(root, slug, plan);
    return plan;
  }
  if (now - plan.checkedAt >= restatMs) {
    plan.checkedAt = now;
    stats.restats += 1;
    if (sync(root, slug, plan)) { plan.generation = ++tick; plan.sorted = null; }
  }
  return plan;
}

/** Every stored run of a plan, newest first — the order `listRuns` answers in. */
export function runSummaries(root: string, slug: string): readonly RunSummary[] {
  const plan = ensure(root, slug);
  plan.sorted ??= [...plan.files.values()].map((entry) => entry.summary)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return plan.sorted;
}

/** `latestRun`'s choice, without a parse: the newest run still not finished, else the newest. */
export function latestRunId(root: string, slug: string): string | null {
  const runs = runSummaries(root, slug);
  return (runs.find((run) => run.status !== 'finished') ?? runs[0])?.id ?? null;
}

/**
 * Moves whenever the plan's summaries change — a save in this process, or a
 * restat that found a write it was not told of. A memo over a plan's runs keys
 * on it.
 */
/**
 * The whole index's revision (steady-console phase 43): moved by every save,
 * removal and re-stat that changed any plan's runs — what a runs list or a
 * plan list names its inputs with, without listing a directory.
 */
export function runIndexRevision(): number {
  return tick;
}

export function runIndexGeneration(root: string, slug: string): number {
  return ensure(root, slug).generation;
}

/**
 * A save, from memory: `writeRun` after its write, with the file's new stamp.
 * A save owed by `saveRunSoon` reaches here when it is paid (150 ms later) —
 * the index lags a debounced save by that much, and a reader that needs the
 * owed state gets it from `loadRun`, which serves the pending copy. A plan the
 * index has not read yet learns nothing here; its cold pass reads the file.
 */
export function noteRunWritten(state: RunState): void {
  if (!state?.root || !state.slug || !state.id) return;
  const plan = plans.get(keyOf(state.root, state.slug));
  if (!plan) return;
  const stamp = stampOf(runFile(state.root, state.slug, state.id));
  if (stamp === null) plan.files.delete(state.id);
  else plan.files.set(state.id, { stamp, summary: summarise(state) });
  plan.generation = ++tick;
  plan.sorted = null;
}

/** A run's files were removed (`pruneRuns`). */
export function noteRunRemoved(root: string, slug: string, id: string): void {
  const plan = plans.get(keyOf(root, slug));
  if (!plan?.files.delete(id)) return;
  plan.generation = ++tick;
  plan.sorted = null;
}

/** Forget everything — tests, and a cold pass on demand. */
export function forgetRunIndex(): void {
  plans.clear();
}

/** What the index has done since the process started — tests and the debug bundle. */
export function runIndexStats(): Readonly<typeof stats> & { plans: number } {
  return { ...stats, plans: plans.size };
}
