/**
 * The usage brake comes off on any reading that shows the window reset or fell
 * under the line, and counts only lanes that are spending (steady-console
 * phase 10 — #565, #499).
 *
 * #565: only a session's `limits` reading ever released the brake. Sessions do
 * not report a reading under the warning line in practice — every release in
 * the hub's journals read `reset` — so a seven-day brake held a console to ONE
 * lane on the account for ~51 hours after the owner reset the limit, while the
 * poller read the window at 0 %.
 *
 * #499: the brake counted every granted lane as live, and the one lane on the
 * account was in the console's own §Verification — 90 minutes of commands that
 * spend no account — so nothing boarded.
 *
 * BR-1  `brakeReleaseOf` — the one rule: `below-warn`, `reset`, `dropped`; a
 *       reading of another window, or one older than the brake, releases nothing
 * BR-2  a lane admitted and not yet spawned, or live, holds the brake; one in the
 *       console's own verification (`markSpending(false)`) does not, and the
 *       next entry is admitted at the next scan
 * BR-3  a real run: its only lane in §Verification no longer holds the brake;
 *       while its session was live it did
 * BR-4  the poller's reading and a refresh's each release the brake through the
 *       service's rule — 0 %, an earlier reset, 20 points under — with no session
 *       reading: the held entry is admitted, `scheduler.brake-released {reason,
 *       source}` logged, `run.usage-brake-released {reason, source}` journalled on
 *       the run it held; another window's reading releases nothing
 * BR-5  a real Service wires it: `POST /api/accounts/refresh`'s read releases
 *       the brake, logged with `source: 'refresh'`
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import { BRAKE_RESET_SLACK_MS, Scheduler, brakeReleaseOf, type UsageBrake } from '../server/runner/scheduler.ts';
import { Accounts, type AccountsOptions } from '../server/accounts/index.ts';
import { ServiceBase } from '../server/service-base.ts';
import { Service } from '../server/service.ts';
import { recent } from '../server/log.ts';
import { BRAKE_RELEASE_DROP_PCT, WARN_PCT } from '../shared/ops-vocab.js';
import type { AccountUsage } from '../server/accounts/usage.ts';
import type { Exec } from '../server/accounts/credentials.ts';
import type { SpawnFn, SpawnOutcome, SpawnRequest, StreamEvent } from '../server/runner/spawn.ts';
import { stubRepo, FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';
import { dateClock } from './fixtures/clock.ts';
import { STATE_SANDBOX } from './state-sandbox.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-09T09:00:00Z');

/* ------------------------------------------------------------------ *
 * harness — `usage-brake.test.ts`'s: stub engine scripts, the child faked
 * ------------------------------------------------------------------ */

type Repo = { root: string; scripts: string; markDone: (phase: number) => void; cleanup: () => void };

function stubbedPlan(): Repo {
  return stubRepo({
    prefix: 'pc-brake-release-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
set -u
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    d=""; r=""; w=""; found=0
    for p in 1 2 3; do
      if grep -qx "$p" "$S/done" 2>/dev/null; then d="$d$p,"
      elif [ "$found" -eq 0 ]; then r="$r$p,"; found=1
      else w="$w$p,"; fi
    done
    echo "done: \${d%,}"; echo "in-progress: "; echo "stuck: "
    echo "ready: \${r%,}"; echo "waiting: \${w%,}"
    ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg of $slug" ;;
  --size) echo M ;;
  *) echo "unsupported stub mode: $mode" >&2; exit 2 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
}

function ok(): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId: 'sess-0001', costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 10, argv: ['-p', '<prompt>'], injected: 0,
  };
}

/** The first session is held open with its event sink captured; every later one finishes at once. */
function streamingSession(r: Repo) {
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const inSession = new Promise<void>((resolve) => { entered = resolve; });
  let sink: ((event: StreamEvent) => void) | undefined;
  const spawn: SpawnFn = async (request: SpawnRequest) => {
    sink = request.onEvent;
    entered();
    await held;
    r.markDone(Number(/BOOT phase (\d+)/.exec(request.prompt)![1]));
    return ok();
  };
  return { spawn, inSession, release: () => release(), say: (event: StreamEvent) => sink?.(event) };
}

