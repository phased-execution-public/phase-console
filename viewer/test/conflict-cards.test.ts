/**
 * A conflict card tells the truth and keeps its answer (steady-console phase 10).
 *
 * #532 — a card answered Leave came back unchanged: ONE inbox build without the
 * run's git facts pruned the ack, because the prune keeps only the ids that
 * build produced.
 *   CC-1  the thread's case: build with the pair, ack, build with the radar
 *         empty, build with the pair — still acknowledged; and through
 *         `ACK_ABSENT_GRACE_MS` of absence;
 *   CC-2  absent past the grace, it reads as new — whether or not a prune ran
 *         in between;
 *   CC-3  its conflicting paths change → a new fingerprint → it reads as new;
 *   CC-4  a legacy ack with no fingerprint stands while its item stands; the
 *         fingerprint is 12 hex of the pair and its sorted paths.
 *
 * #574 — the card recommended Serialize for a clash the run's branch did not
 * make, and offered it while the press would 409.
 *   CC-5  the target's branch changed none of the conflicting files since it
 *         left the base → Leave recommended, "inherited from <base>";
 *   CC-6  it changed one → Serialize recommended;
 *   CC-7  its own files unknown → nothing recommended;
 *   CC-8  the target run has a phase in flight → Serialize is not offered, and
 *         the card names the phases.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as inbox from '../server/inbox.ts';
import * as attention from '../shared/attention-model.js';
import type { InboxFacts, InboxItem, InboxView } from '../server/inbox.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

function ackDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pc-cc-'));
  TRASH.push(dir);
  return dir;
}

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-08T10:00:00.000Z');
/** The grace, or ten minutes before it existed — the red run reads the same clock. */
const GRACE: number = (attention as Record<string, unknown>).ACK_ABSENT_GRACE_MS as number ?? 10 * MINUTE;

const OLDER = { slug: 'alpha', branch: 'pe/alpha', startedAt: '2026-12-08T08:00:00.000Z', isolation: 'worktree' };
const YOUNGER = { slug: 'beta', branch: 'pe/beta', startedAt: '2026-12-08T09:00:00.000Z', isolation: 'worktree' };
const PAIR = { a: 'pe/alpha', b: 'pe/beta', state: 'conflicted', files: ['ledger.py'] };

function facts(pair: Record<string, unknown> | null, younger: Record<string, unknown> = {}): InboxFacts {
  return {
    flags: { allowRun: true },
    git: pair ? [{ ...OLDER, radar: [pair] }, { ...YOUNGER, ...younger, radar: [pair] }] : [],
  } as unknown as InboxFacts;
}

/** One build as the service makes it: the acks file read, every item marked, then the prune. */
function cycle(dir: string, base: InboxFacts, now: number): InboxView {
  const view = inbox.buildInbox({ ...base, acks: inbox.readAcks(dir) }, now, { all: true });
  inbox.pruneAcks(dir, view.items.map((item) => item.id), { now });
  return view;
}

function conflictOf(view: InboxView): InboxItem {
  const card = view.items.find((item) => item.kind === 'conflict' && item.title.includes('would not merge'));
  assert.ok(card, `a conflict card: ${JSON.stringify(view.items.map((item) => item.title))}`);
  return card;
}

/** A person presses Leave: the ack, stamped with the card's fingerprint as the service stamps it. */
function leave(dir: string, card: InboxItem, now: number): void {
  inbox.writeAck(dir, card.id, 'person', new Date(now).toISOString(), (card as { fingerprint?: string }).fingerprint);
}

test('CC-1 (#532): a card answered Leave stays answered through a build without the run\'s git facts, and through the grace', () => {
  const dir = ackDir();
  const card = conflictOf(cycle(dir, facts(PAIR), T0));
  leave(dir, card, T0 + 1_000);
  // The thread's case: one build that could not read the run's git facts.
  cycle(dir, facts(null), T0 + MINUTE);
  assert.ok(conflictOf(cycle(dir, facts(PAIR), T0 + 2 * MINUTE)).ack, 'still acknowledged after one build without the pair');
  // Absent again, for just under the grace.
  cycle(dir, facts(null), T0 + 3 * MINUTE);
  cycle(dir, facts(null), T0 + 3 * MINUTE + GRACE - MINUTE);
  assert.ok(conflictOf(cycle(dir, facts(PAIR), T0 + 3 * MINUTE + GRACE - 30_000)).ack,
    'still acknowledged after nearly the whole grace of absence');
});

