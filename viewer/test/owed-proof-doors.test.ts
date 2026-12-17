/**
 * A §Verification the console owes is owed at every door (#690, #658).
 *
 * A `verify-timeout` park reads `done` on the board from the moment its handoff
 * landed — which is exactly what the cut verification was checking. Measured on
 * the hub, 2026-12-11: audit-trading-correctness P9 parked `verify-timeout` at
 * 12:38:13Z and read `done`, "closed while checkpointed — the board reads done;
 * not verified by this run", at 12:38:37Z — a page read, no press. On
 * 2026-12-10 the same close came from Re-check (#690, twice), and on
 * 2026-12-07 from Retry (#658, four phases), each through the board reconcile
 * the door reaches. The reconcile already keeps its hands off a proof a
 * restart cut (`reverify`, control-tower phase 48); the park simply never said
 * the proof was owed.
 *
 * OP-1  the park marks the proof owed before any reconcile can read the record
 * OP-2  a page read (the board resolver) leaves the phase parked and owed
 * OP-3  Re-check re-runs the §Verification under the limit as edited NOW
 * OP-4  Retry — the stored run's and the live runner's — never closes it:
 *       the drive re-runs the proof first
 * OP-5  Resume never closes it
 * OP-6  the healer leaves it owing
 * OP-7  Continue re-runs the proof before anything else
 *
 * "Reconcile closes records, never re-runs them" stays true throughout: every
 * re-run here is a door's or the drive's, and the reconcile only declines.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { tempDir } from './verb-harness.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { Runner } = await import('../server/runner/runner.ts');
const { Service } = await import('../server/service.ts');
const { loadRun, owesVerification, RECONCILED_ATTEMPTED_NOTE } = await import('../server/runner/state.ts');
const { journalFile } = await import('../server/runner/run-paths.ts');
const { pressActor } = await import('../server/actor.ts');
type RunState = import('../server/runner/state.ts').RunState;
type VerifyRun = import('../server/runner/state.ts').VerifyRun;
type VerifySummary = import('../server/runner/state.ts').VerifySummary;
type SpawnRequest = import('../server/runner/spawn.ts').SpawnRequest;

const SLUG = 'demo';
const SUITE = 'bash tests/run-tests.sh';
const MIN = 60_000;

const PLAN = `---
slug: ${SLUG}
created: 2026-12-11
status: active
phases: 1
---

# ${SLUG}

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | suite | — | — | app | it verifies |

## Phases

### Phase 1 — suite
- **Size:** S
`;

/**
 * A plan library whose engine is a stub: phase 1 reads `done` once done.txt
 * names it (the handoff landing), and `--verify-timeout` answers whatever vt.txt
 * holds — the plan's limit, which a person may raise between two presses.
 */
function library(minutes: number) {
  const root = tempDir('owed-root');
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', SLUG), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', `${SLUG}.md`), PLAN, 'utf8');
  const scripts = tempDir('owed-scripts');
  const doneFile = join(root, 'done.txt');
  const limitFile = join(root, 'vt.txt');
  writeFileSync(doneFile, '');
  writeFileSync(limitFile, `${minutes}\tphase`);
  const script = (name: string, body: string) => {
    writeFileSync(join(scripts, name), body, 'utf8');
    chmodSync(join(scripts, name), 0o755);
  };
  script('phase-graph.sh', `#!/usr/bin/env bash
set -u
shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "${doneFile}"; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) echo "clear (no gate)" ;;
  --verify-timeout) cat "${limitFile}" ;;
  --size) echo S ;;
  *) echo "" ;;
esac
exit 0
`);
  for (const name of ['phase-lock.sh', 'next-phase-prompt.sh', 'new-handoff.sh']) script(name, '#!/usr/bin/env bash\nexit 0\n');
  script('validate.sh', '#!/usr/bin/env bash\necho "VALIDATE OK"\n');
  return {
    root, scripts,
    landHandoff: () => writeFileSync(doneFile, '1\n'),
    raiseLimit: (to: number) => writeFileSync(limitFile, `${to}\tphase`),
  };
}

/** What the real verifier writes for a suite its clock cut twice: the cut, then the longer retry cut again. */
function cutTwice(limitMs: number): VerifySummary {
  const cut = (retry: boolean): VerifyRun => ({
    command: SUITE, ok: false, code: 124, ms: retry ? 2 * limitMs : limitMs, output: '[timed out or cancelled]',
    timedOut: true, limitMs: retry ? 2 * limitMs : limitMs, ...(retry ? { retry: true } : {}),
  });
  return { ok: false, reason: `\`${SUITE}\` timed out`, notRun: [], timedOut: [SUITE], ran: [cut(false), cut(true)] };
}

