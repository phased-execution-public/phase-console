/**
 * A checkpoint is honest about the session's own jobs (control-tower phase 89,
 * #121, #52 ask 3).
 *
 * P27 waited — as the wait procedure prescribes — on two verify jobs it had
 * started itself; the console classed the wait external, checkpointed the
 * session, and its process-group signal killed both jobs. It then parked the
 * phase on a watch of their output files: files nothing would ever write.
 * vca P10's park minted `grep … '$L'`, the session's own variable, which could
 * never land; vca P11's killed an Android sweep at route 27 of 68.
 *
 * CK-3  a checkpoint that ends the session's own job records `reverify
 *       {cause: 'checkpoint'}` and arms no watch on the job's output — even
 *       where minted refs run — and the next boarding's brief asks for the job
 *       again, consuming the debt; it never sends the phase into the console's
 *       session-less re-verification
 * CK-4  a watchdog park whose condition cannot succeed as a watch (an
 *       unexpanded `$L`) parks with NO ref and says why
 *
 * Steady-console phase 15 (N-12, zarekar P5): the local budget alone never
 * ends a session whose own work is alive (`ownLiveWork`).
 *
 * CK-5  past `stallLocalJobMs` with the session's own `local_agent` open: no
 *       checkpoint — ONE `phase.own-work-kept {tasks, pids, ageMs}`, a nudge in
 *       THIS wait although an earlier wait spent the record's, the card stays
 *       `overBudget`; the tick after the agent ends, the park applies with
 *       `reverify {cause: checkpoint}`
 * CK-6  a pid the session announced (`$!`) and still alive keeps it the same way
 * CK-7  a background Bash that is itself a wait, and a `Monitor`, keep nothing
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { spawn as spawnProcess } from 'node:child_process';

import { Runner } from '../server/runner/runner.ts';
import { EXTERNAL_PARK_GRACE_MS } from '../server/runner/runner-core.ts';
import { owesVerification } from '../server/runner/state.ts';
import type { SpawnFn, SpawnOutcome, SpawnRequest, StreamEvent } from '../server/runner/spawn.ts';
import { stubRepo, FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';

const MINUTE = 60_000;
const T0 = Date.parse('2026-09-23T10:00:00.000Z');

const call = (id: string, command: string): StreamEvent => ({ kind: 'tool', id, name: 'Bash', summary: command });

function stubbedPlan() {
  const made = stubRepo({
    prefix: 'pc-ck-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done" 2>/dev/null; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg of $slug" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
  return { ...made, markDone: () => made.markDone(1) };
}

/** One session held open, its event sink reachable. */
function heldSession(r: ReturnType<typeof stubbedPlan>) {
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const inSession = new Promise<void>((resolve) => { entered = resolve; });
  let sink: ((event: StreamEvent) => void) | undefined;
  const spawn: SpawnFn = async (request: SpawnRequest) => {
    sink = request.onEvent;
    request.onHandle?.({ pid: undefined, open: () => true, send: () => true, setFrozen: () => {} });
    request.onEvent?.({ kind: 'init', sessionId: 'sess-own', model: 'stub-1', tools: 0 });
    entered();
    await held;
    r.markDone();
    return {
      signal: { subtype: 'success', code: 0, text: '' }, sessionId: 'sess-own', costUsd: 0.02, turns: 3, resultText: 'done',
      durationMs: 10, argv: ['-p', '<prompt>'],
    } as SpawnOutcome;
  };
  return { spawn, inSession, release: () => release(), say: (event: StreamEvent) => sink?.(event) };
}

function clock() {
  const at = { now: T0 };
  return { now: () => new Date(at.now), wind: (ms: number) => { at.now += ms; } };
}

