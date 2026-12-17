/**
 * What the API tells a session is about the account THAT SESSION spent (#454).
 *
 * A switch `when: 'boundary'` moves the run and leaves a live session where it
 * is: it finishes under the account it started on. Every verdict a session
 * ends with was filed on the run's CURRENT account all the same. Measured
 * 2026-10-27: a run was moved off an account the API had begun to refuse; the
 * session still spending that account ended refused; and the console retired
 * the account the run had been moved TO — a healthy machine login, on every
 * console of the machine — and halted the run with both accounts unusable.
 *
 * The same door files a usage wall, so a wall met after a move cooled the
 * account the run had moved to and sent the run looking for a third.
 *
 * Every session here is a stub in this process.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SpawnFn, SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';
import { Runner } from '../server/runner/runner.ts';
import type { LeaveReason, LeaveResult } from '../server/accounts/index.ts';
import { stubRepo, FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';

process.env.PHASE_CONSOLE_LOG = '';

// Assembled, so a session that reads this file is never refused by its own fixture.
const PAST_DUE = [
  'Claude Code can\'t use your Claude subscr', 'iption, usually because a pay', 'ment is past due',
].join('');
const KIND = 'oauth_org_not_allowed';

type Repo = { root: string; markDone: (phase: number) => void; scripts: string; cleanup: () => void };

/** One phase, ready until it is marked done. */
function onePhasePlan(): Repo {
  const made = stubRepo({
    prefix: 'pc-session-account-',
    scripts: ({ state: stub }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${stub}"; mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done"; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
  return { ...made, markDone: (phase) => writeFileSync(join(made.state, 'done'), `${phase}\n`) };
}

type Left = { accountId: string; leaving: LeaveReason };

/** What the accounts facade answers: retired for a refusal, cooling until the wall's reset for a wall. */
function leaveAs(left: Left[]) {
  return (accountId: string | undefined, leaving: LeaveReason): LeaveResult => {
    const id = accountId ?? 'default';
    left.push({ accountId: id, leaving });
    if (leaving.kind === 'usage') {
      const until = (leaving.resetsAt ?? new Date(Date.now() + 1_800_000)).toISOString();
      return { accountId: id, credential: 'stub', state: 'cooling', until, throttleUntilMs: Date.parse(until) };
    }
    return { accountId: id, credential: 'stub', state: leaving.kind === 'credential' ? 'retired' : 'entitled', throttleUntilMs: null };
  };
}

const journalled = (events: { event: string; data: Record<string, unknown> }[], name: string) => events
  .filter((e) => e.event === 'run:journal' && e.data.event === name)
  .map((e) => (e.data.data ?? {}) as Record<string, unknown>);

const REFUSED = {
  signal: {
    subtype: 'success', isError: true, code: 0, turns: 85, costUsd: 6.75, terminalReason: 'api_error',
    text: PAST_DUE, apiText: PAST_DUE, apiErrors: [KIND], apiSaid: { [KIND]: PAST_DUE },
  },
  sessionId: 'sess-old', costUsd: 6.75, turns: 85, resultText: PAST_DUE, durationMs: 10, argv: [],
} as unknown as SpawnOutcome;

const DONE = {
  signal: { subtype: 'success', code: 0, text: '' },
  sessionId: 'sess-new', costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 5, argv: [],
} as unknown as SpawnOutcome;

/** The account a stub session was started under — the token `accountEnv` composed for it. */
const paidBy = (request: SpawnRequest) => String(request.env?.CLAUDE_CODE_OAUTH_TOKEN ?? '').replace(/^tok-/, '');

type Deps = ConstructorParameters<typeof Runner>[0];

function harness(
  r: Repo, session: (request: SpawnRequest, nth: number, instance: Runner) => SpawnOutcome,
  extra: (instance: () => Runner) => Partial<Deps> = () => ({}),
) {
  const left: Left[] = [];
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const paid: string[] = [];
  const models: string[] = [];
  const spawn: SpawnFn = async (request) => {
    paid.push(paidBy(request));
    models.push(String(request.model ?? ''));
    return session(request, paid.length, instance);
  };
  const instance: Runner = new Runner({
    scriptsDir: r.scripts, spawn, verificationText: () => '`true`',
    onEvent: (event, data) => events.push({ event, data }),
    accountEnv: async (accountId) => ({ CLAUDE_CODE_OAUTH_TOKEN: `tok-${accountId ?? 'default'}` }),
    checkAuth: async () => ({ loggedIn: true, checkedAt: '' }),
    accountHeadroom: (accountId) => ({ ok: true, accountId: accountId ?? 'default' }),
    rankAccounts: (excluding) => ['work', 'spare'].filter((id) => id !== excluding),
    portTranscript: () => ({ findable: true, ported: true, why: 'copied' as const }),
    leaveAccount: leaveAs(left),
    ...extra(() => instance),
  });
  return { instance, left, events, paid, models };
}

const START = { slug: 'demo', root: '', autonomy: 'keep-going', accountId: 'work' };

test('#454: a refusal after a boundary switch retires the account the SESSION spent — never the one the run moved to — and the phase carries on there', async () => {
  const r = onePhasePlan();
  const h = harness(r, (_request, nth, instance) => {
    if (nth === 1) {
      // While this session is live on `work`, a person moves the run: it finishes where it is.
      const moved = instance.switchAccount('spare', 'night-shift', { when: 'boundary' });
      assert.equal(moved.ok, true);
      return REFUSED;
    }
    r.markDone(1);
    return DONE;
  });
  try {
    await h.instance.start({ ...START, root: r.root } as never);
    await h.instance.wait();

    const retired = h.left.filter((l) => l.leaving.kind === 'credential');
    assert.deepEqual(retired.map((l) => l.accountId), ['work'], 'the account that session spent — once');
    assert.equal(retired[0]!.leaving.class, 'billing');
    assert.equal(retired[0]!.leaving.evidence?.session, 'sess-old');
    assert.deepEqual(journalled(h.events, 'run.account-retired').map((line) => line.id), ['work']);

    const state = h.instance.current()!;
    assert.equal(state.accountId, 'spare', 'the run stays where the person put it');
    assert.equal(state.halt?.kind === 'credential-refused', false, 'the run is not on the refused credential: nothing to stop for');
    assert.equal(state.errand ?? null, null, 'and nobody is asked for an account the run already has');
    assert.deepEqual(h.paid, ['work', 'spare'], 'the phase is attempted again under the account the run is on');
    assert.equal(state.phases['1']!.status, 'done');

    const carried = journalled(h.events, 'phase.left-account-verdict');
    assert.equal(carried.length, 1, 'journalled once, with whose verdict it was and where the phase goes on');
    assert.deepEqual(
      { kind: carried[0]!.kind, account: carried[0]!.account, onto: carried[0]!.onto },
      { kind: 'credential-refused', account: 'work', onto: 'spare' },
    );
  } finally { r.cleanup(); }
});

test('#454: a usage wall met after a boundary switch is the old account\'s wall — the account the run moved to is not cooled, and the phase does not wait', async () => {
  const r = onePhasePlan();
  const reset = Math.floor((Date.now() + 2 * 3_600_000) / 1000);
  const h = harness(r, (_request, nth, instance) => {
    if (nth === 1) {
      assert.equal(instance.switchAccount('spare', 'night-shift', { when: 'boundary' }).ok, true);
      return {
        signal: { subtype: 'error_during_execution', code: 1, text: `Claude AI usage limit reached|${reset}` },
        sessionId: 'sess-old', costUsd: 0.4, turns: 9, resultText: '', durationMs: 5, argv: [],
      } as unknown as SpawnOutcome;
    }
    r.markDone(1);
    return DONE;
  });
  try {
    const started = Date.now();
    await h.instance.start({ ...START, root: r.root, onLimit: 'wait' } as never);
    await h.instance.wait();

    const walls = h.left.filter((l) => l.leaving.kind === 'usage');
    assert.deepEqual(walls.map((l) => l.accountId), ['work'], 'the wall is filed on the account that hit it');
    assert.deepEqual(journalled(h.events, 'run.account-cooling').map((line) => line.id), ['work']);

    const state = h.instance.current()!;
    assert.equal(state.accountId, 'spare', 'no second move: the run is already off the walled account');
    assert.deepEqual(h.paid, ['work', 'spare']);
    assert.equal(state.phases['1']!.status, 'done');
    assert.ok(Date.now() - started < 20_000, 'and nothing slept on a clock for a wall the run had already left');
    assert.equal(journalled(h.events, 'phase.left-account-verdict')[0]?.kind, 'wait-until');
  } finally { r.cleanup(); }
});

test('#454: a second session of the run that was still on the left account files nothing twice — the breaker already holds this run\'s word for it', async () => {
  const r = onePhasePlan();
  // Another lane of this run ended refused a moment ago, and the breaker says so with this run's id.
  const h = harness(r, (_request, nth, instance) => {
    if (nth === 1) {
      assert.equal(instance.switchAccount('spare', 'night-shift', { when: 'boundary' }).ok, true);
      return REFUSED;
    }
    r.markDone(1);
    return DONE;
  }, (instance) => ({
    accountHeadroom: (accountId) => (accountId === 'work' && instance().current()?.accountId === 'spare'
      ? {
        ok: false as const, accountId: 'work', kind: 'retired' as const, reason: 'work is retired',
        evidence: { source: 'api' as const, matched: KIND, runId: instance().current()!.id },
      }
      : { ok: true as const, accountId: accountId ?? 'default' }),
  }));
  try {
    await h.instance.start({ ...START, root: r.root } as never);
    await h.instance.wait();
    assert.deepEqual(h.left.filter((l) => l.leaving.kind === 'credential'), [], 'one event, one retirement — never a second strike from its second reader');
    assert.deepEqual(h.paid, ['work', 'spare'], 'and the phase still goes on under the account the run is on');
    assert.equal(h.instance.current()!.phases['1']!.status, 'done');
  } finally { r.cleanup(); }
});

test('#454: a session that spent the MACHINE LOGIN names it too — a run moved off it to a named account does not lose that account', async () => {
  // The machine login is the run with no `accountId`. Naming it with nothing
  // is how the verdict fell back to "the run's current account" — the very
  // defect, from the other side.
  for (const ending of ['refused', 'walled'] as const) {
    const r = onePhasePlan();
    const reset = Math.floor((Date.now() + 2 * 3_600_000) / 1000);
    const h = harness(r, (_request, nth, instance) => {
      if (nth === 1) {
        assert.equal(instance.switchAccount('spare', 'night-shift', { when: 'boundary' }).ok, true);
        return ending === 'refused' ? REFUSED : {
          signal: { subtype: 'error_during_execution', code: 1, text: `Claude AI usage limit reached|${reset}` },
          sessionId: 'sess-old', costUsd: 0.4, turns: 9, resultText: '', durationMs: 5, argv: [],
        } as unknown as SpawnOutcome;
      }
      r.markDone(1);
      return DONE;
    });
    try {
      await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onLimit: 'wait' } as never);
      await h.instance.wait();
      // (The person's own move is a leave too — `operator` — and is not the verdict.)
      const verdicts = h.left.filter((l) => l.leaving.kind !== 'operator');
      assert.deepEqual(verdicts.map((l) => l.accountId), ['default'], `${ending}: filed on the machine login, which that session spent`);
      assert.deepEqual(
        journalled(h.events, ending === 'refused' ? 'run.account-retired' : 'run.account-cooling').map((line) => line.id),
        ['default'],
      );
      assert.equal(journalled(h.events, 'phase.left-account-verdict')[0]?.account, 'default');
      assert.equal(h.instance.current()!.accountId, 'spare');
      assert.deepEqual(h.paid, ['default', 'spare']);
      assert.equal(h.instance.current()!.phases['1']!.status, 'done');
    } finally { r.cleanup(); }
  }
});

test('#454: the runner\'s one door files on the account it is NAMED — nothing is the machine login, never wherever the run is now', async () => {
  // Every caller reaches the accounts facade through this door, the live wall's
  // two sites included. Its account once defaulted to the run's current one,
  // and a default fires on `undefined` — the machine login's own name.
  const r = onePhasePlan();
  const h = harness(r, () => { r.markDone(1); return DONE; });
  try {
    await h.instance.start({ ...START, root: r.root, accountId: 'spare' } as never);
    await h.instance.wait();
    assert.equal(h.instance.current()!.accountId, 'spare');
    const door = h.instance as unknown as {
      leaveAccount(phase: number | undefined, leaving: LeaveReason, accountId: string | undefined): LeaveResult | null;
    };
    const wall = { kind: 'usage', bucket: 'five_hour', resetsAt: null, reason: 'a wall', by: 'live-wall' } as LeaveReason;
    assert.equal(door.leaveAccount(1, wall, undefined)?.accountId, 'default');
    assert.equal(door.leaveAccount(1, wall, 'default')?.accountId, 'default');
    assert.equal(door.leaveAccount(1, wall, 'work')?.accountId, 'work');
    assert.deepEqual(h.left.map((l) => l.accountId), ['default', 'default', 'work']);
  } finally { r.cleanup(); }
});

test('#454: a run that HALTED while that session ran starts nothing — the old account\'s verdict is still filed, and the phase waits with the run', async () => {
  const r = onePhasePlan();
  const h = harness(r, (_request, _nth, instance) => {
    assert.equal(instance.switchAccount('spare', 'night-shift', { when: 'boundary' }).ok, true);
    // The run stops for its own reason while this session is still live: it drains.
    (instance as unknown as { halt(reason: string, phase: number | undefined, kind: string): void })
      .halt('the run reached its budget', undefined, 'budget');
    return REFUSED;
  });
  try {
    await h.instance.start({ ...START, root: r.root } as never);
    await h.instance.wait();
    assert.deepEqual(h.left.filter((l) => l.leaving.kind === 'credential').map((l) => l.accountId), ['work'], 'the verdict is filed first');
    assert.deepEqual(h.paid, ['work'], 'a halted run starts no second session');
    const state = h.instance.current()!;
    assert.equal(state.halt?.kind, 'budget', 'and the halt it stopped for is the one that stands');
    assert.equal(state.status, 'halted');
    assert.equal(state.phases['1']!.status, 'interrupted', 'the phase is picked up when the run is continued');
    assert.equal(state.accountId, 'spare');
  } finally { r.cleanup(); }
});

// Assembled, like the refusal above.
const OPUS_WALL = ['You\'ve hit your Opus li', 'mit · resets 3pm'].join('');
const CAPACITY = ['API Error: 5', '29 the API is at capacity'].join('');
const stopped = (text: string) => ({
  signal: { subtype: 'error_during_execution', code: 1, text },
  sessionId: 'sess-old', costUsd: 0.4, turns: 9, resultText: '', durationMs: 5, argv: [],
} as unknown as SpawnOutcome);

test('#454: a per-model wall met after a boundary switch is the old account\'s wall too — the run keeps its model, on the account it is on', async () => {
  // The wall is one account's quota for one model. Filed on the right account
  // and then acted on as the run's own, it stepped a ladder run down a model it
  // had no need to leave, and sent a pinned run looking for a third account.
  for (const policy of ['ladder', 'pinned'] as const) {
    const r = onePhasePlan();
    const h = harness(r, (_request, nth, instance) => {
      if (nth === 1) {
        assert.equal(instance.switchAccount('spare', 'night-shift', { when: 'boundary' }).ok, true);
        return stopped(OPUS_WALL);
      }
      r.markDone(1);
      return DONE;
    });
    try {
      await h.instance.start({ ...START, root: r.root, model: 'opus', modelPolicy: policy, onLimit: 'switch' } as never);
      await h.instance.wait();

      const walls = h.left.filter((l) => l.leaving.kind === 'usage');
      assert.deepEqual(walls.map((l) => l.accountId), ['work'], `${policy}: the wall is filed on the account that hit it`);
      assert.equal(walls[0]!.leaving.kind === 'usage' && walls[0]!.leaving.perModel, true);
      assert.deepEqual(h.paid, ['work', 'spare'], `${policy}: on, under the account the run is on`);
      assert.deepEqual(h.models, ['opus', 'opus'], `${policy}: the same model — the account the run is on has hit no wall`);
      assert.equal(journalled(h.events, 'phase.model-switch').length, 0, `${policy}: no step down`);
      assert.equal(journalled(h.events, 'phase.model-held').length, 0, `${policy}: and nothing held for a wall that is not the run's`);
      assert.equal(journalled(h.events, 'phase.left-account-verdict')[0]?.kind, 'switch-model');
      const state = h.instance.current()!;
      assert.equal(state.accountId, 'spare', `${policy}: no second move`);
      assert.equal(state.halt ?? null, null);
      assert.equal(state.phases['1']!.status, 'done');
    } finally { r.cleanup(); }
  }
});

test('#454 (control): the API being at capacity for a model is no account\'s verdict — after a move it steps down as it always did', async () => {
  const r = onePhasePlan();
  const h = harness(r, (_request, nth, instance) => {
    if (nth === 1) {
      assert.equal(instance.switchAccount('spare', 'night-shift', { when: 'boundary' }).ok, true);
      return stopped(CAPACITY);
    }
    r.markDone(1);
    return DONE;
  });
  try {
    await h.instance.start({ ...START, root: r.root, model: 'opus' } as never);
    await h.instance.wait();
    assert.deepEqual(h.left.filter((l) => l.leaving.kind !== 'operator'), [], 'nothing is filed on any account');
    assert.equal(journalled(h.events, 'phase.left-account-verdict').length, 0);
    assert.deepEqual(h.models, ['opus', 'sonnet'], 'the next model, whoever pays');
    assert.equal(h.instance.current()!.phases['1']!.status, 'done');
  } finally { r.cleanup(); }
});

test('#454: a refusal that reaches the account the run moved to as well — one organisation, two logins — stops the run as its own; no session is spent to hear it twice', async () => {
  const r = onePhasePlan();
  // A kind the API returns for the ORGANISATION retires every credential of
  // it. Here `spare` is a second login of the organisation `work` belongs to:
  // once the refusal is filed, the breaker holds both.
  const h = harness(r, (_request, _nth, instance) => {
    assert.equal(instance.switchAccount('spare', 'night-shift', { when: 'boundary' }).ok, true);
    return REFUSED;
  }, () => ({
    accountHeadroom: (accountId) => (h.left.some((l) => l.leaving.kind === 'credential')
      ? {
        ok: false as const, accountId: accountId ?? 'default', kind: 'retired' as const,
        reason: 'its organisation is refused: the API will not bill it',
      }
      : { ok: true as const, accountId: accountId ?? 'default' }),
  }));
  try {
    await h.instance.start({ ...START, root: r.root } as never);
    await h.instance.wait();

    assert.deepEqual(h.left.filter((l) => l.leaving.kind === 'credential').map((l) => l.accountId), ['work'], 'filed once, on the account the session spent');
    assert.deepEqual(h.paid, ['work'], 'and no session is started under an account the same refusal holds');
    const state = h.instance.current()!;
    assert.equal(state.halt?.kind, 'credential-refused', 'the refusal is the run\'s own after all');
    assert.equal(state.accountId, 'spare');
    assert.equal(state.phases['1']!.status, 'parked');
    assert.equal(state.phases['1']!.cause?.account, 'work', 'the cause names the credential the API refused');
    assert.match(state.errand?.need ?? '', /the API refused work's credential \(billing\)/);
    assert.match(state.errand?.need ?? '', /spare/, 'and says the account the run is on is held with it');
    assert.match(state.phases['1']!.note ?? '', /spare/);
    assert.equal(journalled(h.events, 'phase.left-account-verdict').length, 0, 'nothing carried on, so nothing says it did');
  } finally { r.cleanup(); }
});

test('#454: with no move, a refusal is still the run\'s own — its account is retired and the run halts for a person', async () => {
  const r = onePhasePlan();
  const h = harness(r, () => REFUSED);
  try {
    await h.instance.start({ ...START, root: r.root } as never);
    await h.instance.wait();
    assert.deepEqual(h.left.filter((l) => l.leaving.kind === 'credential').map((l) => l.accountId), ['work']);
    const state = h.instance.current()!;
    assert.equal(state.halt?.kind, 'credential-refused');
    assert.match(state.errand?.need ?? '', /the API refused work's credential \(billing\)/);
    assert.deepEqual(h.paid, ['work'], 'one session — nothing is attempted again under a refused credential');
    assert.equal(journalled(h.events, 'phase.left-account-verdict').length, 0);
  } finally { r.cleanup(); }
});