test('CC-2 (#532): absent past ACK_ABSENT_GRACE_MS, it reads as new — with or without a prune in between', () => {
  assert.equal((attention as Record<string, unknown>).ACK_ABSENT_GRACE_MS, 10 * MINUTE, 'the grace is ten minutes, beside the other attention clocks');
  const pruned = ackDir();
  const one = conflictOf(cycle(pruned, facts(PAIR), T0));
  leave(pruned, one, T0 + 1_000);
  cycle(pruned, facts(null), T0 + MINUTE);
  cycle(pruned, facts(null), T0 + MINUTE + GRACE + 1_000);
  assert.equal(conflictOf(cycle(pruned, facts(PAIR), T0 + 2 * MINUTE + GRACE)).ack, undefined, 'pruned after the grace: new');

  const quiet = ackDir();
  const two = conflictOf(cycle(quiet, facts(PAIR), T0));
  leave(quiet, two, T0 + 1_000);
  cycle(quiet, facts(null), T0 + MINUTE);
  // No build at all until it returns, past the grace: the stamp itself says so.
  assert.equal(conflictOf(cycle(quiet, facts(PAIR), T0 + MINUTE + GRACE + 1_000)).ack, undefined, 'absent past the grace: new');
});

test('CC-3 (#532): its conflicting paths change — a new fingerprint — and it reads as new', () => {
  const dir = ackDir();
  const card = conflictOf(cycle(dir, facts(PAIR), T0));
  leave(dir, card, T0 + 1_000);
  assert.ok(conflictOf(cycle(dir, facts(PAIR), T0 + MINUTE)).ack, 'the same conflict stays answered');
  const moved = conflictOf(cycle(dir, facts({ ...PAIR, files: ['ledger.py', 'schema.sql'] }), T0 + 2 * MINUTE));
  assert.equal(moved.id, card.id, 'the same pair, the same card');
  assert.notEqual((moved as { fingerprint?: string }).fingerprint, (card as { fingerprint?: string }).fingerprint);
  assert.equal(moved.ack, undefined, 'a different conflict is a new question');
});

test('CC-4 (#532): the fingerprint is 12 hex of the pair and its sorted paths, and a legacy ack with none stands', () => {
  const card = conflictOf(inbox.buildInbox(facts({ ...PAIR, files: ['b.ts', 'a.ts'] }), T0));
  const print = (card as { fingerprint?: string }).fingerprint;
  assert.match(print ?? '', /^[0-9a-f]{12}$/);
  const swapped = conflictOf(inbox.buildInbox(facts({ ...PAIR, a: 'pe/beta', b: 'pe/alpha', files: ['a.ts', 'b.ts'] }), T0));
  assert.equal((swapped as { fingerprint?: string }).fingerprint, print, 'order-independent, like the pair key');
  const legacy = inbox.buildInbox({
    ...facts({ ...PAIR, files: ['b.ts', 'a.ts'] }),
    acks: { [card.id]: { at: new Date(T0 - MINUTE).toISOString(), by: 'person' } },
  }, T0, { all: true });
  assert.ok(conflictOf(legacy).ack, 'an ack written before fingerprints stands while its item stands');
});

test('CC-5 (#574): the target never changed a conflicting file since it left the base — Leave, "inherited from <base>"', () => {
  const card = conflictOf(inbox.buildInbox(facts({ ...PAIR, own: { a: ['ledger.py'], b: [] }, base: 'origin/main' }), T0));
  assert.equal(card.slug, 'beta', 'the younger isolated run is the target');
  const recommended = card.options?.filter((option) => option.recommended).map((option) => option.id);
  assert.deepEqual(recommended, ['leave'], JSON.stringify(card.options));
  assert.match(card.how, /inherited from origin\/main — resolved when pe\/alpha lands/);
  assert.ok(card.actions.some((action) => action.verb === 'serialize'), 'Serialize is still offered — just not recommended');
});

test('CC-6 (#574): the target changed a conflicting file — Serialize is recommended', () => {
  const card = conflictOf(inbox.buildInbox(facts({ ...PAIR, own: { a: [], b: ['ledger.py'] }, base: 'origin/main' }), T0));
  const recommended = card.options?.filter((option) => option.recommended).map((option) => option.id);
  assert.deepEqual(recommended, ['serialize'], JSON.stringify(card.options));
  assert.doesNotMatch(card.how, /inherited from/);
});

test('CC-7 (#574): which files the target changed is unknown — nothing is recommended', () => {
  const card = conflictOf(inbox.buildInbox(facts(PAIR), T0));
  assert.deepEqual(card.options?.filter((option) => option.recommended), [], JSON.stringify(card.options));
});

test('CC-8 (#574): while the target run has phases in flight, Serialize is not offered and the card names them', () => {
  const card = conflictOf(inbox.buildInbox(facts({ ...PAIR, own: { a: [], b: ['ledger.py'] }, base: 'origin/main' }, { inFlight: [4, 7] }), T0));
  assert.ok(!card.actions.some((action) => action.verb === 'serialize'), 'no door that would 409');
  assert.ok(!card.options?.some((option) => option.id === 'serialize'), 'no option that would 409');
  assert.match(card.how, /phases 4, 7/);
  assert.match(card.how, /once they stop/);
  assert.deepEqual(card.options?.map((option) => option.id), ['leave']);
});
