/**
 * The in-memory model of one source directory.
 *
 * Everything the console shows is derived from this store: plans, their
 * handoff folders, INDEX rows, QA rows and locks, each with the modification
 * time that drives the default "latest activity" sort. The watcher calls
 * `refresh()` with the paths that changed, which re-reads only those files and
 * bumps the plan's revision so cached engine answers for it drop.
 */

import { readFileSync, statSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';

import { safeList, type RootCheck } from './config.ts';
import { parsePlan, type Plan } from './parse/plan.ts';
import { parseHandoff, parseHandoffFilename, type Handoff } from './parse/handoff.ts';
import { parseIndex, parseTestStatus, parseLock, type IndexRow, type QaRow, type Lock } from './parse/folder.ts';
import { parseDecisionsTable } from '../shared/decisions-model.js';
import type { DecisionRow } from '../shared/decisions-model.js';

export type PlanRecord = {
  slug: string;
  /** A plan has a phase graph; a document lives in the same folder without one. */
  kind: 'plan' | 'document' | 'orphan-handoffs';
  plan?: Plan;
  planPath?: string;
  planMtime: number;
  handoffDir?: string;
  handoffs: Handoff[];
  index: IndexRow[];
  qa: QaRow[];
  /**
   * `docs/handoffs/<slug>/decisions.md` — the decision manifest's mutable
   * twin, written only by `scripts/decisions.sh`, merged OVER the plan's
   * `## Decisions` rows (`mergeDecisions`) wherever the console answers what
   * holds. Empty when the file is absent. Read here beside `test-status.md`
   * because this is where a handoff-folder artefact bumps the revision.
   */
  decisionsTwin: DecisionRow[];
  locks: Lock[];
  /** Newest mtime across the plan and every handoff artefact — the sort key, in whole milliseconds (#28: a timestamp with fake precision is compared for equality eventually). */
  activity: number;
  /**
   * `activity` without the lock files: the newest mtime across what the ENGINE
   * reads. The revision's fingerprint uses this one, because neither
   * `phase-graph.sh` nor `validate.sh` reads `.locks/` — a claim, a lease
   * refresh or a release changes no answer cached under the revision (#44).
   * Absent when the plan has no handoff folder, where the two are the same.
   */
  engineActivity?: number;
  bytes: number;
  revision: number;
};

export class Store {
  readonly root: RootCheck;
  private records = new Map<string, PlanRecord>();
  private revisionSeed = 0;
  /** Bumped on every structural change, so clients can cheaply detect staleness. */
  generation = 0;

  constructor(root: RootCheck) {
    this.root = root;
  }

  list(): PlanRecord[] {
    return [...this.records.values()];
  }

  get(slug: string): PlanRecord | undefined {
    return this.records.get(slug);
  }

  scan(): void {
    // What we knew a moment ago, kept only to answer "did this plan actually
    // move?" — see `carryRevision`.
    const previous = this.records;
    this.records = new Map<string, PlanRecord>();
    const { plansDir, handoffsDir } = this.root;

    for (const file of plansDir ? safeList(plansDir) : []) {
      if (!isPlanFile(file)) continue;
      const slug = file.replace(/\.md$/, '');
      this.records.set(slug, this.readPlan(slug, join(plansDir!, file)));
    }

    for (const dir of handoffsDir ? safeList(handoffsDir) : []) {
      const full = join(handoffsDir!, dir);
      if (dir.startsWith('.') || !isDir(full)) continue;
      const existing = this.records.get(dir);
      if (existing) { this.attachHandoffs(existing, full); continue; }
      const record = this.emptyRecord(dir, 'orphan-handoffs');
      this.attachHandoffs(record, full);
      this.records.set(dir, record);
    }

    for (const record of this.records.values()) carryRevision(previous.get(record.slug), record);

    this.generation++;
  }

  /** Re-read the plans touched by these paths. Returns the affected slugs. */
  refresh(paths: string[]): string[] {
    // A path under the plans directory that is not a plan file names no plan
    // and changes no roster — see `ignores`. It used to fall through to the
    // `!slug` arm below, so every scratch file a save made rescanned the world.
    paths = paths.filter((p) => !this.ignores(p));
    if (!paths.length) return [];
    const slugs = new Set<string>();
    for (const path of paths) {
      const slug = this.slugForPath(path);
      if (slug) slugs.add(slug);
    }

    // A new or deleted plan/folder changes the roster, so rescan wholesale.
    const structural = paths.some((p) => {
      const slug = this.slugForPath(p);
      return !slug || (!this.records.has(slug) && /\.md$/.test(p));
    });
    if (structural) { this.scan(); return [...this.records.keys()]; }

    for (const slug of slugs) {
      const previous = this.records.get(slug);
      const planPath = previous?.planPath ?? (this.root.plansDir ? join(this.root.plansDir, `${slug}.md`) : undefined);
      const hasPlan = Boolean(planPath && existsSync(planPath));
      const dir = this.root.handoffsDir ? join(this.root.handoffsDir, slug) : undefined;
      const hasDir = Boolean(dir && existsSync(dir));
      // A plan whose file is gone AND whose handoff folder is gone is nothing
      // the console can show (steady-console phase 7, #555): it leaves the
      // roster now, not at the next restart. One whose folder remains stays,
      // as `orphan-handoffs` — the folder is still somebody's history.
      if (!hasPlan && !hasDir) {
        this.records.delete(slug);
        continue;
      }
      const record = hasPlan ? this.readPlan(slug, planPath!) : this.emptyRecord(slug, 'orphan-handoffs');
      if (hasDir) this.attachHandoffs(record, dir!);
      record.revision = ++this.revisionSeed;
      // …unless nothing about it actually moved. A watch event is a claim that
      // a path was written, not that its content differs — a `touch`, a lock
      // directory's own mtime, an editor's save-with-no-change. Bumping on
      // those threw away the plan's cached engine answers for nothing.
      carryRevision(previous, record);
      this.records.set(slug, record);
    }
    this.generation++;
    return [...slugs];
  }

  /**
   * A watched path the store does not model, so a batch of them changes
   * nothing (2026-10-05, the engine-queue-588 incident): anything under the
   * plans directory that is not a DIRECT child `<slug>.md` plan file — a
   * save's scratch name (`<slug>.md.tmp.<pid>.<hex>`), a file in a
   * subdirectory (`plans/observability-plane/x.md`), a loose `.json`, the
   * README `scan()` skips.
   *
   * `slugForPath` answered undefined for most of those and a plan that does
   * not exist for the rest (`x` for a subdirectory's `x.md`, `README`), and
   * `refresh` reads either as a roster change: a wholesale rescan that
   * returned every slug, and the watcher then forgot every plan's cached
   * answers. The watched directory ITSELF is not ignored — that is the
   * deaf-heartbeat flush, which knows something changed but not what, and
   * still rescans.
   */
  ignores(path: string): boolean {
    const { plansDir } = this.root;
    if (!plansDir || !path.startsWith(plansDir)) return false;
    const rest = path.slice(plansDir.length).replace(/^[/\\]+/, '');
    return rest !== '' && !isPlanFile(rest);
  }

  /** The plan a watched path belongs to, or undefined for a path no slug owns (a watched directory itself). */
  slugForPath(path: string): string | undefined {
    const { plansDir, handoffsDir } = this.root;
    if (plansDir && path.startsWith(plansDir)) {
      // Only a direct child `<slug>.md` is a plan (`ignores`) — never the
      // basename of a deeper file, which named a plan that does not exist.
      const rest = path.slice(plansDir.length).replace(/^[/\\]+/, '');
      return isPlanFile(rest) ? rest.replace(/\.md$/, '') : undefined;
    }
    if (handoffsDir && path.startsWith(handoffsDir)) {
      const rest = path.slice(handoffsDir.length).replace(/^[/\\]/, '');
      const slug = rest.split(/[/\\]/)[0];
      return slug || undefined;
    }
    return undefined;
  }

  private emptyRecord(slug: string, kind: PlanRecord['kind']): PlanRecord {
    return {
      slug, kind, planMtime: 0, handoffs: [], index: [], qa: [], decisionsTwin: [], locks: [],
      activity: 0, bytes: 0, revision: ++this.revisionSeed,
    };
  }

  private readPlan(slug: string, path: string): PlanRecord {
    const record = this.emptyRecord(slug, 'document');
    try {
      const text = readFileSync(path, 'utf8');
      const stat = statSync(path);
      record.plan = parsePlan(text, slug, path);
      record.kind = record.plan.phased ? 'plan' : 'document';
      record.planPath = path;
      record.planMtime = stat.mtimeMs;
      record.activity = Math.floor(stat.mtimeMs);
      record.bytes = stat.size;
    } catch {
      record.kind = 'document';
    }
    return record;
  }

  private attachHandoffs(record: PlanRecord, dir: string): void {
    record.handoffDir = dir;
    record.handoffs = [];
    record.index = [];
    record.qa = [];
    record.decisionsTwin = [];
    record.locks = [];
    // Lock mtimes join `activity` (the sort key) after the loop, never
    // `engineActivity` (the fingerprint's): see `engineActivity`.
    let lockActivity = 0;

    for (const file of safeList(dir)) {
      const full = join(dir, file);
      try {
        if (file === 'INDEX.md') {
          record.index = parseIndex(readFileSync(full, 'utf8'));
          record.activity = Math.max(record.activity, Math.floor(statSync(full).mtimeMs));
        } else if (file === 'test-status.md') {
          record.qa = parseTestStatus(readFileSync(full, 'utf8'));
          record.activity = Math.max(record.activity, Math.floor(statSync(full).mtimeMs));
        } else if (file === 'decisions.md') {
          // The first pipe table under `## Decisions` — `twin_decisions()` in
          // phase-graph.sh reads the same file the same way.
          record.decisionsTwin = parseDecisionsTable(readFileSync(full, 'utf8'), { after: /^##\s+decisions/i });
          record.activity = Math.max(record.activity, Math.floor(statSync(full).mtimeMs));
        } else if (file === 'gate-status.md') {
          // The clearance record `--gate-status` reads (`gate-approve.sh`): a
          // gate approved or revoked moves the revision, so every answer held
          // under it — the inbox's gate answers among them — is asked again
          // (2026-10-20: an approved gate's card stayed on Your turn, because
          // its plan's revision never moved and the held answer read shut).
          record.activity = Math.max(record.activity, Math.floor(statSync(full).mtimeMs));
        } else if (file === '.locks') {
          for (const lockFile of safeList(full)) {
            const lock = parseLock(readFileSync(join(full, lockFile), 'utf8'), lockFile);
            if (lock) record.locks.push(lock);
            lockActivity = Math.max(lockActivity, Math.floor(statSync(join(full, lockFile)).mtimeMs));
          }
        } else if (file.endsWith('.md') && parseHandoffFilename(file).phase !== undefined) {
          const stat = statSync(full);
          record.handoffs.push(parseHandoff(readFileSync(full, 'utf8'), record.slug, file, full, stat));
          record.activity = Math.max(record.activity, Math.floor(stat.mtimeMs));
          record.bytes += stat.size;
        }
      } catch {
        /* a half-written file during a live edit must not break the scan */
      }
    }

    record.handoffs.sort((a, b) => a.phase - b.phase);
    record.locks.sort((a, b) => a.phase - b.phase);
    record.engineActivity = record.activity;
    record.activity = Math.max(record.activity, lockActivity);
  }
}

/** A path under a plan's `.locks/` folder, or the folder itself. */
export function isLockPath(path: string): boolean {
  return /[/\\]\.locks([/\\]|$)/.test(path);
}

/**
 * The plans a watch batch touched ONLY through their `.locks/` (#44) — the ones
 * whose cached engine answers a lock write must not throw away. Empty when any
 * path belongs to no plan: that is a directory flush, which knows something
 * changed but not what, so nothing may be kept.
 */
export function lockOnlySlugs(paths: readonly string[], slugOf: (path: string) => string | undefined): Set<string> {
  const locks = new Set<string>();
  const docs = new Set<string>();
  for (const path of paths) {
    const slug = slugOf(path);
    if (!slug) return new Set();
    (isLockPath(path) ? locks : docs).add(slug);
  }
  for (const slug of docs) locks.delete(slug);
  return locks;
}

function isDir(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/**
 * A plan file's name, relative to the plans directory: `<slug>.md`, a direct
 * child, never the README. One definition for `scan()` (what is a plan) and
 * `slugForPath`/`ignores` (what a watch event names), so the two cannot
 * disagree — a name one of them rejects was a rescan on every write to it.
 */
function isPlanFile(name: string): boolean {
  // A name that starts with `-` is a command-line flag that landed as a file
  // (`docs/plans/--help.md`), never a plan: listed, it got a board read and a
  // `runs/<instance>/--help/` folder (steady-console phase 7, N-39).
  return /^[^/\\]+\.md$/.test(name) && name !== 'README.md' && !name.startsWith('-');
}

/**
 * A fingerprint of everything a plan's cached engine answers depend on.
 *
 * Every input is an mtime, a size or a count taken during the scan that just
 * ran — no extra syscalls — and every artefact the engine reads is represented:
 * the plan file, each handoff, and the INDEX / test-status / decisions /
 * gate-status files, whose mtimes `attachHandoffs` folds into
 * `engineActivity` as it goes.
 *
 * The lock files are deliberately NOT in it (#44). Neither script the revision
 * keys reads `.locks/`, and a live run claims, refreshes and releases a lock
 * every few minutes — so each one threw away every cached answer of exactly
 * the plan a person was most likely to open. The record still carries the
 * locks it read (`detail()` shows them); they just do not move the revision.
 */
function fingerprint(record: PlanRecord): string {
  return [
    record.kind, record.planMtime, record.bytes, record.engineActivity ?? record.activity,
    record.index.length, record.qa.length,
    record.handoffs.map((h) => `${h.phase}:${h.mtime}:${h.bytes}`).join(','),
  ].join('|');
}

/**
 * Keep a plan's revision when nothing about it moved.
 *
 * `scan()` rebuilds every record from scratch, and a fresh record used to take
 * a fresh revision — which is the key every cached engine answer hangs from. So
 * a wholesale rescan invalidated all 121 plans, and `refresh()` calls one on
 * any path it cannot attribute to a slug. The watcher's deaf-heartbeat flush
 * passes exactly such a path: the WATCHED DIRECTORY itself, every 60 seconds,
 * because a flush knows something changed but not what. The result was that a
 * console nobody was touching cold-started the whole portfolio on a timer.
 *
 * A rescan is still the right response to "something changed and we do not know
 * what" — it is the only way to notice a plan that was added or deleted. What
 * it must not do is CLAIM that every plan changed. This is the difference: a
 * record whose fingerprint is identical keeps the revision it had, so its
 * cached answers survive, and a record that genuinely moved takes the new one
 * it was already given.
 */
function carryRevision(previous: PlanRecord | undefined, next: PlanRecord): void {
  if (previous && fingerprint(previous) === fingerprint(next)) next.revision = previous.revision;
}

/** Handoff for a phase, or undefined. */
export function handoffFor(record: PlanRecord, phase: number): Handoff | undefined {
  return record.handoffs.find((h) => h.phase === phase);
}

/** Live (non-expired) lock on a phase, or undefined. */
export function lockFor(record: PlanRecord, phase: number): Lock | undefined {
  return record.locks.find((l) => l.phase === phase && !l.expired) ?? record.locks.find((l) => l.phase === phase);
}

/**
 * Where `phase-lock.sh` puts a lock: `<handoffs>/<slug>/.locks/phase-NN.lock`,
 * with the phase two-padded (`printf '%02d'`, so phase 100 is `phase-100`).
 */
export function lockPath(handoffsDir: string, slug: string, phase: number): string {
  return join(handoffsDir, slug, '.locks', `phase-${String(phase).padStart(2, '0')}.lock`);
}

/**
 * A phase's lock, read straight from disk rather than from the scan.
 *
 * Releasing acts on the file, so it has to *decide* on the file. The store's
 * copy is refreshed by a watcher and is right almost always — and "almost
 * always" is the wrong standard for a verb whose whole job is to take a phase
 * away from whoever holds it. A lock re-claimed a second ago must not read as
 * expired here.
 */
export function readLock(
  handoffsDir: string, slug: string, phase: number, now = Date.now(),
): Lock | null {
  const file = lockPath(handoffsDir, slug, phase);
  try {
    return parseLock(readFileSync(file, 'utf8'), basename(file), now);
  } catch {
    // No file is the ordinary answer — the phase is not claimed.
    return null;
  }
}

export function qaFor(record: PlanRecord, phase: number): QaRow | undefined {
  return record.qa.find((q) => q.phase === phase);
}
