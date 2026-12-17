/**
 * A connection outage parks a retry storm for ten minutes and re-boards it when
 * the API answers, never until the account's weekly reset (steady-console
 * phase 10, #530).
 *
 * Hub console, 2026-11-02, 16:25–16:52Z: the laptop could not reach the API,
 * and every session saw `api_retry` with category `unknown` and no HTTP status.
 * Two booting phases of run `e336e5bca960` were parked by the retry-storm
 * watchdog until 2026-11-08T16:00Z, the seven-day window's reset, six days out,
 * on an account at 20 % of its week. `retryStormRemedy` took
 * `state.limits.resetsAt` (the run's last `limits` event) whenever it was in the
 * future, whatever the storm was. An operator's retry at 16:55Z boarded them
 * again.
 *
 * Now the window's reset is the park's clock only for a usage wall: a
 * `rate_limit` retry, or the run's last `limits` event `rejected`. Every other
 * storm parks `RETRY_STORM_PARK_MS` in words that never say the window resets.
 * A storm with no HTTP response tells the connectivity probe, and the probe's
 * recovery releases the park early.
 *
 * RSO-1  `unknown`, null status, a reset six days out → parked ten minutes, the
 *        note never says the window resets, the outage reported to the probe
 * RSO-2  the probe hears the API → `phase.retry-storm-released {by: 'probe'}`,
 *        the clocks move to now, and the resumed run boards it at once
 * RSO-3  a `rate_limit` storm parks until the window's reset, and is no
 *        outage's to release
 * RSO-4  an `unknown` storm on a run whose last `limits` event reads
 *        `rejected` is a usage wall too
 * RSO-5  a park its clock ends is released `{by: 'clock'}`, once
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RETRY_STORM_PARK_MS } from '../shared/attention-model.js';
import { Runner } from '../server/runner/runner.ts';
import { ConnectivityProbe } from '../server/connectivity-probe.ts';
import type { SpawnFn, SpawnOutcome, SpawnRequest, StreamEvent } from '../server/runner/spawn.ts';
import { FREE_LOCK_SH, VALIDATE_OK_SH, stubRepo, type StubRepo } from './fixtures/repo.ts';
import { dateClock } from './fixtures/clock.ts';

const SIX_DAYS_MS = 6 * 24 * 3_600_000;
/** What the classifier reads as a usage wall (`situation.ts`'s `USAGE_RE`). */
const USAGE_WORDS = /usage limit|rate limit|too many requests|window (reopens|resets)|limit reached|resets at/i;

/** One phase, ready until the stub's `done` file names it. */
function plan(): StubRepo {
  return stubRepo({
    prefix: 'pc-storm-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${state}"
mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done" 2>/dev/null; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: "
    ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-mode) echo off ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg of demo" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
}

function ok(partial: Partial<SpawnOutcome> = {}): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId: 'sess-storm', costUsd: 0, turns: 1, resultText: 'done',
    durationMs: 10, argv: ['-p', '<prompt>'], injected: 0, ...partial,
  };
}

/**
 * A session that boots and then does nothing but what the test says — one gate
 * per attempt (`runner.test.ts`' `silentSession`). It reports a handle and no
 * pid, so `checkpointLane`'s kill ladder never reaches a real process. The
 * attempts past the gates finish the phase.
 */
function stormSession(r: StubRepo, gated = 2) {
  const gates = Array.from({ length: gated }, () => {
    let release!: () => void;
    let enter!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    return { held, entered, release: () => release(), enter: () => enter() };
  });
  let sink: ((event: StreamEvent) => void) | undefined;
  let n = 0;
  let finished!: () => void;
  const boardedAgain = new Promise<void>((resolve) => { finished = resolve; });
  const spawn: SpawnFn = async (request: SpawnRequest) => {
    n += 1;
    if (n > gated) {
      r.markDone(1);
      finished();
      return ok();
    }
    const gate = gates[n - 1];
    sink = request.onEvent;
    request.onHandle?.({ pid: undefined, open: () => true, send: () => true, setFrozen: () => {} });
    request.onEvent?.({ kind: 'init', sessionId: 'sess-storm', model: 'stub-1', tools: 0 });
    gate.enter();
    await gate.held;
    return ok();
  };
  return { spawn, gates, boardedAgain, spawned: () => n, say: (event: StreamEvent) => sink?.(event) };
}

