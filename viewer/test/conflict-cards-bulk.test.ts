/**
 * A mass of conflict cards is answered as one act, folded per pair, and never
 * raised for a conflict neither branch made (steady-console phase 46, #659).
 *
 * The hub, 2026-12-08: an update restart raised 93 conflict cards — 86 pairs,
 * and 7 more ids for pairs already on the page; 67 of them were run branches
 * conflicting only in docs each inherited from `main` at a different time. The
 * supervisor answered Leave one press at a time; each press cost a build, and
 * the console went down for every lane with 8 of 93 answered.
 *
 *   CB-1  93 cards of one run: each offers *Leave all 93 for this run*; one
 *         `POST /api/inbox/ack {run, answer: 'leave'}` answers all 93 from ONE
 *         build, one ack write and one `inbox` event — and a settled record
 *         each, so every card is Done; the next build shows them all seen.
 *   CB-2  four spellings of one pair (`pe/a`, `origin/pe/a`, `refs/heads/…`,
 *         `refs/remotes/origin/…`) are ONE card, named in one spelling.
 *   CB-3  a conflict whose files neither branch's own commits touched (both
 *         `own` lists empty) raises no card; one side's own file raises it.
 *   CB-4  one pair of branches in two repositories is one pair class: each
 *         card offers *Leave all 2 for this pair*, and `{pairClass}` answers
 *         exactly those two.
 *   CB-5  a session's or the supervisor's bulk press marks the cards seen and
 *         settles none — a person's page moves only on a person's answer.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as inbox from '../server/inbox.ts';
import type { InboxFacts, InboxItem, InboxView } from '../server/inbox.ts';
import { call, harness, type Harness } from './turn-harness.ts';

const ALPHA = { slug: 'alpha', branch: 'pe/alpha', startedAt: '2026-12-08T08:00:00.000Z', isolation: 'worktree' };
const BETA = { slug: 'beta', branch: 'pe/beta', startedAt: '2026-12-08T09:00:00.000Z', isolation: 'worktree' };

function factsOf(git: Record<string, unknown>[]): InboxFacts {
  return { flags: { allowRun: true }, git } as unknown as InboxFacts;
}

/** The radar's conflict cards — by their selectors, since a long title is cut (#377). */
function cardsOf(view: InboxView): InboxItem[] {
  return view.items.filter((item) => item.kind === 'conflict' && Boolean(item.conflict));
}

/** 93 conflicts of alpha's branch, each with a branch of its own that belongs to no run (`prefix` keeps tests' acks apart). */
function ninetyThree(prefix = 'f'): InboxFacts {
  const radar = Array.from({ length: 93 }, (_, i) => ({ a: 'pe/alpha', b: `feature/${prefix}${String(i).padStart(2, '0')}`, state: 'conflicted', files: [`docs/plan-${i}.md`] }));
  return factsOf([{ ...ALPHA, radar }]);
}

/** The service's build, served from these facts — counted. */
function served(h: Harness, facts: InboxFacts): { builds: () => number; events: () => number } {
  let builds = 0;
  let events = 0;
  const svc = h.svc as unknown as { attention: (all?: boolean) => Promise<InboxView>; emit: (type: string, data: unknown) => void };
  svc.attention = async () => {
    builds += 1;
    return inbox.buildInbox({ ...facts, acks: inbox.readAcks(inbox.INBOX_ACKS_DIR) }, Date.now(), { all: true });
  };
  const emit = svc.emit.bind(h.svc);
  svc.emit = (type: string, data: unknown) => { if (type === 'inbox') events += 1; emit(type, data); };
  return { builds: () => builds, events: () => events };
}

test('CB-1 — 93 cards of one run are answered by one call, from one build, one write and one event — each settled', async () => {
  const facts = ninetyThree();
  const first = cardsOf(inbox.buildInbox(facts, Date.now(), { all: true }));
  assert.equal(first.length, 93);
  for (const card of first) {
    const all = card.options?.find((option) => option.id === 'leave-run');
    assert.equal(all?.label, 'Leave all 93 for this run (alpha)');
    assert.deepEqual(all?.verb.body, { run: 'alpha', answer: 'leave' });
    assert.deepEqual(card.conflict?.runs, ['alpha']);
  }
  const h = harness();
  try {
    const count = served(h, facts);
    const answered = await call(h.svc, 'POST', '/api/inbox/ack', { run: 'alpha', answer: 'leave' });
    assert.equal(answered.status, 200, JSON.stringify(answered.body).slice(0, 300));
    assert.equal(answered.body.acked, 93);
    assert.equal(answered.body.settled, 93, 'a settled record per card: each moves to Done');
    assert.equal(count.builds(), 1, 'one build for the lot');
    assert.equal(count.events(), 1, 'one inbox event for the lot');
    const after = cardsOf(inbox.buildInbox({ ...facts, acks: inbox.readAcks(inbox.INBOX_ACKS_DIR) }, Date.now(), { all: true }));
    assert.equal(after.filter((card) => card.ack).length, 93, 'every card reads seen');
    // Nothing is left for a second press to answer.
    const again = await call(h.svc, 'POST', '/api/inbox/ack', { run: 'alpha', answer: 'leave' });
    assert.equal(again.body.acked, 0);
  } finally { h.cleanup(); }
});

