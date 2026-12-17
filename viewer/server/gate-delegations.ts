/**
 * Gate delegations (steady-console phase 26, #564, N-23): a person's standing
 * word that a NAMED delegate may approve one plan's manual gates — and, as the
 * grant's `covers` says, answer that plan's approval cards — until an expiry.
 *
 * The grants live in `docs/handoffs/<slug>/gate-delegations.md`, written by
 * `gate-approve.sh` alone, and the engine is their one reader
 * (`phase-graph.sh <slug> --gate-delegations [N]`), so the console, the script
 * and the clearance never disagree about which grant is live. This module is
 * the console's side of that read:
 *
 *   - `readDelegations` — the engine's answer through the one result type: a
 *     read that died is `unreadable`, never an empty list and never
 *     "delegated" (a dead read once opened gates, #508);
 *   - `delegationReaches` — the scope test a delegated press is held to;
 *   - `DelegationEvents` — the once-only record of what happened to the
 *     grants (granted, used, revoked, expired, refused) under the instance's
 *     state: each event is logged once, and a restart logs no second line.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { DELEGATION_COVERS, DELEGATION_STATES } from '../shared/door-model.js';
import { describeUnreadable, engineRead, run, type EngineOptions } from './engine.ts';
import { log } from './log.ts';

export type DelegationState = (typeof DELEGATION_STATES)[number];
export type DelegationCover = (typeof DELEGATION_COVERS)[number];

/** One grant row, with the state the engine computed for it now. */
export type Delegation = {
  id: string;
  slug: string;
  delegate: string;
  /** The phases it names; null — every phase of the plan. */
  phases: number[] | null;
  /** The word a gate's `Gate-check: manual <text>` must hold; null — any gate. */
  class: string | null;
  covers: string[];
  /** ISO 8601 UTC. */
  expires: string;
  /** Who granted it — a person's name. */
  by: string;
  granted: string;
  /** The door the grant came through, as the script read it: `console` or `terminal` for a grant that counts. */
  door: string;
  /** `<instant> by <who> (<door>)`, or null. */
  revoked: string | null;
  state: DelegationState;
  /** The state's sentence: `until …`, `expired at …`, `revoked …`, or why it is ignored. */
  why: string;
  /** With a phase asked: `yes`, or why the grant does not reach that phase's gate. */
  reaches?: string;
};

export type DelegationsRead =
  | { kind: 'ok'; grants: Delegation[] }
  | { kind: 'unreadable'; detail: string };

/** The engine's TSV, one grant a line: id delegate phases class covers expires by granted door revoked state why [reaches]. */
export function parseDelegations(slug: string, text: string): Delegation[] {
  const out: Delegation[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const cells = line.split('\t');
    if (cells.length < 12) continue;
    const [id, delegate, phases, cls, covers, expires, by, granted, door, revoked, state, why, reaches] = cells as string[];
    if (!(DELEGATION_STATES as readonly string[]).includes(state!)) continue;
    out.push({
      id: id!, slug, delegate: delegate!,
      phases: phases === '-' || !phases ? null : phases.split(',').map(Number).filter(Number.isInteger),
      class: cls === '-' || !cls ? null : cls,
      covers: (covers ?? '').split(',').filter(Boolean),
      expires: expires!, by: by!, granted: granted!, door: door!,
      revoked: revoked === '-' || !revoked ? null : revoked,
      state: state as DelegationState, why: why ?? '',
      ...(reaches !== undefined ? { reaches } : {}),
    });
  }
  return out;
}

/**
 * Read a plan's grants from the engine — never cached: a grant expires on the
 * clock, which moves no plan revision. With `phase`, each grant says whether it
 * reaches that phase's gate.
 */
export async function readDelegations(
  opts: EngineOptions, slug: string, phase?: number, env?: Record<string, string>,
): Promise<DelegationsRead> {
  const result = await run(
    opts, 'phase-graph.sh', [slug, '--gate-delegations', ...(phase ? [String(phase)] : [])],
    undefined, env ? { env } : undefined,
  );
  const read = engineRead(result);
  if (read.kind === 'unreadable') return { kind: 'unreadable', detail: describeUnreadable(read.unreadable) };
  if (result.code !== 0) {
    return { kind: 'unreadable', detail: `phase-graph.sh --gate-delegations exited ${result.code}: ${`${result.stderr ?? ''}`.trim().slice(0, 300)}` };
  }
  return { kind: 'ok', grants: parseDelegations(slug, `${result.stdout ?? ''}`) };
}

/**
 * Does this grant carry a delegate's press — `null` when it does, else why not,
 * in a sentence the refusal says whole. The press names its grant, its
 * delegate (`by`) and what it is: a gate (`cover: 'gates'`, read with the
 * phase asked, so `reaches` says whether its phases and class hold that gate)
 * or a card of one kind.
 */
