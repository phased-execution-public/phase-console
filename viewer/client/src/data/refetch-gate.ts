/**
 * The inbox prefix's request rate (steady-console phases 7 and 43, #652).
 *
 * An inbox-moving event used to invalidate `keys.inbox()` outright, and TanStack's
 * default `cancelRefetch: true` then aborted the fetch in flight and began another:
 * with ten live lanes one open page asked for the heaviest builds the server has
 * 20–26 times a minute, and "the page asks again as soon as an answer arrives" —
 * the page's own traffic slowed the loop that answers every session's hooks.
 *
 * So an event here only MARKS the queries stale (anything that reads
 * `isInvalidated`, or mounts later, still sees it) and asks for ONE trailing
 * refetch of the active ones per coalescing window. At most one is in flight per
 * key, none is ever aborted, and events that arrive meanwhile yield exactly one
 * more after it lands. A slow answer widens the next window (2 s → 5 → 10 → 30,
 * ±20% jitter); a fast one brings it back to 2 s.
 *
 * Revision-first (phase 43, #652 item 5): the stream's `inbox` and `turn`
 * frames carry the revision a read would answer at, and every answer of Your
 * turn and the inbox says the revision it stands at (`x-phase-console-rev`,
 * `http.ts` reports it here). A tick whose revision every answer on screen
 * already holds schedules nothing — no mark, no request. A `429` from the
 * console's page limiter holds the lane until its `Retry-After` has passed.
 */
import type { QueryClient, QueryKey } from '@tanstack/react-query';

const WINDOWS_MS = [2000, 5000, 10000, 30000];
/** An answer slower than this widens the next window. */
const SLOW_MS = 1500;
const JITTER = 0.2;

/** The two answers under the inbox prefix that carry a page revision. */
export type PageRevKind = 'inbox' | 'turn';
/** What an `inbox` or `turn` frame says a read would answer at. */
export type PageRevs = Partial<Record<PageRevKind, string>>;

interface Lane {
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  /** An event arrived since the last refetch began. */
  pending: boolean;
  level: number;
}

const lanes = new Map<string, Lane>();
/** The revision each answer on screen stands at — null when it said none. */
const held = new Map<PageRevKind, string | null>();
/** No refetch begins before this instant: the page limiter's `Retry-After`. */
let notBefore = 0;

/** Injectable so the tests are deterministic. */
export const gateClock = { now: (): number => Date.now(), random: (): number => Math.random() };

/** Test seam only — forgets every lane, revision and wait, and cancels the timers. */
export function __resetRefetchGateForTests(): void {
  for (const lane of lanes.values()) if (lane.timer) clearTimeout(lane.timer);
  lanes.clear();
  held.clear();
  notBefore = 0;
  gateClock.now = () => Date.now();
  gateClock.random = () => Math.random();
}

/** An answer of Your turn or the inbox landed, at this page revision (`http.ts`). */
export function noteAnswerRev(kind: PageRevKind, rev: string | null): void {
  held.set(kind, rev);
}

/** The console's page limiter said wait (`429`, `Retry-After`): no refetch starts sooner. */
export function noteRetryAfter(ms: number): void {
  notBefore = Math.max(notBefore, gateClock.now() + Math.max(0, ms));
}

/** Does every answer on screen already stand at the revisions this tick names? Then the tick is news about nothing. */
export function alreadyHeld(revs: PageRevs | undefined): boolean {
  if (!revs || !held.size) return false;
  for (const [kind, rev] of held) {
    if (rev === null || revs[kind] === undefined || revs[kind] !== rev) return false;
  }
  return true;
}

function delayOf(level: number): number {
  const base = WINDOWS_MS[level]!;
  // The base window stays exact; only a widened one is spread, so tabs do not re-converge.
  const window = level === 0 ? base : Math.round(base * (1 + JITTER * (2 * gateClock.random() - 1)));
  return Math.max(window, notBefore - gateClock.now());
}

function arm(client: QueryClient, key: QueryKey, lane: Lane, hidden: () => boolean): void {
  lane.timer = setTimeout(() => {
    lane.timer = null;
    // A hidden tab makes no request; `live-share` re-reads everything when it is seen again.
    if (hidden()) {
      lane.pending = false;
      return;
    }
    // Still inside a `Retry-After` the window did not cover: wait out the rest.
    if (notBefore > gateClock.now()) {
      arm(client, key, lane, hidden);
      return;
    }
    lane.pending = false;
    lane.inFlight = true;
    const began = gateClock.now();
    const done = (): void => {
      const took = gateClock.now() - began;
      lane.level = took > SLOW_MS ? Math.min(lane.level + 1, WINDOWS_MS.length - 1) : 0;
      lane.inFlight = false;
      if (lane.pending) arm(client, key, lane, hidden);
    };
    client.refetchQueries({ queryKey: key, type: 'active' }, { cancelRefetch: false }).then(done, done);
  }, delayOf(lane.level));
}

/**
 * An event moved `key`: mark it stale now, and refetch what is on screen once
 * per window — unless the event names the revisions the page already holds.
 */
export function markAndSchedule(
  client: QueryClient,
  key: QueryKey,
  hidden: () => boolean,
  revs?: PageRevs,
): void {
  if (alreadyHeld(revs)) return;
  void client.invalidateQueries({ queryKey: key, refetchType: 'none' });
  const id = JSON.stringify(key);
  let lane = lanes.get(id);
  if (!lane) lanes.set(id, (lane = { timer: null, inFlight: false, pending: false, level: 0 }));
  lane.pending = true;
  if (!lane.timer && !lane.inFlight) arm(client, key, lane, hidden);
}
