/**
 * The console's panic button, on disk.
 *
 * One marker file — `INSTANCE_STATE_DIR/freeze.json`, `{at, by}` — behind one
 * predicate, consulted by every mechanism that could start or resume work. The
 * operator presses Freeze all and the whole fleet holds where it stands; they
 * press Thaw all and it carries on from exactly there.
 *
 * Three decisions are worth stating, because each is the opposite of the
 * obvious one:
 *
 * **1. Instance state, not a preference.** A freeze is an ACT with a moment and
 * an author, not a policy the operator configures — the same distinction that
 * makes `hold`/`release` verbs rather than settings fields. It lives beside
 * `webhooks.json` and the notification inbox, per instance, because two
 * consoles pointed at two source trees are two fleets and freezing one must not
 * stop the other.
 *
 * **2. It is read at FIRE time, never used to move a clock.** Nothing here
 * cancels a timer, shortens a wait or rewinds a deadline. Every auto-start
 * mechanism keeps its own clock exactly as it was and asks this predicate at
 * the instant it would act. That is what makes thaw *exact*: a wait whose
 * moment passed during the freeze fires on the next poll after the thaw, and a
 * session that was mid-token thaws mid-token (phase 15 made that true). A
 * design that paused clocks would have to know how to resume each of them, and
 * would get one of the eighteen wrong.
 *
 * **3. An unreadable marker is NOT a freeze.** A corrupt or half-written file
 * answers `null`, the same way `freezeVerdict` reads an unparseable
 * `escalateAt` as "leave the operator's freeze standing". The two failures are
 * not symmetric: a console that wrongly believes itself frozen stops the whole
 * fleet silently and looks exactly like a console with nothing to do, which is
 * the single hardest failure to diagnose from the outside. A console that
 * wrongly believes itself thawed starts work the operator can see and stop.
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { INSTANCE_STATE_DIR } from './config.ts';
import { log } from './log.ts';

/** Where the marker lives. Per instance, beside every other instance fact. */
export const FLEET_FREEZE_FILE = join(INSTANCE_STATE_DIR, 'freeze.json');

/** The whole record: when it was frozen, and by whom. */
export type FleetHold = {
  /** ISO8601. What the banner counts from. */
  at: string;
  /** Who pressed it — an operator name, `console`, or an API caller's `by`. */
  by: string;
  /**
   * `machine` on a hold a supervisor wrote for every console of the machine;
   * `restart` on the one a restart holds in memory while it updates the copy
   * (`Service.restartHold`); absent on this console's own marker. Never written
   * to disk — where a record came from is what says which it is. Both scoped
   * holds hold automatic starts only: neither is a freeze.
   */
  scope?: 'machine' | 'restart';
  /**
   * The plans this hold binds, when it binds only some. Absent means every
   * plan of the console. A restart WAITING for its lanes set it from
   * control-tower phase 48 (#70) to steady-console phase 11 (N-8) — the plans
   * whose scope met the lanes' — and no longer does: a disjoint plan boarded
   * behind every lane that ended, and the wait never reached idle. No hold
   * sets it now; the readers keep the rule for one that will. Read through
   * `holdBinds`, never as a truthiness test on the hold.
   */
  plans?: readonly string[];
  /**
   * What wrote it, when it is a release gate's `--drain` (steady-console phase
   * 21, #434). Absent on every other hold, which binds as it always did.
   */
  kind?: 'gates';
  /** The gate's own plan and phase — the one phase a `gates` hold never binds. */
  owner?: { slug: string; phase: number };
  /** ISO. The ceiling of the quiet part; nothing moves a clock, each reader compares `now`. */
  until?: string;
  /** The gated repository's git common directory (what `--scope-only` and the lapse bind by). */
  repo?: string;
  /** `false` from the start under `--drain=scope`; absent reads as quiet. */
  quiet?: boolean;
};

/** What a caller of `holdBinds` says about the start it asks for. */
export type HoldStart = 'lane' | 'paperwork' | 'check' | 'heavy';

/** What `holdBinds` may be told about the start beyond the plan's slug. */
export type HoldAt = {
  /** The phase the start belongs to; null when it is no phase's (a judgement check). */
  phase?: number | null;
  /** `lane` when absent: the start every hold has always bound. */
  start?: HoldStart;
  /** The git common directories of the plan's repositories, when known. */
  repos?: readonly string[];
  /** ms epoch; the clock the ceiling is read against. */
  now?: number;
};

/**
 * A `gates` hold whose quiet part has ended: its ceiling passed, or it was
 * written `quiet: false` (`--drain=scope`). Binds only plans reaching `repo`.
 */
