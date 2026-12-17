/**
 * The verify-hanging item (steady-console phase 18, #476).
 *
 * It was raised from the PHASE's `verifyingSince` at a flat 15 minutes — for a
 * queued line still waiting for its seat, for a suite the plan gave 90 minutes,
 * for a baseline — in words that always blamed an external clock, with one
 * door (Stop phase) the runner refused for a verifying phase. It is now read
 * from the lane entry: the running command's own clock against that command's
 * own limit, and two doors that open.
 *
 * VH-1  nothing for an entry with no `pid` (its process is not up), nor for
 *       purpose `baseline`, `wip-gate` or `fast-gate`, nor for a run that is
 *       not live or a phase that is not `verifying`
 * VH-2  a verdict's command: nothing before `max(15 min, 80 % of limitMs)`
 *       from `commandStartedAt`, then ONE `fyi` item naming the line, its pid,
 *       the minutes run, the limit and its source
 * VH-3  `needs-you` only 2 minutes past the limit, `since` at the limit's end
 * VH-4  the split-behind-a-gate advice only when `externalWait` is set
 * VH-5  the doors: *Leave it running* (`leave-running`, the settled-record
 *       ack) and *Cancel this verification* (`POST /api/run/<slug>/stop
 *       {phase}`); after *Leave it running* neither the inbox build nor Your
 *       turn's lists the item until `commandStartedAt` moves or the limit passes
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildInbox, verifyHangOf, type InboxFacts, type InboxItem, type InboxVerifying } from '../server/inbox.ts';
import { turnView } from '../server/turn/index.ts';
import { VERIFY_HANG_FRACTION, VERIFY_HANG_OVERDUE_MS } from '../shared/attention-model.js';

const MIN = 60_000;
const NOW = Date.parse('2026-12-12T10:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();

function entry(over: Partial<InboxVerifying> & { ranMin: number }): InboxVerifying {
  const { ranMin, ...rest } = over;
  return {
    purpose: 'verify', command: 'pnpm verify:local', commandStartedAt: iso(NOW - ranMin * MIN),
    pid: 4242, consolePid: process.pid, limitMs: 90 * MIN, limitSource: 'phase', ...rest,
  };
}

function factsOf(lane: InboxVerifying | undefined, over: { status?: string; phaseStatus?: string; acks?: InboxFacts['acks'] } = {}): InboxFacts {
  return {
    runs: [{
      id: 'run-v', slug: 'demo', status: over.status ?? 'running', updatedAt: iso(NOW - MIN),
      phases: { 56: { phase: 56, status: over.phaseStatus ?? 'verifying', verifyingSince: iso(NOW - 4 * 60 * MIN) } as never },
      ...(lane ? { verifying: { 56: lane } } : {}),
    }],
    flags: { allowRun: true },
    ...(over.acks ? { acks: over.acks } : {}),
  } as InboxFacts;
}

const hanging = (facts: InboxFacts, now = NOW, all = false): InboxItem[] =>
  buildInbox(facts, now, all ? { all: true } : {}).items.filter((item) => item.kind === 'stall' && item.id.endsWith(':verify-hanging'));

test('VH-1 (#476): nothing for a queued line, a baseline, a wrap-up gate, a run that is not live, or a phase not verifying', () => {
  const { pid: _pid, ...queued } = entry({ ranMin: 200 });
  assert.equal(hanging(factsOf(queued as InboxVerifying)).length, 0, 'no pid — its process is not up');
  for (const purpose of ['baseline', 'wip-gate', 'fast-gate']) {
    assert.equal(hanging(factsOf(entry({ ranMin: 200, purpose }))).length, 0, `${purpose}: ends on its own clock`);
  }
  assert.equal(hanging(factsOf(entry({ ranMin: 200 }), { status: 'halted' })).length, 0, 'a halted run runs nothing');
  assert.equal(hanging(factsOf(entry({ ranMin: 200 }), { phaseStatus: 'running' })).length, 0, 'a phase not verifying');
  // The phase's own clock no longer raises it: four hours of `verifyingSince`, no entry.
  assert.equal(hanging(factsOf(undefined)).length, 0, 'no lane entry, no item');
});

test('VH-2 (#476): a verdict\'s command is news at max(15 min, 80 % of its limit) — one fyi item naming the line, its pid, the minutes, the limit and its source', () => {
  assert.equal(VERIFY_HANG_FRACTION, 0.8);
  // A 90-minute limit: news at 72 minutes, not before.
  assert.equal(hanging(factsOf(entry({ ranMin: 71 }))).length, 0, 'well inside its limit');
  const items = hanging(factsOf(entry({ ranMin: 73 })));
  assert.equal(items.length, 1, 'ONE item');
  const [item] = items;
  assert.equal(item!.severity, 'fyi');
  assert.equal(item!.phase, 56);
  assert.match(item!.title, /Demo phase 56 — a verification command has run 73 min/);
  assert.match(item!.need, /`pnpm verify:local` \(pid 4242\) has run .* — its limit is 1h 30m, the phase's own Verify timeout\. It is a command on this machine\./);
  assert.equal(item!.since, iso(NOW - 73 * MIN + 72 * MIN), 'since: when it became news');
  // A 10-minute limit: the 15-minute floor holds.
  assert.equal(hanging(factsOf(entry({ ranMin: 14, limitMs: 10 * MIN, limitSource: 'history' }))).length, 0, 'the floor');
  const short = hanging(factsOf(entry({ ranMin: 16, limitMs: 10 * MIN, limitSource: 'history' })));
  assert.equal(short.length, 1);
  assert.match(short[0]!.need, /its limit is 10 min, from its measured runs/);
  // The pure reader agrees.
  assert.equal(verifyHangOf(entry({ ranMin: 71 }), NOW), null);
  assert.equal(verifyHangOf(entry({ ranMin: 73 }), NOW)?.severity, 'fyi');
});

test('VH-3 (#476): needs-you only 2 minutes past the limit, since the limit\'s end', () => {
  assert.equal(VERIFY_HANG_OVERDUE_MS, 2 * MIN);
  assert.equal(hanging(factsOf(entry({ ranMin: 91 })))[0]!.severity, 'fyi', 'past its limit, the cut not yet overdue');
  const [item] = hanging(factsOf(entry({ ranMin: 92 })));
  assert.equal(item!.severity, 'needs-you');
  assert.equal(item!.since, iso(NOW - 92 * MIN + 90 * MIN), 'since the limit ended');
  assert.match(item!.title, /Demo phase 56 — a verification command is past its 1h 30m/);
  assert.match(item!.need, /Its limit ended 2 min ago, and the console's own cut has not ended it\./);
});

test('VH-4 (#476): the split-behind-a-gate advice only when the command waits on a clock outside this machine', () => {
  const local = hanging(factsOf(entry({ ranMin: 80 })))[0]!;
  assert.doesNotMatch(local.how ?? '', /Gate-check/);
  assert.match(local.how ?? '', /Leave it running if it is a slow suite/);
  const external = hanging(factsOf(entry({ ranMin: 80, command: 'gh run watch 123', externalWait: 'gh run watch' })))[0]!;
  assert.match(external.how ?? '', /split the wait out of §Verification behind a Gate-check/);
  assert.match(external.need, /It waits on a clock outside this machine \(gh run watch\)/);
});

test('VH-5 (#476): Leave it running settles the item on the inbox and on Your turn until commandStartedAt moves or the limit passes; Cancel is the lane\'s stop', () => {
  const lane = entry({ ranMin: 80 });
  const [item] = hanging(factsOf(lane));
  assert.deepEqual(item!.options!.map((option) => option.id), ['leave-running', 'stop']);
  const leave = item!.options![0]!;
  assert.equal(leave.label, 'Leave it running');
  assert.equal(leave.verb.endpoint, '/api/inbox/ack');
  assert.deepEqual(leave.verb.body, { id: item!.id, answer: 'leave-running' });
  const cancel = item!.options![1]!;
  assert.equal(cancel.label, 'Cancel this verification');
  assert.equal(cancel.verb.endpoint, '/api/run/demo/stop');
  assert.equal(cancel.verb.method, 'POST');
  assert.equal((cancel.verb.body as { phase: number }).phase, 56);
  assert.deepEqual(item!.actions!.map((action) => action.verb), ['stop']);

  const listed = (facts: InboxFacts, settled: unknown[], now: number): boolean =>
    Object.values(turnView(buildInbox(facts, now, { all: true }), { now, settled: settled as never }).groups).flat()
      .some((one) => one.rows.some((row) => row.endsWith(':verify-hanging')));
  const pressOf = (row: InboxItem, at: number) => ({
    acks: { [row.id]: { at: iso(at) } },
    settled: [{
      item: row.turn!.item, at: iso(at), source: 'inbox', outcome: 'closed', by: 'tester', title: row.title,
      what: 'Answered “Leave it running”',
    }],
  });
  const started = Date.parse(lane.commandStartedAt);

  // A. Pressed while it is news (the inbox lists a fyi; Your turn shows it only once it asks).
  const early = pressOf(item!, started + 81 * MIN);
  assert.equal(hanging(factsOf(lane, { acks: early.acks }), started + 82 * MIN).length, 0, 'the inbox no longer lists it');
  assert.equal(hanging(factsOf(lane, { acks: early.acks }), started + 91 * MIN).length, 0, 'nor at its limit');
  // …until the limit has passed: asked again, as a person's, on both.
  const overdue = started + 92 * MIN;
  const again = hanging(factsOf(lane, { acks: early.acks }), overdue);
  assert.equal(again.length, 1, 'the limit passing un-settles it');
  assert.equal(again[0]!.severity, 'needs-you');
  assert.equal(listed(factsOf(lane, { acks: early.acks }), early.settled, overdue), true, 'and Your turn lists it');

  // B. Pressed once it asks: on neither list…
  const late = pressOf(again[0]!, started + 93 * MIN);
  const after = started + 94 * MIN;
  assert.equal(hanging(factsOf(lane, { acks: late.acks }), after).length, 0, 'the inbox no longer lists it');
  assert.equal(listed(factsOf(lane, { acks: late.acks }), late.settled, after), false, 'Your turn no longer lists it');
  assert.equal(listed(factsOf(lane, { acks: late.acks }), late.settled, started + 4 * 60 * MIN), false, 'however long it runs on');
  // …until `commandStartedAt` moves: the next command asks for itself.
  const next = { ...lane, command: 'pnpm e2e', commandStartedAt: iso(after) };
  assert.equal(hanging(factsOf(next, { acks: late.acks }), after + 73 * MIN).length, 1, 'news again, for the next command');
  assert.equal(listed(factsOf(next, { acks: late.acks }), late.settled, after + 92 * MIN), true, 'and asks again past its limit');
});