export function delegationReaches(
  grant: Delegation | undefined, press: { id: string; slug: string; by: string; cover: string },
): string | null {
  if (!grant) return `${press.slug} holds no delegation ${press.id} — a grant is one plan's`;
  if (grant.slug !== press.slug) return `delegation ${press.id} is ${grant.slug}'s, not ${press.slug}'s — a grant is one plan's`;
  if (grant.state !== 'live') return `delegation ${grant.id} is ${grant.state} — ${grant.why}`;
  if (grant.delegate !== press.by) return `"${press.by}" is not the delegate delegation ${grant.id} names (${grant.delegate})`;
  if (!grant.covers.includes(press.cover)) return `delegation ${grant.id} covers ${grant.covers.join(', ')}, not ${press.cover}`;
  if (press.cover === 'gates' && grant.reaches !== undefined && grant.reaches !== 'yes') {
    return `delegation ${grant.id} does not reach this gate: ${grant.reaches}`;
  }
  return null;
}

/** The journal rows this record writes, each once per event. */
export const DELEGATION_EVENTS = Object.freeze([
  'gate.delegation-granted',
  'gate.delegation-used',
  'gate.delegation-revoked',
  'gate.delegation-expired',
  'gate.delegation-refused',
] as const);

export type DelegationEvent = (typeof DELEGATION_EVENTS)[number];

/**
 * The once-only record of what happened to the grants, under the instance's
 * state (`<state>/gate-delegation-events.ndjson`): one line per event, keyed,
 * so a grant seen at every read is logged `granted` once, and a restart that
 * reads it again writes no second line.
 */
export class DelegationEvents {
  private keys: Set<string> | null = null;
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  private seen(): Set<string> {
    if (this.keys) return this.keys;
    const keys = new Set<string>();
    if (existsSync(this.file)) {
      for (const line of readFileSync(this.file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line) as { key?: unknown };
          if (typeof row.key === 'string') keys.add(row.key);
        } catch { /* a torn line is skipped, never fatal */ }
      }
    }
    this.keys = keys;
    return keys;
  }

  /** Whether this event was already recorded. */
  has(key: string): boolean {
    return this.seen().has(key);
  }

  /** Record and log one event — false when its key was already recorded. */
  note(key: string, event: DelegationEvent, data: Record<string, unknown>): boolean {
    const keys = this.seen();
    if (keys.has(key)) return false;
    keys.add(key);
    const at = new Date().toISOString();
    let said: Record<string, unknown> = data;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      appendFileSync(this.file, `${JSON.stringify({ key, event, at, ...data })}\n`);
    } catch (error) {
      // The line is still logged — with why the record could not keep it.
      said = { ...data, recorded: false, error: String(error) };
    }
    // One literal call per name, so each is a documented row (`docs/journal-events.md`).
    switch (event) {
      case 'gate.delegation-granted': log.info('gate.delegation-granted', said); break;
      case 'gate.delegation-used': log.info('gate.delegation-used', said); break;
      case 'gate.delegation-revoked': log.info('gate.delegation-revoked', said); break;
      case 'gate.delegation-expired': log.info('gate.delegation-expired', said); break;
      case 'gate.delegation-refused': log.warn('gate.delegation-refused', said); break;
    }
    return true;
  }

  /** Every event recorded so far, oldest first. */
  all(): Record<string, unknown>[] {
    if (!existsSync(this.file)) return [];
    const out: Record<string, unknown>[] = [];
    for (const line of readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line) as Record<string, unknown>); } catch { /* skipped */ }
    }
    return out;
  }
}

/**
 * Fold what a read of a plan's grants shows into the record: a grant made
 * anywhere (the console, a person's terminal) is logged `granted` once; one the
 * engine reads revoked or expired, `revoked` / `expired` once; and each gate
 * row a delegate wrote (`Door: delegated:<id>`) `used` once.
 */
export function foldDelegationEvents(
  events: DelegationEvents, slug: string, grants: readonly Delegation[], uses: readonly DelegatedRow[] = [],
): void {
  for (const grant of grants) {
    if (grant.state === 'ignored') continue;
    const base = {
      slug, id: grant.id, delegate: grant.delegate, phases: grant.phases, class: grant.class,
      covers: grant.covers, expires: grant.expires, by: grant.by, door: grant.door,
    };
    events.note(`granted:${slug}:${grant.id}`, 'gate.delegation-granted', { ...base, granted: grant.granted });
    if (grant.state === 'revoked') events.note(`revoked:${slug}:${grant.id}`, 'gate.delegation-revoked', { ...base, revoked: grant.revoked });
    if (grant.state === 'expired') events.note(`expired:${slug}:${grant.id}`, 'gate.delegation-expired', base);
  }
  for (const use of uses) {
    events.note(
      `used:${slug}:${use.grant}:gate:${use.phase}:${use.date}`, 'gate.delegation-used',
      { slug, id: use.grant, delegate: use.by, kind: 'gate', phase: use.phase, date: use.date },
    );
  }
}

/** A gate-status.md row a delegate wrote. */
export type DelegatedRow = { phase: number; by: string; date: string; grant: string };

/** The approved rows of a gate-status.md text whose Door is `delegated:<id>`. */
export function delegatedRows(text: string): DelegatedRow[] {
  const out: DelegatedRow[] = [];
  for (const line of text.split('\n')) {
    if (!/^\s*\|/.test(line)) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    const phase = Number(cells[1]);
    const door = cells[6] ?? '';
    if (!Number.isInteger(phase) || cells[2]?.toLowerCase() !== 'yes') continue;
    const grant = /^delegated:([0-9a-f]{12})$/.exec(door)?.[1];
    if (grant) out.push({ phase, by: cells[3] ?? '', date: cells[4] ?? '', grant });
  }
  return out;
}