test('CB-2 — four spellings of one pair are one card', () => {
  const spellings = [
    { a: 'pe/alpha', b: 'pe/beta' },
    { a: 'origin/pe/alpha', b: 'pe/beta' },
    { a: 'refs/heads/pe/alpha', b: 'origin/pe/beta' },
    { a: 'pe/alpha', b: 'refs/remotes/origin/pe/beta' },
  ].map((pair) => ({ ...pair, state: 'conflicted', files: ['ledger.py'] }));
  const view = inbox.buildInbox(factsOf([{ ...ALPHA, radar: spellings.slice(0, 2) }, { ...BETA, radar: spellings.slice(2) }]), Date.now(), { all: true });
  const cards = cardsOf(view);
  assert.equal(cards.length, 1, JSON.stringify(cards.map((card) => card.title)));
  assert.equal(cards[0]!.title, 'pe/alpha × pe/beta — these branches would not merge');
  assert.deepEqual(cards[0]!.conflict, { pairClass: 'pe/alpha × pe/beta', runs: ['alpha', 'beta'] });
  assert.ok(cards[0]!.options?.some((option) => option.id === 'serialize' || option.label.startsWith('Serialize')), 'the target is still found through any spelling');
});

test('CB-3 — a conflict neither branch made raises no card; one side\'s own file raises it', () => {
  const pair = { a: 'pe/alpha', b: 'pe/beta', state: 'conflicted', files: ['docs/plans/one.md', 'docs/research.md'], base: 'origin/main' };
  const neither = inbox.buildInbox(factsOf([{ ...ALPHA, radar: [{ ...pair, own: { a: [], b: [] } }] }, { ...BETA, radar: [] }]), Date.now(), { all: true });
  assert.equal(cardsOf(neither).length, 0, 'inherited by both: nobody is asked');
  const one = inbox.buildInbox(factsOf([{ ...ALPHA, radar: [{ ...pair, own: { a: [], b: ['docs/research.md'] } }] }, { ...BETA, radar: [] }]), Date.now(), { all: true });
  assert.equal(cardsOf(one).length, 1);
  const unknown = inbox.buildInbox(factsOf([{ ...ALPHA, radar: [pair] }, { ...BETA, radar: [] }]), Date.now(), { all: true });
  assert.equal(cardsOf(unknown).length, 1, 'own unknown: the card stands, as before');
});

test('CB-4 — one pair of branches in two repositories is one pair class, answered together', async () => {
  const radar = [
    { a: 'pe/alpha', b: 'pe/beta', state: 'conflicted', files: ['a.ts'] },
    { a: 'phased-execution · pe/alpha', b: 'phased-execution · pe/beta', state: 'conflicted', files: ['phased-execution/b.ts'] },
    { a: 'pe/alpha', b: 'feature/x', state: 'conflicted', files: ['c.ts'] },
  ];
  const facts = factsOf([{ ...ALPHA, radar }, { ...BETA, radar: [] }]);
  const cards = cardsOf(inbox.buildInbox(facts, Date.now(), { all: true }));
  assert.equal(cards.length, 3);
  const ofPair = cards.filter((card) => card.conflict?.pairClass === 'pe/alpha × pe/beta');
  assert.equal(ofPair.length, 2);
  for (const card of ofPair) {
    const all = card.options?.find((option) => option.id === 'leave-pair');
    assert.equal(all?.label, 'Leave all 2 for this pair (pe/alpha × pe/beta)');
  }
  assert.equal(cards.find((card) => card.conflict?.pairClass === 'feature/x × pe/alpha')?.options?.some((option) => option.id === 'leave-pair'), false,
    'a class of one offers no answer to many');
  const h = harness();
  try {
    served(h, facts);
    const answered = await call(h.svc, 'POST', '/api/inbox/ack', { pairClass: 'pe/alpha × pe/beta', answer: 'leave' });
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    assert.equal(answered.body.acked, 2);
    const acked = new Set(Object.keys(inbox.readAcks(inbox.INBOX_ACKS_DIR)));
    assert.deepEqual(ofPair.map((card) => acked.has(card.id)), [true, true]);
    assert.equal(acked.has(cards.find((card) => card.conflict?.pairClass === 'feature/x × pe/alpha')!.id), false, 'the other pair is untouched');
  } finally { h.cleanup(); }
});

test('CB-5 — the supervisor\'s bulk press marks the cards seen and settles none', async () => {
  const facts = ninetyThree('g');
  const h = harness();
  try {
    served(h, facts);
    // The route passes `settle: false` for an agent's door (`isAgentDoor`), as its single ack always has.
    const answered = await h.svc.answerInboxMany({ run: 'alpha' }, 'leave', 'supervisor', { settle: false });
    assert.equal(answered.acked, 93);
    assert.equal(answered.settled, 0);
  } finally { h.cleanup(); }
});