test('CK-3: a checkpoint that ends the session\'s own job owes it a re-run, arms no watch on its output even where minted refs run, and the next brief asks for it', async () => {
  const r = stubbedPlan();
  const held = heldSession(r);
  const c = clock();
  const instance = new Runner({
    scriptsDir: r.scripts, spawn: held.spawn, now: c.now,
    verificationText: () => '`true`',
    mintedCmdRefs: () => true,
  });
  try {
    await instance.start({ slug: 'demo', root: r.root, onlyPhases: [1] });
    await held.inSession;
    // Its own Android job, waited on in-turn past the 45-minute local budget.
    held.say(call('own', 'until grep -q ANDROID_JOB_DONE /tmp/vca/e2e/android-final.log 2>/dev/null; do sleep 10; done'));
    c.wind(46 * MINUTE);
    await instance.tickLiveness();
    const record = instance.current()!.phases['1'];
    assert.equal(record.status, 'waiting', 'parked');
    assert.deepEqual(record.watch ?? [], [], 'no watch on the output of a job that ended with the session');
    assert.equal(record.declared?.minted, undefined);
    assert.match(record.parkReason ?? '', /ends that job with the session \(the whole process group\)/);
    assert.equal(record.reverify?.cause, 'checkpoint');
    assert.deepEqual(record.reverify?.jobs, ['/tmp/vca/e2e/android-final.log']);
    assert.equal(owesVerification(record), false, 'the SESSION owes it — never the console\'s session-less re-verification');

    // The next boarding's brief names the job and asks for it detached, and the debt is spent.
    const handle = instance as never as { boardingWipBlock: (phase: number, lane: unknown) => Promise<string> };
    const brief = await handle.boardingWipBlock.call(instance, 1, { phase: 1 });
    assert.match(brief, /checkpoint at .* ended your previous session while it waited on a job of its own \(\/tmp\/vca\/e2e\/android-final\.log\)/);
    assert.match(brief, /re-run what is missing DETACHED/);
    assert.equal(instance.current()!.phases['1'].reverify, undefined, 'consumed by the brief that named it');
    held.release();
    await instance.wait();
  } finally { r.cleanup(); }
});