export function holdLapsed(
  hold: Pick<FleetHold, 'kind' | 'until' | 'quiet'> | null | undefined,
  now = Date.now(),
): boolean {
  if (!hold || hold.kind !== 'gates') return false;
  if (hold.quiet === false) return true;
  const until = hold.until ? Date.parse(hold.until) : NaN;
  return Number.isFinite(until) && now >= until;
}

/**
 * Does this hold keep `slug`'s automatic starts waiting?
 *
 * A hold with no `plans` binds everything, and so does a question with no
 * slug: a reader that cannot say whose start it is asking about is answered
 * as the conservative reader always was. The one place a hold is ever read as
 * less than total, so the rule cannot be spelled two ways.
 */
export function holdBinds(
  hold: Partial<Pick<FleetHold, 'at' | 'by' | 'plans' | 'kind' | 'owner' | 'until' | 'repo' | 'quiet'>> | null | undefined,
  slug?: string | null,
  at: HoldAt = {},
): boolean {
  if (!hold) return false;
  if (hold.plans && slug != null && !hold.plans.includes(slug)) return false;
  if (hold.kind === 'gates') {
    const start = at.start ?? 'lane';
    // Short read-only sessions and a person's judgement answer never wait on a gate.
    if (start === 'paperwork' || start === 'check') return false;
    // Its owner's phase is the work the gate waits for.
    if (hold.owner && slug != null && slug === hold.owner.slug && at.phase === hold.owner.phase) return false;
    if (!holdLapsed(hold, at.now)) return true;
    // Past its ceiling (or scope-only): only a plan reaching the gated repository. A reader
    // that cannot say which repositories a plan reaches is answered as the conservative one.
    if (!hold.repo || !at.repos) return true;
    return at.repos.includes(hold.repo);
  }
  return true;
}

/**
 * Read the marker, or `null`.
 *
 * Deliberately tolerant in one direction only (see the header note 3): every
 * failure — missing file, unreadable file, bad JSON, a record with no usable
 * `at` — answers "not frozen".
 */
export function readFleetHold(): FleetHold | null {
  return readHoldFile(FLEET_FREEZE_FILE);
}

/** One marker file, read with the tolerance note 3 describes. */
function readHoldFile(file: string): FleetHold | null {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<FleetHold> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const at = typeof parsed.at === 'string' ? parsed.at : '';
    if (!Number.isFinite(Date.parse(at))) return null;
    const by = typeof parsed.by === 'string' && parsed.by ? parsed.by : 'console';
    const hold: FleetHold = { at, by };
    if (parsed.kind === 'gates') {
      // A newer writer's fields: read with the same one-directional tolerance — a field that
      // is not usable is absent, never a reason to read the hold as lifted.
      hold.kind = 'gates';
      const o = parsed.owner as { slug?: unknown; phase?: unknown } | undefined;
      if (o && typeof o.slug === 'string' && o.slug && typeof o.phase === 'number' && Number.isInteger(o.phase)) {
        hold.owner = { slug: o.slug, phase: o.phase };
      }
      if (typeof parsed.until === 'string' && Number.isFinite(Date.parse(parsed.until))) hold.until = parsed.until;
      if (typeof parsed.repo === 'string' && parsed.repo) hold.repo = parsed.repo;
      if (parsed.quiet === false) hold.quiet = false;
    }
    return hold;
  } catch {
    log.warn('fleet.freeze-unreadable', { file });
    return null;
  }
}

/**
 * Write the marker. Returns what was written, so the caller announces the same
 * record the next reader will see rather than one it composed in parallel.
 */
export function writeFleetHold(by: string, at = new Date().toISOString()): FleetHold {
  const hold: FleetHold = { at, by: by || 'console' };
  mkdirSync(INSTANCE_STATE_DIR, { recursive: true });
  writeFileSync(FLEET_FREEZE_FILE, `${JSON.stringify(hold, null, 2)}\n`, 'utf8');
  return hold;
}

/**
 * Remove the marker. Idempotent — thawing a fleet nobody froze is not an error.
 *
 * Throws if the file is still there afterwards, and that is the point: the
 * caller nulls its cache on the strength of this call, so a swallowed failure
 * would leave the process believing it had thawed while the marker survived —
 * and the NEXT boot would re-freeze the whole fleet from a file nobody meant to
 * leave. A thaw that could not happen must say so loudly enough to be refused.
 */
export function clearFleetHold(): void {
  try {
    rmSync(FLEET_FREEZE_FILE, { force: true });
  } catch (error) {
    log.warn('fleet.thaw-failed', { file: FLEET_FREEZE_FILE, error });
  }
  if (readFleetHold()) {
    throw new Error(`the freeze marker could not be removed (${FLEET_FREEZE_FILE}) — the console is still frozen`);
  }
}