type Journal = { event: string; data: Record<string, unknown> }[];

function runner(r: Repo, spawn: SpawnFn, extra: Partial<ConstructorParameters<typeof Runner>[0]> = {}) {
  const events: Journal = [];
  const instance = new Runner({
    scriptsDir: r.scripts,
    spawn,
    verificationText: () => '`true`',
    onEvent: (event, data) => events.push({ event, data }),
    ...extra,
  });
  return { instance, events };
}

const journalled = (events: Journal, name: string) => events
  .filter((e) => e.event === 'run:journal' && e.data.event === name)
  .map((e) => (e.data.data ?? {}) as Record<string, unknown>);

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Poll a condition on the event loop, bounded — a run's next step is a few awaits away. */
async function until(what: string, ready: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The promise's value, or a failure naming what never happened — a held admission never settles by itself. */
async function within<T>(what: string, promise: Promise<T>, ms = 5_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: `${what}: still waiting after ${ms} ms` })), ms); });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Is the brake one of the rules this admission fails right now? */
const brakeHolds = (scheduler: Scheduler, request: Parameters<Scheduler['admit']>[0]) =>
  scheduler.admissible(request).some((row) => row.key === 'brake');

function brakeAt(pct: number, over: Partial<UsageBrake> = {}): UsageBrake {
  return { accountId: 'default', since: T0, untilMs: T0 + 3 * HOUR, pct, window: 'five_hour', ...over };
}

/* ------------------------------------------------------------------ *
 * BR-1 — the one rule
 * ------------------------------------------------------------------ */

test('BR-1 (#565): brakeReleaseOf — under the line, an earlier reset, 20 points under; never another window, never an older reading', () => {
  const at = T0 + 10 * MIN;
  const brake = brakeAt(95);
  assert.equal(brakeReleaseOf(brake, { window: 'five_hour', pct: 0, at }), 'below-warn', 'the window read at 0 % after a reset');
  assert.equal(brakeReleaseOf(brake, { window: 'five_hour', pct: WARN_PCT - 1, at }), 'below-warn');
  assert.equal(brakeReleaseOf(brake, { window: 'five_hour', pct: WARN_PCT, at }), null, 'AT the line is not under it');
  assert.equal(
    brakeReleaseOf(brake, { window: 'five_hour', pct: 96, resetsAt: T0 + HOUR, at }), 'reset',
    'a reset earlier than the brake\'s clock: the window it engaged on is gone, whatever the new one reads',
  );
  assert.equal(
    brakeReleaseOf(brake, { window: 'five_hour', pct: 96, resetsAt: brake.untilMs! - BRAKE_RESET_SLACK_MS / 2, at }), null,
    'the same reset, read by another clock, is not a new window',
  );
  assert.equal(brakeReleaseOf(brake, { window: 'seven_day', pct: 0, at }), null, 'another window says nothing about this one');
  assert.equal(brakeReleaseOf(brake, { window: 'five_hour', pct: 0, at: T0 - 1 }), null, 'a reading older than the brake (a stale share)');
  assert.equal(brakeReleaseOf(brake, { pct: 10, at }), 'below-warn', 'a session reading that names no window is about the brake\'s');
  assert.equal(brakeReleaseOf(brakeAt(95, { window: undefined }), { window: 'seven_day', pct: 0, at }), null,
    'an unnamed brake is the five-hour window\'s');

  // A brake engaged UNDER the line — the opt-in forecast hold brakes on a burn
  // rate — is released by a reset or a real drop, never by the line it never crossed.
  const forecast = brakeAt(70);
  assert.equal(brakeReleaseOf(forecast, { window: 'five_hour', pct: 70, at }), null, 'the reading that engaged it does not release it');
  assert.equal(brakeReleaseOf(forecast, { window: 'five_hour', pct: 70 - BRAKE_RELEASE_DROP_PCT + 1, at }), null);
  assert.equal(brakeReleaseOf(forecast, { window: 'five_hour', pct: 70 - BRAKE_RELEASE_DROP_PCT, at }), 'dropped');
  assert.equal(BRAKE_RELEASE_DROP_PCT, 20);
});