/** A probe the test drives: its look is scheduled by hand and answers what the test says. */
function probeHarness() {
  let reachable = false;
  const armed: (() => void)[] = [];
  const probe = new ConnectivityProbe({
    probe: async () => reachable,
    schedule: (fn) => {
      armed.push(fn);
      return () => { const at = armed.indexOf(fn); if (at >= 0) armed.splice(at, 1); };
    },
  });
  return {
    probe,
    armed,
    /** The API answers again, and the probe's next look hears it. */
    hear: async () => {
      reachable = true;
      armed.shift()?.();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer!: NodeJS.Timeout;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: not within ${ms} ms`)), ms);
  });
  try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}

type Events = { event: string; data: Record<string, unknown> }[];

const journalled = (events: Events, name: string) => events
  .filter((e) => e.event === 'run:journal' && e.data.event === name)
  .map((e) => (e.data.data ?? {}) as Record<string, unknown>);

type Storm = {
  category: string;
  errorStatus: number | null;
  limits: { status: string; window?: string; utilization?: number; utilizationPct?: number; resetsAt: number };
};

/**
 * Board phase 1, storm it twice: rung 1 recycles it, rung 2 parks it. The
 * runner's clock starts `behindMs` before the real one, because the drive loop
 * reads a park's clock in real time; `storm` is given the runner's start, so a
 * reset is measured on the clock the live wall reads.
 */
async function stormToPark(stormAt: (startMs: number) => Storm, behindMs: number) {
  const r = plan();
  const s = stormSession(r);
  const startMs = Date.now() - behindMs;
  const storm = stormAt(startMs);
  const clock = dateClock(startMs);
  const p = probeHarness();
  const events: Events = [];
  const instance = new Runner({
    scriptsDir: r.scripts,
    spawn: s.spawn,
    verificationText: () => '`true`',
    onEvent: (event: string, data: Record<string, unknown>) => events.push({ event, data }),
    now: clock.now,
    connectivity: p.probe,
  } as never);
  const state = await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
  const burst = () => {
    for (let i = 0; i < 5; i += 1) {
      s.say({
        kind: 'retry', category: storm.category, attempt: i + 1, errorStatus: storm.errorStatus,
        detail: storm.errorStatus === null ? 'Connection error.' : `API Error: ${storm.errorStatus}`,
      } as StreamEvent);
    }
  };
  await within(s.gates[0].entered, 10_000, 'attempt 1 boards');
  s.say({ kind: 'limits', ...storm.limits } as StreamEvent);
  burst();
  clock.wind(60_000);
  await instance.tickLiveness();
  assert.equal(instance.current()!.phases['1'].stallRemedy?.retryRecycles, 1, 'rung 1: one recycle');
  s.gates[0].release();
  await within(s.gates[1].entered, 10_000, 'the recycle re-boards it');
  burst();
  clock.wind(60_000);
  await instance.tickLiveness();
  // A copy: the live record moves on (a release rewrites its clock).
  const parked = { ...instance.current()!.phases['1'] };
  assert.equal(parked.status, 'waiting', 'rung 2: parked');
  return { r, s, clock, p, events, instance, runId: state.id, parked, resetsAt: storm.limits.resetsAt };
}

/** The parked attempt's process ends; the run's loop settles on the park's clock. */
async function settle(storm: Awaited<ReturnType<typeof stormToPark>>) {
  storm.s.gates[1].release();
  await within(storm.instance.wait(), 10_000, 'the loop settles');
}

/** What the service does with a waiting run whose clock has come: start it again. */
async function resumeLikeTheService(storm: Awaited<ReturnType<typeof stormToPark>>) {
  await storm.instance.start({ slug: 'demo', root: storm.r.root, resumeRunId: storm.runId, onlyPhases: [1] } as never);
  await within(storm.s.boardedAgain, 10_000, 'the parked phase boards again');
  await within(storm.instance.wait(), 10_000, 'and finishes');
}

const OUTAGE = (resetsAt: number): Storm => ({
  category: 'unknown', errorStatus: null,
  limits: { status: 'allowed', window: 'seven_day', utilization: 0.2, utilizationPct: 20, resetsAt },
});

test('RSO-1 (#530): an outage storm with the weekly reset six days out parks ten minutes, in words that never say the window resets', async () => {
  const storm = await stormToPark((start) => OUTAGE(Math.floor((start + SIX_DAYS_MS) / 1000)), 4 * 60_000);
  try {
    const { parked, clock, events, instance, p, resetsAt } = storm;
    assert.equal(Date.parse(parked.parkedUntil!) - clock.now().getTime(), RETRY_STORM_PARK_MS,
      'ten minutes — never the seven-day window\'s reset');
    assert.doesNotMatch(parked.note ?? '', USAGE_WORDS, `an outage is no usage wall: ${parked.note}`);
    assert.doesNotMatch(parked.parkReason ?? '', USAGE_WORDS);
    const line = journalled(events, 'phase.retry-storm-parked')[0];
    assert.ok(line, 'the park is journalled');
    assert.equal(line.until, parked.parkedUntil);
    assert.equal(line.clock, 'fixed', 'the clock is the fixed park, not the reset');
    assert.equal(line.resetsAt, resetsAt, 'the reset the run held is still named');
    assert.equal(line.errorStatus, null, 'no HTTP response arrived');
    assert.equal(line.probe, 'armed');
    assert.equal(p.probe.offline, true, 'the outage is reported to the connectivity probe');
    assert.equal(p.armed.length, 1, 'which looks again in a minute');
    assert.equal(instance.current()!.limits?.status, 'allowed', 'and the account\'s window is left as the CLI reported it');
    await settle(storm);
  } finally { storm.r.cleanup(); }
});

test('RSO-2 (#530): the probe hears the API, so the park is released before its clock and the phase boards again at once', async () => {
  const storm = await stormToPark((start) => OUTAGE(Math.floor((start + SIX_DAYS_MS) / 1000)), 4 * 60_000);
  try {
    const { events, instance, p, parked } = storm;
    await settle(storm);
    const run = instance.current()!;
    assert.equal(run.status, 'waiting', 'the run waits on the park\'s clock');
    assert.equal(run.waitUntil, parked.parkedUntil);
    assert.ok(Date.parse(run.waitUntil!) > Date.now(), 'a clock still ahead');

    await p.hear();
    const released = journalled(events, 'phase.retry-storm-released');
    assert.equal(released.length, 1, 'the probe\'s recovery releases the park');
    assert.equal(released[0].by, 'probe');
    assert.equal(released[0].until, parked.parkedUntil, 'the clock it was released ahead of');
    const after = instance.current()!;
    assert.ok(Date.parse(after.phases['1'].parkedUntil!) <= Date.now(), 'the park\'s clock is now');
    assert.ok(Date.parse(after.waitUntil!) <= Date.now(), 'and so is the run\'s: the service resumes it now');
    assert.equal(after.phases['1'].stallRemedy?.retryReleased?.by, 'probe');

    await resumeLikeTheService(storm);
    assert.equal(storm.s.spawned(), 3, 'boarded again, long before its ten minutes');
    assert.equal(instance.current()!.phases['1'].status, 'done');
    assert.equal(journalled(events, 'phase.retry-storm-released').length, 1, 'released once — never again by its clock');
  } finally { storm.r.cleanup(); }
});

test('RSO-3 (#530): a rate_limit storm parks until the window resets, and an outage\'s recovery does not release it', async () => {
  // Eight minutes on the runner's clock: inside `LIMIT_ACTION_COOLDOWN_MS`, so
  // the live wall leaves the storm to this ladder (`runner.test.ts` says why).
  const storm = await stormToPark((start) => ({
    category: 'rate_limit', errorStatus: 429,
    limits: {
      status: 'allowed_warning', window: 'five_hour', utilization: 0.5, utilizationPct: 50,
      resetsAt: Math.floor((start + 8 * 60_000) / 1000),
    },
  }), 4 * 60_000);
  try {
    const { parked, events, p, resetsAt } = storm;
    assert.equal(Date.parse(parked.parkedUntil!), resetsAt * 1000, 'the meter\'s own clock');
    assert.match(parked.note ?? '', /window resets/, 'a usage wall is said as one');
    const line = journalled(events, 'phase.retry-storm-parked')[0];
    assert.equal(line.clock, 'reset');
    assert.equal(line.probe, undefined, 'a usage wall is no outage');
    assert.equal(p.probe.offline, false, 'nothing reported to the probe');
    await settle(storm);
    p.probe.noteUnreachable();
    await p.hear();
    assert.equal(journalled(events, 'phase.retry-storm-released').length, 0, 'the network coming back does not reset a window');
    assert.equal(storm.instance.current()!.phases['1'].parkedUntil, parked.parkedUntil);
  } finally { storm.r.cleanup(); }
});

test('RSO-4 (#530): an unknown storm on a run whose last limits event reads rejected is a usage wall', async () => {
  const storm = await stormToPark((start) => ({
    category: 'unknown', errorStatus: null,
    limits: { status: 'rejected', window: 'five_hour', resetsAt: Math.floor((start + 8 * 60_000) / 1000) },
  }), 4 * 60_000);
  try {
    const { parked, events, resetsAt } = storm;
    assert.equal(Date.parse(parked.parkedUntil!), resetsAt * 1000);
    assert.equal(journalled(events, 'phase.retry-storm-parked')[0].clock, 'reset');
    await settle(storm);
  } finally { storm.r.cleanup(); }
});

test('RSO-5 (#530): a park its clock ends is released by the clock, once, as the phase boards again', async () => {
  // An `overloaded` storm: capacity, so ten minutes and no outage to report.
  // The runner's clock starts an hour behind the real one, so the park's ten
  // minutes have passed when the loop next looks — and it boards it itself.
  const storm = await stormToPark((start) => ({
    category: 'overloaded', errorStatus: 529,
    limits: {
      status: 'allowed', window: 'seven_day', utilization: 0.2, utilizationPct: 20,
      resetsAt: Math.floor((start + SIX_DAYS_MS) / 1000),
    },
  }), 60 * 60_000);
  try {
    const { events, p } = storm;
    assert.equal(journalled(events, 'phase.retry-storm-parked')[0].probe, 'listening',
      'no outage to report, but a recovery would still release it');
    assert.equal(p.probe.offline, false);
    await settle(storm);
    await within(storm.s.boardedAgain, 10_000, 'the loop boards the elapsed park');
    const released = journalled(events, 'phase.retry-storm-released');
    assert.deepEqual(released.map((line) => line.by), ['clock'], 'released by its clock, once');
    assert.equal(storm.s.spawned(), 3);
    assert.equal(storm.instance.current()!.phases['1'].status, 'done');
  } finally { storm.r.cleanup(); }
});
