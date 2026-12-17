/**
 * What a run frame is on the wire (steady-console phase 7, register N-58).
 *
 * A `run:run` or `run:state` event carries the whole run record in process —
 * the service's own listeners read its halt, its phases, its resolution. On
 * the wire it carried the same record, and a run record is fat: every
 * attempt, every rung, every verification line. One run's frame reached
 * 913 KB; a browser that reconnected with `Last-Event-ID` was handed the last
 * 200 events at once, every run frame whole, past the writer's 4 MiB cap. The
 * writer retired it as a slow client, the browser came back with the same id,
 * and the replay began again — 17 "Reconnecting" loops of 3–8 minutes on the
 * hub, 2,006 dropped clients.
 *
 * No page reads a run frame's payload: the client's effect for both events is
 * a refetch of the runs and the run, scoped by the slug. So the wire carries
 * what a refetch needs and a glance can use — `{ runId, slug, rev, summary }`,
 * the summary being exactly the slim row `GET /api/runs` answers, so a frame
 * and the list cannot disagree — and the event log keeps that form, never the
 * record by reference.
 *
 * A replay needs only the newest frame per run: each is the whole of what
 * changed, so an older one is superseded before it could be painted.
 */

import { slimRun, type SlimRun } from '../runs-projection.ts';
import type { LaneLiveness } from '../runner/liveness.ts';
import type { RunState } from '../runner/state.ts';

/** The events whose payload is a run record in process and its summary on the wire. */
export const RUN_FRAME_EVENTS: readonly string[] = Object.freeze(['run:run', 'run:state']);

/** A run frame as a client reads it. `rev` climbs per run, on every such frame. */
export type RunWireFrame = {
  runId: string;
  slug: string;
  rev: number;
  summary: SlimRun | Pick<SlimRun, 'id' | 'slug' | 'status'>;
};

export type WireFrameDeps = {
  /** The run's next revision: the caller moves it on every run frame it emits. */
  rev(runId: string): number;
  /** The run's live lanes — what `?view=slim` reads beside the record. */
  liveness(slug: string, state: RunState): LaneLiveness[];
  /** The phases the plan's board reads done, as the console holds it (steady-console phase 23, N-14). */
  boardDone?(slug: string): ReadonlySet<number> | null;
};

export function isRunFrame(event: string): boolean {
  return RUN_FRAME_EVENTS.includes(event);
}

/**
 * The wire form of one event: a run frame becomes its summary and a revision;
 * every other event is left exactly as it is, the same object.
 *
 * A run frame that carries no record (nothing emits one, but a payload is
 * `unknown`) is left alone too — it holds no record to keep.
 */
export function wireFrame(event: string, data: unknown, deps: WireFrameDeps): unknown {
  if (!isRunFrame(event)) return data;
  const state = (data as { state?: RunState } | null | undefined)?.state;
  if (!state || typeof state !== 'object' || typeof state.id !== 'string') return data;
  let liveness: LaneLiveness[] = [];
  try { liveness = deps.liveness(state.slug, state); } catch { /* the summary, without its lanes */ }
  let summary: RunWireFrame['summary'];
  try {
    let boardDone: ReadonlySet<number> | null = null;
    try { boardDone = deps.boardDone?.(state.slug) ?? null; } catch { /* the row, on the record's own words */ }
    summary = slimRun(state, liveness, Date.now(), boardDone);
  } catch {
    // A record too partial to project still names itself: the client's
    // refetch is what the frame is for, and the refetch reads the real thing.
    summary = { id: state.id, slug: state.slug, status: state.status };
  }
  return { runId: state.id, slug: state.slug, rev: deps.rev(state.id), summary } satisfies RunWireFrame;
}

const runIdOf = (data: unknown): string | null => {
  const runId = (data as { runId?: unknown } | null | undefined)?.runId;
  return typeof runId === 'string' ? runId : null;
};

/**
 * A replay as it is sent: the newest run frame per run, everything else as the
 * log holds it, in the log's order.
 */
export function compactReplay<T extends { event: string; data: unknown }>(events: readonly T[]): T[] {
  const newest = new Map<string, T>();
  for (const entry of events) {
    if (!isRunFrame(entry.event)) continue;
    const runId = runIdOf(entry.data);
    if (runId) newest.set(runId, entry);
  }
  return events.filter((entry) => {
    if (!isRunFrame(entry.event)) return true;
    const runId = runIdOf(entry.data);
    return runId === null || newest.get(runId) === entry;
  });
}

/**
 * What a replay would put on this client's socket, in bytes — the frames as
 * the writer formats them. A partial (`run:stream`) counts only for a run the
 * client takes partials for: the writer sends no other.
 */
export function replayBytes(
  events: readonly { id: number; event: string; data: unknown }[],
  streams: readonly string[],
): number {
  const takes = new Set(streams);
  let bytes = 0;
  for (const entry of events) {
    if (entry.event === 'run:stream') {
      const runId = runIdOf(entry.data);
      if (!takes.size || (runId !== null && !takes.has(runId))) continue;
    }
    bytes += Buffer.byteLength(`id: ${entry.id}\nevent: ${entry.event}\ndata: ${JSON.stringify(entry.data)}\n\n`);
  }
  return bytes;
}
