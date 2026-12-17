/**
 * A boot prompt the engine could not compose is the machine, not the plan
 * (#504, steady-console phase 3).
 *
 * The incidents (2026-11-27 → 12-04): `--boot-prompt` died 150 ms after the
 * runner claimed a phase's provisional lock, `readText` turned the empty read
 * into "no boot prompt", and the run HALTED `plan-unreadable` — over a plan
 * that read in full a minute later — handing the lane an hour's wait had
 * bought to the next plan in the queue. A dead read with words on stderr was
 * worse: `readText` falls back to stderr, so "Segmentation fault" became the
 * session's prompt.
 *
 * BP-1: three unreadable reads (the first, then 15 s and 30 s later on the
 *       series) hold the admission and the provisional lock, each re-read
 *       journalled `phase.boot-prompt-retry`; then the lock is given back and
 *       the PHASE waits on the engine (`phase.boot-prompt-unreadable`, its
 *       `queueSince` kept) — no halt — while a sibling boards; once the engine
 *       answers it boards FIRST, and its prompt carries the mail the failed
 *       boarding had claimed (`heldBootMail`).
 * BP-2: a dead read's stderr is never a prompt; `readBootPrompt` tells an
 *       unreadable read, the engine's own error and a prompt apart.
 * BP-3: a run alone on such a phase waits IN the loop (`waiting` on
 *       `engine-busy`) and drives on — the loop never ends on the machine's
 *       load; `ENGINE_BUSY_MAX_WAITS` waits in a row halt `plan-unreadable`,
 *       naming the read.
 * BP-4: `resume` on a run `halting` on `plan-unreadable` re-reads: 409 naming
 *       the read while the engine still cannot compose the prompt, then 200
 *       `act: 'halt-lifted'` with `run.halt-cleared {why: 'resume'}`, and the
 *       halted phase boards while its sibling's lane is still live.
 */

import './state-sandbox.ts';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { readBootPrompt, setEngineRetryBackoff, type EngineResult } from '../server/engine.ts';
import { Runner } from '../server/runner/runner.ts';
import { ENGINE_BUSY_MAX_WAITS } from '../server/runner/runner-core.ts';
import type { SpawnFn, SpawnOutcome } from '../server/runner/spawn.ts';
import type { RunState } from '../server/runner/state.ts';
import { stubRepo, VALIDATE_OK_SH } from './fixtures/repo.ts';

const { Service } = await import('../server/service.ts');

let restoreRetry = 0;
before(() => { restoreRetry = setEngineRetryBackoff(1); });
after(() => { setEngineRetryBackoff(restoreRetry); });

type Repo = { root: string; scripts: string; state: string; markDone: (phase: number) => void; cleanup: () => void };

/**
 * A plan of `phases` independent phases. Phase 1's `--boot-prompt` dies (exit
 * 139) while `boot-deaths` is above zero — each death spends one, and the
 * engine wrapper tries a dead read twice — saying `stderr` on the way; while
 * `boot-broken` exists it ANSWERS with the engine's own error — once phase 2's
 * session has started (`two-started`). Every boot read and every claim and
 * release is written to `calls`.
 */
function stubbedPlan(phases: number, deaths: number, stderr = ''): Repo {
  const list = Array.from({ length: phases }, (_, i) => i + 1).join(' ');
  return stubRepo({
    prefix: 'pc-boot-unreadable-',
    state: { 'boot-deaths': String(deaths), calls: '' },
    scripts: ({ state: stub }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${stub}"; mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    d=""; r=""
    for p in ${list}; do if grep -qx "$p" "$S/done"; then d="$d,$p"; else r="$r,$p"; fi; done
    echo "done: \${d#,}"; echo "ready: \${r#,}"; echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-history) exit 0 ;;
  --boot-prompt)
    if [ "$arg" = 1 ]; then
      if [ -f "$S/boot-broken" ]; then
        # Answer only once the sibling's session runs, so the halt finds a live lane.
        i=0; while [ ! -f "$S/two-started" ] && [ $i -lt 500 ]; do sleep 0.01; i=$((i + 1)); done
        echo "boot 1 error" >> "$S/calls"; echo "ERROR: phase 1's section is missing" >&2; exit 1
      fi
      n=$(cat "$S/boot-deaths" 2>/dev/null || echo 0)
      if [ "$n" -gt 0 ]; then
        echo $((n - 1)) > "$S/boot-deaths"; echo "boot 1 died" >> "$S/calls"
        ${stderr ? `echo "${stderr}" >&2` : ':'}
        exit 139
      fi
    fi
    echo "boot $arg ok" >> "$S/calls"
    echo "BOOT phase $arg" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`,
      'phase-lock.sh': `#!/usr/bin/env bash
case "\${2:-}" in
  claim|release) echo "\${2} \${3:-}" >> "${stub}/calls" ;;
  status) echo "phase \${3:-?}: free" ;;