/* ------------------------------------------------------------------ *
 * BR-2 — the scheduler counts spending lanes only (#499)
 * ------------------------------------------------------------------ */

test('BR-2 (#499): an admitted-not-yet-spawned lane and a live one hold the brake; a lane in the console\'s own verification does not', async () => {
  const clock = { at: T0 };
  const scheduler = new Scheduler({ now: () => clock.at, locks: () => [] });
  try {
    const first = await scheduler.admit({ slug: 'a', phase: 1, runId: 'run-a', scope: ['one'], accountId: 'acct' });
    assert.equal(first.spending, true, 'a grant spends from its admission — a lane about to spawn is about to spend');
    assert.equal(scheduler.brake('acct', { untilMs: T0 + 3 * HOUR, pct: 95, window: 'five_hour' }), true);
    assert.equal(scheduler.liveOn('acct'), 1);

    let second: Awaited<ReturnType<Scheduler['admit']>> | null = null;
    const pending = scheduler.admit({ slug: 'b', phase: 1, runId: 'run-b', scope: ['two'], accountId: 'acct' })
      .then((grant) => { second = grant; return grant; });
    await tick();
    assert.equal(second, null, 'admitted and not yet spawned, the first lane holds the brake');

    // Spawned: still spending.
    scheduler.markSpending(first, true);
    await tick();
    assert.equal(second, null, 'a live session holds it');

    // The lane goes into the console's own §Verification.
    scheduler.markSpending(first, false);
    await pending;
    assert.ok(second, 'the next entry on the account is admitted at the next scan');
    assert.equal(scheduler.snapshot().entries.length, 0);
    assert.equal(scheduler.snapshot().grants.length, 2, 'both lanes hold their grants');
    assert.equal(scheduler.liveOn('acct'), 1, 'and only the one about to spawn spends: a lane running the console\'s commands spends nothing');

    // The admitted one now spends, so a third waits — and a spawn on the
    // verifying lane (a resume to fix its red) spends again.
    let third: Awaited<ReturnType<Scheduler['admit']>> | null = null;
    const pendingThird = scheduler.admit({ slug: 'c', phase: 1, runId: 'run-c', scope: ['three'], accountId: 'acct' })
      .then((grant) => { third = grant; return grant; });
    await tick();
    assert.equal(third, null, 'the lane the brake just let in holds the next');
    scheduler.markSpending(first, true);
    scheduler.markSpending(second!, false);
    await tick();
    assert.equal(third, null, 'the first lane spawned again: it holds');
    assert.equal(scheduler.liveOn('acct'), 1);
    scheduler.release(first);
    await pendingThird;
    assert.ok(third);
    // A released grant is nothing to mark.
    scheduler.markSpending(first, false);
    assert.equal(scheduler.liveOn('acct'), 1);
  } finally {
    scheduler.close();
  }
});

/* ------------------------------------------------------------------ *
 * BR-3 — a real run's verification stops counting (#499)
 * ------------------------------------------------------------------ */