test('CK-4: a watchdog park whose condition cannot succeed as a watch — the session\'s own `$L` — parks with no ref and says why', async () => {
  const r = stubbedPlan();
  const held = heldSession(r);
  const c = clock();
  const instance = new Runner({
    scriptsDir: r.scripts, spawn: held.spawn, now: c.now,
    verificationText: () => '`true`',
    mintedCmdRefs: () => true,
  });
  try {
    await instance.start({ slug: 'demo', root: r.root, onlyPhases: [1] });
    await held.inSession;
    held.say(call('var', 'until grep -q "ios done" "$L" 2>/dev/null; do sleep 2; done'));
    c.wind(46 * MINUTE);
    await instance.tickLiveness();
    // An external wait is nudged first and parked once the grace after the
    // nudge has passed with the call still open (control-tower phase 111, #179).
    c.wind(EXTERNAL_PARK_GRACE_MS);
    await instance.tickLiveness();
    const record = instance.current()!.phases['1'];
    assert.deepEqual(record.watch ?? [], [], 'no ref armed that could never land');
    assert.match(record.parkReason ?? '', /cannot succeed as a watch \(it carries a shell variable or substitution \(\$\)/);
    held.release();
    await instance.wait();
  } finally { r.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * CK-5 … CK-7 — the session's own live work (steady-console phase 15, N-12)
 * ------------------------------------------------------------------ */

function watched(r: ReturnType<typeof stubbedPlan>) {
  const held = heldSession(r);
  const c = clock();
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const instance = new Runner({
    scriptsDir: r.scripts, spawn: held.spawn, now: c.now,
    verificationText: () => '`true`',
    mintedCmdRefs: () => true,
    onEvent: (event, data) => events.push({ event, data }),
  });
  const journalled = (name: string) => events.filter((e) => e.event === 'run:journal' && e.data.event === name)
    .map((e) => (e.data.data ?? {}) as Record<string, unknown>);
  return { held, c, instance, journalled };
}

test('CK-5 (N-12): past the local budget, a wait over the session\'s own agent is not checkpointed — kept once, nudged in this wait, the card left for a person; the tick after the agent ends, the park applies', async () => {
  const r = stubbedPlan();
  const { held, c, instance, journalled } = watched(r);
  try {
    await instance.start({ slug: 'demo', root: r.root, onlyPhases: [1] } as never);
    await held.inSession;
    // An earlier wait of the phase spends the record's first local nudge.
    held.say(call('w1', 'until grep -q BUILD_DONE /tmp/p5/build.log 2>/dev/null; do sleep 10; done'));
    c.wind(11 * MINUTE);
    await instance.tickLiveness();
    assert.equal(journalled('phase.auto-nudged').length, 1, 'the earlier wait was nudged');
    held.say({ kind: 'tool-result', id: 'w1', ok: true });
    c.wind(4 * MINUTE);
    await instance.tickLiveness();
    // Its own QA agent, in the background — then a wait on the QA's sentinel.
    held.say({ kind: 'background', op: 'started', taskId: 'task-qa', taskType: 'local_agent', description: 'Independent QA of phase 5', toolUseId: 'toolu_qa' });
    held.say(call('w2', 'until grep -q QA_DONE /tmp/p5/qa.log 2>/dev/null; do sleep 10; done'));
    c.wind(46 * MINUTE);
    await instance.tickLiveness();
    let record = instance.current()!.phases['1']!;
    assert.equal(record.status, 'running', 'not checkpointed: its own agent is alive');
    const kept = journalled('phase.own-work-kept');
    assert.equal(kept.length, 1);
    assert.deepEqual(kept[0]!.tasks, ['Independent QA of phase 5']);
    assert.deepEqual(kept[0]!.pids, []);
    assert.ok(Number(kept[0]!.ageMs) >= 45 * MINUTE);
    assert.equal(journalled('phase.auto-nudged').length, 2, 'a nudge in THIS wait, although an earlier one spent the record\'s');
    assert.equal(record.stall?.signal, 'external-wait');
    assert.equal(record.stall?.overBudget, true, 'the card stays, over its budget, for a person');

    c.wind(2 * MINUTE);
    await instance.tickLiveness();
    assert.equal(journalled('phase.own-work-kept').length, 1, 'once per wait, not once per tick');
    assert.equal(journalled('phase.auto-nudged').length, 2, 'and one nudge');
    assert.equal(instance.current()!.phases['1']!.status, 'running');

    // The agent reports; the tick after, nothing of the session's own is alive.
    held.say({ kind: 'background', op: 'ended', taskId: 'task-qa', status: 'completed' });
    c.wind(MINUTE);
    await instance.tickLiveness();
    record = instance.current()!.phases['1']!;
    assert.equal(record.status, 'waiting', 'parked as before');
    assert.equal(record.reverify?.cause, 'checkpoint');
    held.release();
    await instance.wait();
  } finally { r.cleanup(); }
});

test('CK-6 (N-12): a pid the session announced and still alive keeps the wait the same way; once it is gone the park applies', async () => {
  const r = stubbedPlan();
  const { held, c, instance, journalled } = watched(r);
  const job = spawnProcess('sleep', ['60'], { stdio: 'ignore' });
  try {
    await instance.start({ slug: 'demo', root: r.root, onlyPhases: [1] } as never);
    await held.inSession;
    held.say(call('bg', 'npm run e2e > /tmp/p6/e2e.log 2>&1 & echo $!'));
    held.say({ kind: 'tool-result', id: 'bg', ok: true, detail: String(job.pid) });
    held.say(call('w', 'until grep -q E2E_DONE /tmp/p6/e2e.log 2>/dev/null; do sleep 10; done'));
    c.wind(46 * MINUTE);
    await instance.tickLiveness();
    assert.equal(instance.current()!.phases['1']!.status, 'running');
    assert.deepEqual(journalled('phase.own-work-kept').map((line) => line.pids), [[job.pid]]);
    job.kill('SIGKILL');
    await new Promise((done) => job.once('exit', done));
    c.wind(MINUTE);
    await instance.tickLiveness();
    assert.equal(instance.current()!.phases['1']!.status, 'waiting', 'nothing of its own alive: parked');
    held.release();
    await instance.wait();
  } finally {
    try { job.kill('SIGKILL'); } catch { /* gone */ }
    r.cleanup();
  }
});

test('CK-7 (N-12): a background Bash that is itself a wait, and a Monitor, keep nothing — the park applies at the budget', async () => {
  const r = stubbedPlan();
  const { held, c, instance, journalled } = watched(r);
  try {
    await instance.start({ slug: 'demo', root: r.root, onlyPhases: [1] } as never);
    await held.inSession;
    held.say({ kind: 'tool', id: 'poll', name: 'Bash', summary: 'until [ -f /tmp/p7/done ]; do sleep 30; done' });
    held.say({ kind: 'background', op: 'started', taskId: 'task-poll', taskType: 'local_bash', toolUseId: 'poll', description: 'wait for the build',
      summary: 'until [ -f /tmp/p7/done ]; do sleep 30; done' } as StreamEvent);
    held.say({ kind: 'tool-result', id: 'poll', ok: true });
    held.say({ kind: 'background', op: 'started', taskId: 'task-mon', taskType: 'local_bash', tool: 'Monitor', toolUseId: 'mon', description: 'watch the log' });
    held.say(call('w', 'until grep -q BUILT /tmp/p7/build.log 2>/dev/null; do sleep 10; done'));
    c.wind(46 * MINUTE);
    await instance.tickLiveness();
    assert.equal(journalled('phase.own-work-kept').length, 0, 'a poll and a monitor are waits, not work');
    assert.equal(instance.current()!.phases['1']!.status, 'waiting', 'the park applies at the budget');
    held.release();
    await instance.wait();
  } finally { r.cleanup(); }
});