esac
exit 0
`,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
}

function ok(sessionId: string): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId, costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 10, argv: [], injected: 0,
  };
}

type Frame = {
  event: string; data: Record<string, unknown>;
  one?: { status: string; engineWait: boolean; heldMail: boolean };
  run?: { status: string; wait: string | null };
};

function harness(r: Repo, spawn: SpawnFn, extra: Record<string, unknown> = {}) {
  const frames: Frame[] = [];
  let instance: Runner;
  instance = new Runner({
    scriptsDir: r.scripts, spawn, verificationText: () => '`true`',
    engineBusyBackoffMs: [5, 5, 400],
    messaging: { deliverBoot: deliverOnce('MAIL-FOR-ONE') },
    ...extra,
    onEvent: (event: string, data: unknown) => {
      const state = instance?.current?.() as RunState | null | undefined;
      const one = state?.phases?.['1'];
      if (process.env.BP_DEBUG && event === 'run:journal') {
        const d = data as { event: string; phase?: number; data?: unknown };
        console.log('J', d.phase ?? '-', d.event, JSON.stringify(d.data ?? {}).slice(0, 400));
      }
      frames.push({
        event, data: data as Record<string, unknown>,
        ...(one ? { one: { status: one.status, engineWait: Boolean(one.engineWait), heldMail: Boolean(one.heldBootMail) } } : {}),
        ...(state ? { run: { status: state.status, wait: state.waitReason ?? null } } : {}),
      });
    },
  } as never);
  return { instance, frames };
}

/** The mailbox: phase 1 has one message, marked delivered the moment a boarding claims it. */
function deliverOnce(text: string) {
  let delivered = false;
  return (_slug: string, phase: number) => {
    if (phase !== 1 || delivered) return null;
    delivered = true;
    return text;
  };
}

const journalled = (frames: Frame[], name: string) => frames.filter((f) => f.event === 'run:journal' && f.data.event === name);
const dataOf = (frame: Frame) => (frame.data.data ?? {}) as Record<string, unknown>;
const phaseOf = (frame: Frame) => frame.data.phase as number | undefined;
const callsOf = (r: Repo) => readFileSync(join(r.state, 'calls'), 'utf8').split('\n').filter(Boolean);
const phaseIn = (prompt: string) => Number(/BOOT phase (\d+)/.exec(prompt)?.[1] ?? NaN);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, check: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

test('BP-1: three unreadable reads hold the lock, then the PHASE waits on the engine — no halt, a sibling boards, and it boards first after, with the mail it had claimed', async () => {
  const r = stubbedPlan(3, 6); // three reads, each tried twice by the wrapper
  try {
    const prompts = new Map<number, string>();
    const order: number[] = [];
    const h = harness(r, async (request) => {
      const phase = phaseIn(request.prompt);
      order.push(phase);
      prompts.set(phase, request.prompt);
      // The sibling holds the one lane past phase 1's engine wait.
      if (phase === 2) await sleep(600);
      r.markDone(phase);
      return ok(`sess-${phase}`);
    });
    await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going' } as never);
    await h.instance.wait();
    const state = h.instance.current() as RunState;

    // Two re-reads in place, on the series' first two steps.
    const retries = journalled(h.frames, 'phase.boot-prompt-retry');
    assert.deepEqual(retries.map((f) => [phaseOf(f), dataOf(f).read, dataOf(f).why, dataOf(f).code]),
      [[1, 1, 'crash-exit', 139], [1, 2, 'crash-exit', 139]]);
    assert.match(String(dataOf(retries[0]!).error), /--boot-prompt died with exit 139, twice/);

    // …holding the provisional lock: claimed before the first read, given back after the third.
    const calls = callsOf(r);
    const claim = calls.indexOf('claim 1');
    const released = calls.indexOf('release 1');
    assert.ok(claim >= 0 && released > claim, `the lock was claimed, then released: ${calls.join(' | ')}`);
    assert.deepEqual(calls.slice(claim + 1, released).filter((c) => c.startsWith('boot 1')),
      Array(6).fill('boot 1 died'), 'all three reads (six attempts) ran under the lock');

    // Then the phase waits — not the run.
    const unread = journalled(h.frames, 'phase.boot-prompt-unreadable');
    assert.equal(unread.length, 1);
    const said = dataOf(unread[0]!);
    assert.deepEqual([said.reads, said.waits, said.delayMs, said.why, said.code, said.heldMail],
      [3, 1, 400, 'crash-exit', 139, true], 'the series\' NEXT step (400 here, 60 s live), the mail held');
    assert.equal(typeof said.queueSince, 'string', 'the queue age is kept');
    assert.deepEqual(unread[0]!.one, { status: 'waiting', engineWait: true, heldMail: true });
    assert.deepEqual(journalled(h.frames, 'run.halt'), [], 'the machine\'s load halts nothing');

    // The sibling boarded meanwhile; phase 1 boarded first once the engine answered.
    assert.deepEqual(order, [2, 1, 3]);
    assert.match(prompts.get(1)!, /MAIL-FOR-ONE/, 'the mail the failed boarding claimed reaches the session');
    assert.ok(![2, 3].some((p) => prompts.get(p)!.includes('MAIL-FOR-ONE')));
    const resumed = journalled(h.frames, 'phase.wait-resume').filter((f) => phaseOf(f) === 1);
    assert.deepEqual(resumed.map((f) => dataOf(f).cause), ['engine-busy'], 'an engine wait is not a declared wait\'s resume');

    for (const p of [1, 2, 3]) assert.equal(state.phases[String(p)]?.status, 'done');
    assert.equal(state.phases['1']?.engineWait, undefined);
    assert.equal(state.phases['1']?.heldBootMail, undefined);
  } finally { r.cleanup(); }
});

test('BP-2: a dead read\'s stderr is never the prompt, and readBootPrompt tells unreadable, error and prompt apart', async () => {
  const r = stubbedPlan(1, 2, 'Segmentation fault: 11'); // one read: two dying attempts, saying it
  try {
    const prompts: string[] = [];
    const h = harness(r, async (request) => { prompts.push(request.prompt); r.markDone(1); return ok('sess-1'); },
      { engineBusyBackoffMs: [5, 5, 5] });
    await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await h.instance.wait();
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /BOOT phase 1/, 'the session got the prompt the engine composed');
    assert.doesNotMatch(prompts[0]!, /Segmentation fault/, 'never the words a dying bash left on stderr');
    assert.equal(journalled(h.frames, 'phase.boot-prompt-retry').length, 1, 'one re-read was enough');
    assert.deepEqual(journalled(h.frames, 'run.halt'), []);
  } finally { r.cleanup(); }

  const of = (result: Partial<EngineResult>) => readBootPrompt({ code: 0, stdout: '', stderr: '', ms: 5, timedOut: false, ...result });
  const died = of({ code: 139, stderr: 'Segmentation fault: 11' });
  assert.equal(died.kind, 'unreadable');
  assert.equal(died.kind === 'unreadable' && died.unreadable.why, 'crash-exit');
  const silent = of({ code: 0, stdout: ' \n' });
  assert.equal(silent.kind === 'unreadable' && silent.unreadable.why, 'no-answer', 'nothing said is no prompt');
  assert.deepEqual(of({ code: 1, stderr: "ERROR: phase 9 is not in the graph\nmore\n" }),
    { kind: 'error', error: 'phase 9 is not in the graph' }, 'the engine\'s own words, its first line');
  assert.deepEqual(of({ code: 0, stdout: 'BOOT\n\n', stderr: 'a warning' }), { kind: 'ok', prompt: 'BOOT' },
    'stdout alone is the prompt');
});

test('BP-3: a run alone on such a phase waits in the loop on engine-busy and drives on; ENGINE_BUSY_MAX_WAITS waits in a row halt plan-unreadable', async () => {
  {
    const r = stubbedPlan(1, 6);
    try {
      const h = harness(r, async () => { r.markDone(1); return ok('sess-1'); }, { engineBusyBackoffMs: [5, 5, 100] });
      await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
      await h.instance.wait();
      const state = h.instance.current() as RunState;
      assert.equal(state.phases['1']?.status, 'done', 'the run outlived the wait and boarded the phase');
      const at = h.frames.findIndex((f) => f.event === 'run:journal' && f.data.event === 'phase.boot-prompt-unreadable');
      assert.ok(at >= 0);
      assert.ok(h.frames.slice(at).some((f) => f.run?.status === 'waiting' && f.run.wait === 'engine-busy'),
        'the run read waiting on engine-busy in the meantime');
      assert.deepEqual(journalled(h.frames, 'run.halt'), []);
      assert.equal(journalled(h.frames, 'run.start').length, 1, 'one loop, never ended and relaunched');
    } finally { r.cleanup(); }
  }
  {
    const r = stubbedPlan(1, 10_000);
    try {
      const h = harness(r, async () => { r.markDone(1); return ok('sess-1'); }, { engineBusyBackoffMs: [1, 1, 1] });
      await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
      await h.instance.wait();
      const state = h.instance.current() as RunState;
      const waits = journalled(h.frames, 'phase.boot-prompt-unreadable').map((f) => dataOf(f).waits);
      assert.deepEqual(waits, Array.from({ length: ENGINE_BUSY_MAX_WAITS }, (_, i) => i + 1));
      assert.equal(state.halt?.kind, 'plan-unreadable');
      assert.match(String(state.halt?.reason), new RegExp(`for phase 1 ${(ENGINE_BUSY_MAX_WAITS + 1) * 3} times in a row — no read answered, which says nothing about the plan: .*--boot-prompt died with exit 139`));
      assert.equal(state.phases['1']?.engineWait, undefined);
    } finally { r.cleanup(); }
  }
});

test('BP-4: resume on a run halting on plan-unreadable answers 409 naming the read, then 200 halt-lifted with run.halt-cleared {why: resume}, and the phase boards', async () => {
  const r = stubbedPlan(2, 0);
  writeFileSync(join(r.state, 'boot-broken'), '');
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, scriptsDir: r.scripts, logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  let letTwoFinish: () => void = () => {};
  const twoHolds = new Promise<void>((resolve) => { letTwoFinish = resolve; });
  try {
    const spawned: number[] = [];
    const h = harness(r, async (request) => {
      const phase = phaseIn(request.prompt);
      spawned.push(phase);
      if (phase === 2) {
        writeFileSync(join(r.state, 'two-started'), '');
        await twoHolds;
      }
      r.markDone(phase);
      return ok(`sess-${phase}`);
    }, { maxParallel: 2 });
    (svc as unknown as { runners: Map<string, Runner> }).runners.set('demo', h.instance);
    await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going' } as never);
    const live = () => h.instance.current() as RunState;
    await until('the halt', () => live()?.status === 'halting' && live()?.halt?.kind === 'plan-unreadable');
    assert.match(String(live().halt?.reason), /could not compose the boot prompt for phase 1: phase 1's section is missing/);

    const actor = { by: 'ana', via: 'api', origin: 'local', remoteUser: null, door: 'operator' } as never;
    const refused = await svc.resumeRun('demo', actor);
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.status, 409);
    assert.match(String(!refused.ok && refused.error), /the engine still cannot read the plan: phase 1's section is missing/);
    assert.equal(live().halt?.kind, 'plan-unreadable', 'the halt stands');

    rmSync(join(r.state, 'boot-broken'));
    const lifted = await svc.resumeRun('demo', actor);
    assert.equal(lifted.ok, true, JSON.stringify(lifted));
    assert.deepEqual(lifted.ok && lifted.resumed, { runId: live().id, from: 'halting', act: 'halt-lifted' });
    const cleared = journalled(h.frames, 'run.halt-cleared');
    assert.deepEqual(cleared.map((f) => [dataOf(f).kind, dataOf(f).why, dataOf(f).phase]), [['plan-unreadable', 'resume', 1]]);
    assert.equal(live().halt, null);

    // The drain drives again: phase 1 boards beside the sibling's live lane.
    await until('phase 1 to board', () => spawned.includes(1));
    letTwoFinish();
    await h.instance.wait();
    assert.equal(live().phases['1']?.status, 'done');
    assert.equal(live().phases['2']?.status, 'done');
    assert.equal(live().halt, null);
  } finally {
    letTwoFinish();
    (svc as unknown as { close?: () => void }).close?.();
    r.cleanup();
  }
});

