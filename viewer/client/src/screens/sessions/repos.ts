/**
 * The repositories a session works in, and what it holds of them (design §5,
 * steady-console phase 29) — joined in the browser from what the page already
 * loads: the lock rows, then a lane's grant (its plan's Repos cell), then what
 * the registry says a person's or an agent's session holds (`holds`); another
 * console's claim on the same repository is a quiet mark (Pro).
 */

import { scopesIntersect } from '@shared/scope.js';
import type { FleetClaimRow, LockRow, SessionHolds } from '@/data/api';
import { countdown, relativeTime } from '@/lib/format';

/** Held by a lock here, its lease lapsed, claimed by another console, or only edited. */
export type RepoMark = 'held' | 'lapsed' | 'elsewhere' | 'edited';

export interface RowRepo {
  token: string;
  mark: RepoMark;
}

/** Held first, then what lapsed, then another console's, then what it only edited. */
const MARK_RANK: Readonly<Record<RepoMark, number>> = { held: 0, lapsed: 1, elsewhere: 2, edited: 3 };

/** A scope of everything, in words. */
export const EVERYTHING = 'everything';

/** A claim's tokens as the column says them: a claim that names none holds everything. */
export const claimTokens = (scope: readonly string[]): string[] =>
  scope.length ? scope.map((token) => (token === 'all' ? EVERYTHING : token)) : [EVERYTHING];

/** Does another console claim this repository? */
function claimedBy(token: string, claims: readonly FleetClaimRow[]): boolean {
  return claims.some((claim) => scopesIntersect(claim.scope, [token === EVERYTHING ? 'all' : token]));
}

export function sessionRepos(input: {
  /** The claims this session holds here. */
  locks: readonly LockRow[];
  /** A lane's grant: its plan's Repos cell. */
  granted?: readonly string[] | undefined;
  holds?: SessionHolds | undefined;
  /** Every other console's live claim. */
  claims?: readonly FleetClaimRow[] | undefined;
  /** This row's own run, when it is another console's lane. */
  runId?: string | undefined;
}): RowRepo[] {
  const marks = new Map<string, RepoMark>();
  const set = (token: string, mark: RepoMark) => {
    const had = marks.get(token);
    if (!had || MARK_RANK[mark] < MARK_RANK[had]) marks.set(token, mark);
  };
  for (const lock of input.locks)
    for (const token of claimTokens(lock.scope)) set(token, lock.lapsed ? 'lapsed' : 'held');
  // A live claim over everything covers whatever else it works in.
  const holdsAll = input.locks.some((lock) => !lock.lapsed && claimTokens(lock.scope).includes(EVERYTHING));
  const claims = input.claims ?? [];
  const holds = input.holds;
  const worked = [
    ...(input.granted ?? []),
    ...(holds && (holds.basis === 'touched' || holds.basis === 'declared') ? holds.scope : []),
  ];
  if (!holdsAll && worked.length)
    for (const token of claimTokens(worked)) set(token, claimedBy(token, claims) ? 'elsewhere' : 'edited');
  for (const claim of claims)
    if (input.runId && claim.runId === input.runId)
      for (const token of claimTokens(claim.scope)) set(token, 'elsewhere');
  return [...marks]
    .map(([token, mark]) => ({ token, mark }))
    .sort((a, b) => MARK_RANK[a.mark] - MARK_RANK[b.mark]);
}

/* ------------------------------------------------------------------ *
 * What a claim says, and who waits behind it
 * ------------------------------------------------------------------ */

/** One phase claim, as `slug#phase`. */
export const claimKey = (claim: { slug: string; phase: number }): string => `${claim.slug}#${claim.phase}`;

/** A phase queued behind one of a row's claims — another console's is named with its console. */
export interface Waiter {
  /** The claim it waits for, `claimKey`'s shape. */
  holder: string;
  slug: string;
  phase: number;
  console?: string;
}

/** Who is queued behind these claims: this console's queue (the lock rows), then the other consoles'. */
export function behindOf(locks: readonly LockRow[], elsewhere: readonly Waiter[] = []): Waiter[] {
  const held = new Set(locks.map(claimKey));
  return [
    ...locks.flatMap((lock) =>
      lock.blocking.flatMap((one) =>
        one.phase === null ? [] : [{ holder: claimKey(lock), slug: one.slug, phase: one.phase }],
      ),
    ),
    ...elsewhere.filter((one) => held.has(one.holder)),
  ];
}

export const waiterWords = (one: Waiter): string =>
  `${one.slug} phase ${one.phase}${one.console ? ` on the ${one.console} console` : ''}`;

/** How long a claim has left, or how long ago it lapsed. */
export function leaseWords(lock: Pick<LockRow, 'lapsed' | 'leaseUntil'>): string {
  if (lock.lapsed) return lock.leaseUntil ? `lapsed ${relativeTime(lock.leaseUntil)}` : 'lapsed';
  return countdown(lock.leaseUntil) || 'no lease end';
}

/** The claims of a row that cover one of its repositories — a claim over everything covers only that token. */
export const claimsOn = (token: string, locks: readonly LockRow[]): LockRow[] =>
  locks.filter((lock) => claimTokens(lock.scope).includes(token));