test('BR-3 (#499): with the brake at 95 % and the only lane on the account in §Verification, the next entry on the account is admitted; while its session was live it was not', async () => {
  const r = stubbedPlan();
  // The console's own §Verification, held open until the test lets it finish.
  const gate = join(r.root, 'verify-gate');
  writeFileSync(join(r.root, 'wait-gate.mjs'), [
    "import { existsSync } from 'node:fs';",
    "while (!existsSync(new URL('./verify-gate', import.meta.url))) await new Promise((resolve) => setTimeout(resolve, 50));",
    '',
  ].join('\n'));
  const held = streamingSession(r);
  const clock = dateClock(T0);
  const scheduler = new Scheduler({ now: () => clock.now().getTime(), locks: () => [] });
  const { instance } = runner(r, held.spawn, {
    now: clock.now, scheduler, pickAccount: () => null, autoAccountSwitch: () => false,
    verificationText: () => '`node wait-gate.mjs`',
    // The run's lanes claim one repository, so only the brake stands between the next entry and a lane.
    phaseScope: async () => ['demo-repo'],
  });
  const next = { slug: 'other', phase: 1, runId: 'run-other', scope: ['elsewhere'] };
  let admitted: Awaited<ReturnType<Scheduler['admit']>> | null = null;
  let pending: Promise<unknown> | null = null;
  try {
    await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onLimit: 'wait' } as never);
    await held.inSession;
    held.say({ kind: 'limits', status: 'allowed_warning', window: 'five_hour', utilization: 0.95, utilizationPct: 95, resetsAt: (T0 + 3 * HOUR) / 1000 });
    assert.ok(scheduler.brakeOf(undefined), 'the session\'s 95 % reading braked the account');
    assert.equal(scheduler.liveOn(undefined), 1);
    assert.equal(brakeHolds(scheduler, next), true, 'a live session holds the brake');
    pending = scheduler.admit(next).then((grant) => { admitted = grant; return grant; });
    await tick();
    assert.equal(admitted, null, 'the next entry on the account waits while the session is live');

    held.release();
    await until('the phase to reach the console\'s own verification', () => instance.current()?.phases[1]?.status === 'verifying');
    await within('the next entry on the account admitted while the only lane verifies', pending);
    assert.ok(admitted);
    assert.ok(scheduler.snapshot().grants.some((grant) => grant.runId !== 'run-other'), 'the verifying lane still holds its grant');
    assert.equal(scheduler.liveOn(undefined), 1, 'and only the new lane spends: the console\'s commands spend nothing');
    assert.ok(scheduler.brakeOf(undefined), 'the brake itself stands — it only stopped counting a lane that spends nothing');
  } finally {
    // Whatever the test proved, free the run: the brake off, the other entry's grant released once it boards.
    scheduler.releaseBrake(undefined);
    void pending?.then(() => { if (admitted) scheduler.release(admitted); });
    writeFileSync(gate, '');
    held.release();
    await instance.wait();
    scheduler.close();
    r.cleanup();
  }
});

/* ------------------------------------------------------------------ *
 * BR-4 — the poller's and a refresh's reading release it (#565)
 * ------------------------------------------------------------------ */

const exec: Exec = async (file, args) =>
  file === 'claude' && args[0] === '--version' ? { stdout: '2.1.283 (Claude Code)\n' } : { stdout: '' };

/** What the usage endpoint answers: the five-hour and seven-day windows. */
type Body = Record<string, { utilization: number; resets_at: string }>;