const GREEN: VerifySummary = {
  ok: true, reason: '1 command green', notRun: [], ran: [{ command: SUITE, ok: true, code: 0, ms: 5, output: '' }],
};

type Verified = { limitMs: number | null };

/**
 * One phase, run by a real Runner to its `verify-timeout` park: the session
 * lands the handoff, the console's verification is cut twice. Every later
 * verification is green and records the clock it was given.
 */
async function parked(minutes = 30) {
  const lib = library(minutes);
  const verified: Verified[] = [];
  const spawned: SpawnRequest[] = [];
  let cut = true;
  const runner = new Runner({
    scriptsDir: lib.scripts,
    spawn: async (request: SpawnRequest) => {
      spawned.push(request);
      lib.landHandoff();
      return {
        signal: { subtype: 'success' as const, code: 0, text: 'done' },
        sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
      };
    },
    verify: async (_text: string | undefined, opts: { timeoutFor?: (command: string) => number }) => {
      verified.push({ limitMs: opts.timeoutFor?.(SUITE) ?? null });
      return cut ? cutTwice(minutes * MIN) : GREEN;
    },
    verificationText: () => `\`${SUITE}\``,
  } as never);
  const state = await runner.start({ slug: SLUG, root: lib.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  cut = false;
  assert.equal(state.halt?.kind, 'verify-timeout', `the run parks on the cut proof: ${JSON.stringify(state.halt)}`);
  assert.equal(state.phases['1']?.status, 'parked');
  assert.equal(verified.length, 1, 'one verification pass so far — the one its clock cut');
  return { ...lib, runner, runId: state.id, verified, spawned };
}

/** A Service over the same library — the doors under test — reading the same stub engine. */
function serviceOver(root: string, scripts: string) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: true,
    scriptsDir: scripts, logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  return svc as typeof svc & { runners: Map<string, unknown> };
}

function journal(root: string, runId: string): { event: string; phase?: number; data: Record<string, unknown> }[] {
  const file = journalFile(root, SLUG, runId);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

const stored = (root: string, runId: string): RunState => loadRun(root, SLUG, runId, null)!;

/** The one thing no door may do: close the phase done on the board's word, unverified. */
function neverClosedUnverified(root: string, runId: string, door: string): void {
  const record = stored(root, runId).phases['1'];
  assert.notEqual(record.note, RECONCILED_ATTEMPTED_NOTE, `${door}: the phase was closed done, not verified by this run`);
  assert.equal(record.reconciled, undefined, `${door}: the reconcile closed the record on the board's word`);
  if (record.status === 'done') assert.equal(record.verification?.ok, true, `${door}: done over a verification that is not green`);
  else assert.equal(owesVerification(record), true, `${door}: left ${record.status} without the proof marked owed`);
}

/** The verification passes run after the park, and the record's final word on them. */
function reverified(lib: { root: string; runId: string; verified: Verified[] }, door: string): void {
  assert.ok(lib.verified.length >= 2, `${door}: the owed §Verification was never run again (${lib.verified.length} pass)`);
  const record = stored(lib.root, lib.runId).phases['1'];
  assert.equal(record.status, 'done', `${door}: the green re-run settles the phase done`);
  assert.equal(record.verification?.ok, true);
  assert.equal(owesVerification(record), false, `${door}: the owed mark is spent by the re-run`);
  neverClosedUnverified(lib.root, lib.runId, door);
}

const person = () => pressActor({ by: 'operator', via: 'api', origin: 'local', remoteUser: null } as never);

/* ------------------------------------------------------------------ *
 * OP-1 — the park
 * ------------------------------------------------------------------ */

test('OP-1: a verify-timeout park marks its proof owed before any reconcile can read the record', async () => {
  const lib = await parked();
  const record = stored(lib.root, lib.runId).phases['1'];
  assert.equal(owesVerification(record), true, `the parked record owes its §Verification: ${JSON.stringify(record.reverify)}`);
  assert.equal(record.reverify?.cause, 'verify-timeout');
  assert.equal(record.verification?.ok, false, 'the cut verdict stays on the record');
});

/* ------------------------------------------------------------------ *
 * OP-2 — the read door
 * ------------------------------------------------------------------ */

test('OP-2: a page read of the parked run leaves the phase parked and owed — the board\'s done is the handoff the proof is about', async () => {
  const lib = await parked();
  const svc = serviceOver(lib.root, lib.scripts);
  try {
    await svc.runsFor(SLUG);
    await svc.runFor(SLUG);
    await svc.allRuns();
    neverClosedUnverified(lib.root, lib.runId, 'a page read');
    const run = stored(lib.root, lib.runId);
    assert.equal(run.phases['1'].status, 'parked');
    assert.equal(run.halt?.kind, 'verify-timeout', 'the park stands — it is still the truth');
    assert.notEqual(run.status, 'finished', 'a run is never finished over an owed proof');
  } finally { svc.close(); }
});

/* ------------------------------------------------------------------ *
 * OP-3 — Re-check
 * ------------------------------------------------------------------ */

test('OP-3: Re-check re-runs the §Verification under the limit as edited now, and settles the phase by that verdict', async () => {
  const lib = await parked(30);
  // What the park's errand asks of a person: raise the limit, then Re-check.
  lib.raiseLimit(90);
  const svc = serviceOver(lib.root, lib.scripts);
  svc.runners.set(SLUG, lib.runner);
  try {
    await svc.recoverPhase(SLUG, 1, 'recheck', { by: 'operator', settled: true });
    reverified(lib, 'Re-check');
    assert.equal(lib.verified.at(-1)?.limitMs, 90 * MIN, 'the re-run reads the plan\'s limit as it reads NOW');
    const rechecks = journal(lib.root, lib.runId).filter((line) => line.event === 'run.recheck');
    assert.equal(rechecks.at(-1)?.data.verdict, 'confirmed');
  } finally {
    svc.runners.delete(SLUG);
    svc.close();
  }
});

/* ------------------------------------------------------------------ *
 * OP-4 — Retry
 * ------------------------------------------------------------------ */

test('OP-4: Retry of a stored run never closes the phase unverified — the drive re-runs the owed proof first', async () => {
  const lib = await parked();
  const svc = serviceOver(lib.root, lib.scripts);
  svc.runners.set(SLUG, lib.runner);
  // The stored Retry continues the run through `startRun`; here it is the same runner's loop.
  (svc as unknown as Record<string, unknown>).startRun = async (slug: string, opts: { resumeRunId?: string }) =>
    lib.runner.start({ slug, root: lib.root, resumeRunId: opts.resumeRunId } as never);
  try {
    await svc.retryPhase(SLUG, 1, undefined, person());
    await lib.runner.wait();
    reverified(lib, 'Retry (stored)');
    assert.equal(lib.spawned.length, 1, 'no session spent re-doing finished work — the proof was what was owed');
  } finally {
    svc.runners.delete(SLUG);
    svc.close();
  }
});

test('OP-4: the live runner\'s Retry keeps the owed proof through its reset, and Continue re-runs it', async () => {
  const lib = await parked();
  lib.runner.retry(1);
  neverClosedUnverified(lib.root, lib.runId, 'Runner.retry');
  await lib.runner.start({ slug: SLUG, root: lib.root, resumeRunId: lib.runId } as never);
  await lib.runner.wait();
  reverified(lib, 'Retry (live)');
});

/* ------------------------------------------------------------------ *
 * OP-5 — Resume
 * ------------------------------------------------------------------ */

test('OP-5: Resume never closes the phase unverified — it leaves it owing or re-runs the proof', async (t) => {
  const lib = await parked();
  const svc = serviceOver(lib.root, lib.scripts);
  svc.runners.set(SLUG, lib.runner);
  (svc as unknown as Record<string, unknown>).startRun = async (slug: string, opts: { resumeRunId?: string }) =>
    lib.runner.start({ slug, root: lib.root, resumeRunId: opts.resumeRunId } as never);
  try {
    const answer = await svc.pressResume(SLUG, 1, 'resume', { instruction: 'carry on', actor: person() });
    await lib.runner.wait();
    t.diagnostic(`the press answered ${JSON.stringify(answer).slice(0, 300)}`);
    neverClosedUnverified(lib.root, lib.runId, 'Resume');
    if (answer.ok) {
      // The phase's own session resumed: its end runs the owed proof.
      reverified(lib, 'Resume');
    } else {
      assert.match(answer.error ?? '', /§Verification is still owed/, 'the refusal says what is owed and how it is run');
      assert.equal(stored(lib.root, lib.runId).phases['1'].status, 'parked', 'left exactly as owed');
      assert.equal(lib.spawned.length, 1, 'no fresh session to redo finished work');
    }
  } finally {
    svc.runners.delete(SLUG);
    svc.close();
  }
});

test('OP-5: Resume with no session to resume refuses a fresh re-board and leaves the proof owed', async () => {
  const lib = await parked();
  const { saveRun } = await import('../server/runner/state.ts');
  const run = stored(lib.root, lib.runId);
  delete run.phases['1'].sessionId;
  saveRun(run);
  const svc = serviceOver(lib.root, lib.scripts);
  const boarded: unknown[] = [];
  (svc as unknown as Record<string, unknown>).startRun = async (_slug: string, opts: unknown) => { boarded.push(opts); return null; };
  try {
    const answer = await svc.pressResume(SLUG, 1, 'resume', { instruction: 'carry on', actor: person() });
    assert.equal(answer.ok, false, JSON.stringify(answer).slice(0, 300));
    assert.match((answer as { error?: string }).error ?? '', /§Verification is still owed/);
    assert.deepEqual(boarded, [], 'no fresh session boarded to redo finished work');
    neverClosedUnverified(lib.root, lib.runId, 'Resume (fresh)');
    assert.equal(stored(lib.root, lib.runId).phases['1'].status, 'parked');
  } finally { svc.close(); }
});

/* ------------------------------------------------------------------ *
 * OP-6 — the healer
 * ------------------------------------------------------------------ */

test('OP-6: the healer leaves an owed proof owing — it launches nothing and closes nothing', async () => {
  const lib = await parked();
  // A run that asked to be healed — the healer's own opt-in.
  const run = stored(lib.root, lib.runId);
  run.autoRecover = {};
  const { saveRun } = await import('../server/runner/state.ts');
  saveRun(run);
  const svc = serviceOver(lib.root, lib.scripts);
  try {
    const answer = await svc.maybeAutoRecover(SLUG, { trigger: 'test' });
    assert.equal(answer.launched, false, `nothing launched: ${answer.reason}`);
    neverClosedUnverified(lib.root, lib.runId, 'the healer');
    assert.equal(stored(lib.root, lib.runId).phases['1'].status, 'parked');
    assert.equal(stored(lib.root, lib.runId).halt?.kind, 'verify-timeout', 'the stop over an owed proof still stands');
    assert.equal(lib.spawned.length, 1, 'no session for it');
  } finally { svc.close(); }
});

/* ------------------------------------------------------------------ *
 * OP-8 — the plan's Recover press
 * ------------------------------------------------------------------ */

test('OP-8: the plan\'s Recover press never stands the stop down over an owed proof', async (t) => {
  const lib = await parked();
  const svc = serviceOver(lib.root, lib.scripts);
  (svc as unknown as Record<string, unknown>).startRun = async (slug: string, opts: { resumeRunId?: string }) =>
    lib.runner.start({ slug, root: lib.root, resumeRunId: opts.resumeRunId } as never);
  try {
    const answer = await svc.recoverPlan(SLUG, person());
    await lib.runner.wait();
    t.diagnostic(`the press answered ${answer.outcome}: ${answer.detail} — ${answer.steps.join(' / ')}`);
    neverClosedUnverified(lib.root, lib.runId, 'Recover');
    const run = stored(lib.root, lib.runId);
    if (run.phases['1'].status === 'done') {
      reverified(lib, 'Recover');
    } else {
      assert.equal(run.halt?.kind, 'verify-timeout', 'the stop over an owed proof still stands');
      assert.equal(lib.spawned.length, 1, 'no fresh session to redo finished work');
    }
  } finally { svc.close(); }
});

/* ------------------------------------------------------------------ *
 * OP-7 — Continue
 * ------------------------------------------------------------------ */

test('OP-7: Continue re-runs the owed proof before anything else — the drive tick never closes it on the board\'s word', async () => {
  const lib = await parked();
  await lib.runner.start({ slug: SLUG, root: lib.root, resumeRunId: lib.runId } as never);
  await lib.runner.wait();
  reverified(lib, 'Continue');
  assert.ok(journal(lib.root, lib.runId).some((line) => line.event === 'phase.reverify-after-restart'
    && line.data.cause === 'verify-timeout'), 'the drive says whose proof it re-ran, and why it was owed');
});
