/**
 * The words a heavy job is told in (steady-console phase 21, #477) — why a
 * line counts as heavy (`HeavyBy`, `server/load-reading.ts`) and what a
 * seat or a place in line is FOR (`purpose`). One owner, imported by identity:
 * the Queue page's *Heavy jobs* section reads them here.
 *
 * Dependency-free ESM.
 */

/**
 * `heavyBy` → the clause that finishes "it is heavy because …". The server's
 * `heavyWhy` carries the same sentences, with the measured worst filled in;
 * `heavyReason` below is that function for the client.
 * @type {Readonly<Record<'plan' | 'suite' | 'history' | 'light-history' | 'lead' | 'not-a-runner', string>>}
 */
export const HEAVY_BY_WORDS = Object.freeze({
  plan: 'the plan marks it `# heavy`',
  suite: 'it runs a whole suite',
  history: 'its slowest recent run was long',
  'light-history': 'its slowest recent run was short',
  lead: 'it starts a suite or a build and was never measured',
  'not-a-runner': 'it runs no suite or build',
});

/**
 * What a heavy job is for, in plain words.
 * @type {Readonly<Record<string, string>>}
 */
export const HEAVY_PURPOSE_WORDS = Object.freeze({
  verify: 'A phase’s verification',
  baseline: 'A baseline run',
  watch: 'A watched run',
  'session-job': 'A session’s own long job',
  'kept-job': 'A kept job — its session’s own detached run',
});

/** @param {string} purpose */
export function heavyPurpose(purpose) {
  return HEAVY_PURPOSE_WORDS[purpose] ?? purpose;
}

/**
 * The sentence for one line's `heavyBy`, with the measured worst folded in as
 * the server's `heavyWhy` does it; empty when the server did not say.
 * @param {string | undefined} by
 * @param {number | undefined} worstMs
 */
export function heavyReason(by, worstMs) {
  if (!by || !(by in HEAVY_BY_WORDS)) return '';
  if (by === 'history') return `its slowest recent run took ${Math.round((worstMs ?? 0) / 60_000)} min`;
  if (by === 'light-history') return `its slowest recent run took ${Math.round((worstMs ?? 0) / 1_000)} s`;
  return HEAVY_BY_WORDS[/** @type {keyof typeof HEAVY_BY_WORDS} */ (by)];
}

/** Why a line waits. @type {Readonly<Record<string, string>>} */
export const HEAVY_WAIT_WORDS = Object.freeze({
  budget: 'every seat is taken',
  load: 'the machine is busy',
  hold: 'a release gate holds the machine',
});