/** An `Accounts` whose poller reads `body()` from a faked endpoint — the network the only thing faked. */
function readingAccounts(now: () => number, body: () => Body, onReading: NonNullable<AccountsOptions['onReading']>) {
  const accounts = new Accounts({
    platform: 'linux', exec, now, usageBase: 'http://usage.invalid', follow: false,
    fetchFn: (async () => new Response(JSON.stringify(body()), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch,
    registryDir: mkdtempSync(join(STATE_SANDBOX, 'p10-brake-')),
    learnedFile: join(STATE_SANDBOX, `learned-p10-${Math.random().toString(16).slice(2)}.json`),
    onReading,
  });
  // The credential is the one thing a sandbox has none of.
  (accounts as unknown as { resolveToken: () => Promise<{ token: string }> }).resolveToken = async () => ({ token: 'tok-test' });
  return accounts;
}

/** The poller's own read — its timer's path, not a person's. */
const pollerRead = (accounts: Accounts) =>
  (accounts as unknown as { poller: { poll(id: string): Promise<void> } }).poller.poll('default');

const iso = (ms: number) => new Date(ms).toISOString();

const brakeLogs = (since: string) => recent(2000)
  .filter((line) => line.event === 'scheduler.brake-released' && line.time >= since)
  .map((line) => ({ reason: line.data?.reason, source: line.data?.source }));

for (const { name, read, body, reason } of [
  {
    name: 'the poller reads the brake\'s window at 0 %', read: 'poller' as const, reason: 'below-warn',
    body: (now: number): Body => ({ five_hour: { utilization: 0, resets_at: iso(now + 5 * HOUR) }, seven_day: { utilization: 40, resets_at: iso(now + 72 * HOUR) } }),
  },
  {
    name: 'a refresh reads the window reset earlier than the brake\'s clock', read: 'refresh' as const, reason: 'reset',
    body: (now: number): Body => ({ five_hour: { utilization: 96, resets_at: iso(now + HOUR) }, seven_day: { utilization: 40, resets_at: iso(now + 72 * HOUR) } }),
  },
  {
    name: 'the poller reads the window 20 points under the reading that engaged it', read: 'poller' as const, reason: 'dropped',
    body: (now: number): Body => ({ five_hour: { utilization: 50, resets_at: iso(now + 3 * HOUR) }, seven_day: { utilization: 40, resets_at: iso(now + 72 * HOUR) } }),
  },
]) {
  test(`BR-4 (#565): ${name} — released with no session reading; the held entry boards, logged and journalled {reason: ${reason}, source: ${read}}`, async () => {
    const r = stubbedPlan();
    const held = streamingSession(r);
    const clock = dateClock(T0);
    const now = () => clock.now().getTime();
    const scheduler = new Scheduler({ now, locks: () => [] });
    const { instance, events } = runner(r, held.spawn, {
      now: clock.now, scheduler, pickAccount: () => null, autoAccountSwitch: () => false,
      // The run's lanes claim one repository, so only the brake stands between the held entry and a lane.
      phaseScope: async () => ['demo-repo'],
    });
    // The service's own rule, on a host holding this scheduler and this run.
    const host = { scheduler, liveRunners: () => [instance] };
    const brakeReading = (ServiceBase.prototype as unknown as {
      brakeReading(this: typeof host, id: string, usage: AccountUsage, source: 'poller' | 'refresh'): void;
    }).brakeReading;
    let reads = 0;
    let current: Body = {};
    const accounts = readingAccounts(now, () => current, (id, usage, source) => { reads += 1; brakeReading.call(host, id, usage, source); });
    const startedAt = new Date().toISOString();
    let other: unknown = null;
    let pending: Promise<unknown> | null = null;
    try {
      await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onLimit: 'wait' } as never);
      await held.inSession;
      // The dropped case is a brake engaged at 70 % — the forecast hold's, under the line.
      const pct = reason === 'dropped' ? 70 : 95;
      if (reason === 'dropped') {
        assert.equal(scheduler.brake(undefined, { untilMs: T0 + 3 * HOUR, pct, window: 'five_hour' }), true);
      } else {
        held.say({ kind: 'limits', status: 'allowed_warning', window: 'five_hour', utilization: pct / 100, utilizationPct: pct, resetsAt: (T0 + 3 * HOUR) / 1000 });
      }
      assert.ok(scheduler.brakeOf(undefined));
      pending = scheduler.admit({ slug: 'other', phase: 1, runId: 'run-other', scope: ['elsewhere'] })
        .then((grant) => { other = grant; return grant; });
      await tick();
      assert.equal(other, null, 'held behind the brake while the run\'s session is live');

      clock.wind(5 * MIN);
      // Another window's reading first: the seven-day at 0 % releases nothing.
      current = { seven_day: { utilization: 0, resets_at: iso(now() + 72 * HOUR) } };
      await (read === 'poller' ? pollerRead(accounts) : accounts.refreshUsage('default'));
      assert.equal(reads, 1, 'a real read reached the rule');
      assert.ok(scheduler.brakeOf(undefined), 'another window\'s reading releases nothing');
      assert.deepEqual(journalled(events, 'run.usage-brake-released'), []);

      clock.wind(MIN);
      current = body(now());
      await (read === 'poller' ? pollerRead(accounts) : accounts.refreshUsage('default'));
      assert.equal(scheduler.brakeOf(undefined), null, 'released — no session said a word');
      await within('the held entry admitted at the next scan', pending);
      assert.ok(other);
      assert.deepEqual(brakeLogs(startedAt), [{ reason, source: read }], 'scheduler.brake-released {reason, source}');
      const rows = journalled(events, 'run.usage-brake-released');
      assert.equal(rows.length, 1, 'journalled once, on the run it held');
      assert.equal(rows[0].reason, reason);
      assert.equal(rows[0].source, read);
      assert.equal(rows[0].accountId, 'default');
      assert.equal(rows[0].window, 'five_hour');
    } finally {
      // Whatever the test proved, free the run: the brake off, and the held
      // entry's grant released once it boards — the run's later phases are
      // admitted behind it.
      scheduler.releaseBrake(undefined);
      void pending?.then(() => { if (other) scheduler.release(other as never); });
      held.release();
      await instance.wait();
      scheduler.close();
      accounts.stop();
      r.cleanup();
    }
  });
}

