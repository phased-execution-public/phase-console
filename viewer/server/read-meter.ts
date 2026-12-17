/**
 * The read meter (steady-console phase 6, N-56 N-57 #572) — the seam the tests
 * count through.
 *
 * The hub's console stalled for minutes at a time because a build after one run
 * event read every run file of every plan, deep-copied, twice; one issue-desk
 * press read ~388,000 files; the ten-second inbox sweep re-read every plan's
 * ledgers. None of it was visible as a number: a regression test could only time
 * the build, and a slow machine turns a timing into a flake. So every reader the
 * phase made incremental counts here, by kind, and a test asks how many reads a
 * build or a sweep made — a count does not care about the machine's load.
 *
 * Process-wide and nothing else: no reader branches on it, and the counters cost
 * one property increment per read.
 *
 *   - `run-file`    — a run record parsed off disk (`runner/state.ts` `readRunFile`)
 *   - `run-record`  — a run record handed to a reader, from the cache or not (`loadRun`)
 *   - `issue-ledger` — a plan's issue ledger read whole (`readIssueLedger`)
 *   - `issue-cache` — a repository's cached issue list read (`issues/fetch.ts` `readCache`)
 *   - `mailbox`     — a plan's mailbox read (`readMailbox`)
 *   - `rulings`     — a plan's ruling ledger read (`service-runs.ts` `runRulings`)
 *   - `human-steps` — the human-step ledger read, whole or from its tail (`human-steps.ts` `readLedger`)
 *   - `handled`     — the handled ledgers read, whole or from their tails (`turn/handled.ts` `rows`)
 *
 * Bytes are counted beside the reads where a reader reads by offset — the tail
 * reads' claim is "at most the growth plus one line", which only a byte count can
 * hold.
 */

export const READ_KINDS = Object.freeze([
  'run-file', 'run-record', 'issue-ledger', 'issue-cache', 'mailbox', 'rulings', 'human-steps', 'handled',
] as const);

export type ReadKind = (typeof READ_KINDS)[number];

const counts = new Map<ReadKind, number>();
const bytes = new Map<ReadKind, number>();

/** One read of `kind` — and, for a reader that knows it, how many bytes it read. */
export function countRead(kind: ReadKind, read = 0): void {
  counts.set(kind, (counts.get(kind) ?? 0) + 1);
  if (read > 0) bytes.set(kind, (bytes.get(kind) ?? 0) + read);
}

/** Every kind's count since the last reset — a kind never read is `0`. */
export function readCounts(): Record<ReadKind, number> {
  return Object.fromEntries(READ_KINDS.map((kind) => [kind, counts.get(kind) ?? 0])) as Record<ReadKind, number>;
}

/** Every kind's bytes since the last reset — only the readers that read by offset report any. */
export function readBytes(): Record<ReadKind, number> {
  return Object.fromEntries(READ_KINDS.map((kind) => [kind, bytes.get(kind) ?? 0])) as Record<ReadKind, number>;
}

/** Start counting from zero. */
export function resetReadCounts(): void {
  counts.clear();
  bytes.clear();
}