test('BR-4 (#565): a run with no lane and no entry on the account journals nothing — the release is the run it held', async () => {
  const r = stubbedPlan();
  const held = streamingSession(r);
  const scheduler = new Scheduler({ now: () => T0, locks: () => [] });
  const { instance, events } = runner(r, held.spawn, { now: () => new Date(T0), scheduler, pickAccount: () => null, autoAccountSwitch: () => false });
  try {
    await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onLimit: 'wait', accountId: 'work' } as never);
    await held.inSession;
    assert.equal(instance.noteBrakeReleased('default', 'below-warn', 'poller'), false, 'its lane spends `work`, not the machine login');
    assert.equal(instance.noteBrakeReleased('work', 'reset', 'refresh', { heldMs: 1000 }), true);
    assert.deepEqual(journalled(events, 'run.usage-brake-released'), [{ accountId: 'work', reason: 'reset', source: 'refresh', heldMs: 1000 }]);
  } finally {
    held.release();
    await instance.wait();
    scheduler.close();
    r.cleanup();
  }
});

/* ------------------------------------------------------------------ *
 * BR-5 — the service wires it
 * ------------------------------------------------------------------ */

test('BR-5 (#565): a Service\'s refresh read releases its scheduler\'s brake — logged with source refresh, the held entry admitted', async () => {
  const before = process.env.PHASE_CONSOLE_USAGE_BASE;
  process.env.PHASE_CONSOLE_USAGE_BASE = 'http://usage.invalid';
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: false, allowRun: false, allowAgent: false, logFile: null,
  } as never);
  const startedAt = new Date().toISOString();
  let other: unknown = null;
  try {
    const now = Date.now();
    const accounts = svc.accounts as unknown as {
      resolveToken: () => Promise<{ token: string }>;
      poller: { opts: { fetchFn?: typeof fetch }; version?: string };
    };
    accounts.resolveToken = async () => ({ token: 'tok-test' });
    accounts.poller.version = '2.1.0';
    accounts.poller.opts.fetchFn = (async () => new Response(JSON.stringify({
      five_hour: { utilization: 3, resets_at: iso(now + 4 * HOUR) },
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;

    const scheduler = svc.scheduler;
    const live = await scheduler.admit({ slug: 'a', phase: 1, runId: 'run-a', scope: ['one'] });
    assert.equal(scheduler.brake(undefined, { untilMs: now + 2 * HOUR, pct: 95, window: 'five_hour' }), true);
    const pending = scheduler.admit({ slug: 'b', phase: 1, runId: 'run-b', scope: ['two'] }).then((grant) => { other = grant; return grant; });
    await tick();
    assert.equal(other, null);

    await svc.accounts.refreshUsage('default');
    assert.equal(scheduler.brakeOf(undefined), null, 'the refresh\'s 3 % reading released the brake');
    await pending;
    assert.ok(other, 'and the held entry boarded');
    assert.deepEqual(brakeLogs(startedAt), [{ reason: 'below-warn', source: 'refresh' }]);
    scheduler.release(live);
  } finally {
    if (other) svc.scheduler.release(other as never);
    await svc.close();
    if (before === undefined) delete process.env.PHASE_CONSOLE_USAGE_BASE;
    else process.env.PHASE_CONSOLE_USAGE_BASE = before;
  }
});
