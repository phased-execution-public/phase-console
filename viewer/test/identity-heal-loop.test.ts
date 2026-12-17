/**
 * An identity park is a person's (steady-console phase 5, N-1 #579, N-36 #613).
 *
 * Seen on the hub, 2026-12-06 05:39–09:25Z: `fleet-zero-2026-12` P14 halted 151
 * times. The machine login changed identity, the run parked for a person's
 * choice (`identity-changed`, a press-only halt) — and the convergence loop
 * handed the park to the healer, which classified P14 `never-started`, climbed
 * `reboard-fresh` through the retry vehicle, and `retryPhase` nulled the halt
 * and started the run again. The run boarded, met the same login, parked again;
 * the rung settled `withdrawn` (no attempt began), so it was climbable again,
 * and the next pass a minute later did it all over.
 *
 * The press-only rule is held in four places, each with its own sentence:
 *   HL-1  the planner skips a press-only halt — the heal hand-off is never reached
 *   HL-2  the healer refuses it before it classifies (`run.heal-refused`, once per halt)
 *   HL-3  `retryPhase` refuses an automatic actor and leaves the halt standing
 *   HL-4  `Runner.start` refuses every door that is not a person's press
 *   HL-5  Recover & continue on an identity park answers its errand, starting nothing
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FREE_LOCK_SH, stubRepo, VALIDATE_OK_SH } from './fixtures/repo.ts';

const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { Runner } = await import('../server/runner/runner.ts');
const { loadRun, newRun, phaseRecord, saveRun } = await import('../server/runner/state.ts');
const { journalFile } = await import('../server/runner/run-paths.ts');
const { doorActor, pressActor } = await import('../server/actor.ts');
type RunState = import('../server/runner/state.ts').RunState;
type SpawnFn = import('../server/runner/spawn.ts').SpawnFn;
type RunIdentity = import('../server/accounts/index.ts').RunIdentity;
type ConvergeReport = import('../server/converge.ts').ConvergeReport;
type ConvergeTrigger = import('../server/converge.ts').ConvergeTrigger;

const BOUND: RunIdentity = { account: 'default', key: 'k-info', email: 'info@example.com', org: 'The Market' };
const CHANGED: RunIdentity = { account: 'default', key: 'k-mobin', email: 'mobin@example.com', org: 'The Market' };

const PLAN = `---
slug: alpha
created: 2026-12-06
status: active
phases: 2
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | schema | — | — | app | it works |
| 2 | cart api | 1 | — | app | it still works |

## Phases

### Phase 1 — schema
- **Size:** S
- **Verification:** \`true\`

### Phase 2 — cart api
- **Size:** S
- **Verification:** \`true\`
`;

/** A plan whose phase 1 is done and whose phase 2 reads `ready` — committed, as a run's root is. */
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'pc-heal-loop-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', 'alpha'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
  writeFileSync(join(root, 'docs', 'handoffs', 'alpha', 'phase-01-schema.md'),
    '---\nplan: docs/plans/alpha.md\nphase: 1\ntitle: schema\nstatus: complete\n---\n# Phase 1 — schema\n', 'utf8');
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  execFileSync('git', ['init', '-q'], { cwd: root, env });
  execFileSync('git', ['add', '-A'], { cwd: root, env });
  execFileSync('git', ['commit', '-qm', 'seed'], { cwd: root, env });
  return root;
}

type Inner = {
  accounts: Record<string, unknown>;
  startRun: (slug: string, options: Record<string, unknown>) => Promise<RunState>;
  liveRunner: (slug: string) => { wait: () => Promise<void> } | null;
  identityChanged: (accountId: string, now: RunIdentity) => number;
  retryPhase: (slug: string, phase: number, override: undefined, actor: Record<string, unknown>) => Promise<RunState | null>;
  recoverPlan: (slug: string, actor: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

/**
 * A real console over the plan, the machine login answering `who` — every
 * launch it makes is awaited by `quiesce`, so a pass's fire-and-forget vehicle
 * has finished (and parked again, on the base) before the next pass reads.
 */
function service(root: string, who: () => RunIdentity) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAccounts: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  const announced: { category: string; title: string }[] = [];
  svc.push.announce = ((category: string, message: { title: string }) => {
    announced.push({ category, title: message.title });
    return null;
  }) as never;
  assert.equal(svc.open(root).ok, true);
  const inner = svc as unknown as Inner;
  const real = inner.accounts;
  inner.accounts = Object.assign(Object.create(Object.getPrototypeOf(real)), real, { identityOf: () => who() });
  const launches: Promise<unknown>[] = [];
  const start = inner.startRun.bind(svc);
  inner.startRun = (slug, options) => {
    const started = start(slug, options);
    launches.push(started.catch(() => null));
    return started;
  };
  const quiesce = async (): Promise<void> => {
    for (let round = 0; round < 50; round += 1) {
      await Promise.all(launches.splice(0));
      const live = inner.liveRunner('alpha');
      if (live) { await live.wait(); continue; }
      // A vehicle is fired without being awaited: give it a turn to reach `startRun`.
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (!launches.length && !inner.liveRunner('alpha')) return;
    }
  };
  return { svc, inner, announced, quiesce, restore: () => { inner.accounts = real; } };
}

const journal = (root: string, runId: string) => {
  const file = journalFile(root, 'alpha', runId);
  return existsSync(file)
    ? readFileSync(file, 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; phase?: number; data?: Record<string, unknown> })
    : [];
};

/** The run as the hub's was before the change: bound to info@ on `default`, P1 done, P2 never started. */
function boundRun(root: string, over: (state: RunState) => void = () => {}): RunState {
  const state = newRun({ slug: 'alpha', root, autoRecover: true });
  state.status = 'paused';
  state.stoppedBy = 'system';
  state.identity = { ...BOUND, at: '2026-12-06T05:30:00.000Z' };
  state.phases['1'] = { ...phaseRecord(state, 1), status: 'done' } as never;
  // The boarding that met the change made P2's record before it parked: pending, never started.
  phaseRecord(state, 2);
  over(state);
  saveRun(state);
  return state;
}

/* ------------------------------------------------------------------ *
 * The replay
 * ------------------------------------------------------------------ */

test('N-1 replay: an identity park meets 30 converge passes a minute apart — no start, no rung, no errand of the healer\'s; the park\'s one errand and one push stand', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const root = scratch();
  let who = BOUND;
  const { svc, inner, announced, quiesce, restore } = service(root, () => who);
  try {
    await svc.bootSettled;
    const run = boundRun(root);
    // The login changes; the service parks the stored run (no loop drives it).
    who = CHANGED;
    assert.equal(inner.identityChanged('default', CHANGED), 1, 'the park');
    const parked = loadRun(root, 'alpha', run.id, null)!;
    assert.equal(parked.status, 'halted');
    assert.equal(parked.halt?.kind, 'identity-changed');
    assert.equal(parked.halt?.phase, undefined, 'no phase on the halt');
    assert.ok(parked.errand, 'the park\'s errand stands');
    const baseline = journal(root, run.id).length;

    let latch: string | null = null;
    const reports: (ConvergeReport | null)[] = [];
    for (let pass = 0; pass < 30; pass += 1) {
      t.mock.timers.tick(60_000);
      const trigger: ConvergeTrigger = pass % 2 === 0 ? 'timer' : 'halt';
      const report = await svc.convergeNow('alpha', trigger, latch);
      reports.push(report);
      // The scheduler's own latch rule (`ConvergeScheduler.fire`).
      if (report?.noop) latch = report.noop;
      else if (report?.launched) latch = null;
      await quiesce();
    }

    const lines = journal(root, run.id).slice(baseline);
    const count = (event: string) => lines.filter((line) => line.event === event).length;
    assert.equal(count('run.start'), 0, `nothing relaunched the park (${count('run.start')} run.start — the hub's 151 halts)`);
    assert.equal(count('phase.rung'), 0, 'no rung climbed on a person\'s park');
    assert.equal(count('phase.errand'), 0, 'the healer adds no errand of its own — the halt\'s ask is the one');
    assert.equal(count('run.relaunch-refused'), 0, 'nothing even tried to start it');
    const refused = lines.filter((line) => line.event === 'run.heal-refused');
    assert.equal(refused.length, 1, `the healer said why once per halt (${refused.length})`);
    assert.equal(refused[0].data?.kind, 'identity-changed');
    assert.equal(refused[0].data?.why, 'press-only');
    assert.equal(journal(root, run.id).filter((line) => line.event === 'run.errand').length, 1, 'one errand — the park\'s');
    assert.equal(announced.length, 1, `one push — the park's (${announced.map((a) => a.title).join(' | ')})`);
    const after = loadRun(root, 'alpha', run.id, null)!;
    assert.equal(after.status, 'halted');
    assert.equal(after.halt?.kind, 'identity-changed');
    assert.equal(after.halt?.at, parked.halt?.at, 'the same halt, never re-written');
    assert.equal(after.identity?.key, BOUND.key, 'still bound to the identity it started on');
    assert.ok(reports.every((report) => !report?.launched), 'no pass launched anything');
  } finally {
    restore();
    await svc.close();
    rmSync(root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ *
 * HL-3 — the verb refuses an automatic actor, the halt untouched
 * ------------------------------------------------------------------ */

const PERSON = { by: 'operator', via: 'api', origin: '127.0.0.1', remoteUser: null } as const;
/** The three automatic doors the healer, a watch landing and the MCP clock press `retryPhase` through. */
const AUTOMATIC = [
  doorActor('converge-heal', { by: 'heal', via: 'timer', origin: 'converge:timer', trigger: 'never-started', guard: 'ladder:reboard-fresh', counter: 'ladderPerPhaseRungs:1/3' }),
  doorActor('watch-landed', { by: 'watch', via: 'event', origin: 'watch-clock', trigger: 'landed:gh-run:1', guard: 'autoContinueRecovery', counter: 'watchResumes:1' }),
  doorActor('mcp-require-timeout', { by: 'console', via: 'event', origin: 'mcp-health-clock', trigger: 'healed:srv', guard: 'parked-on-require', counter: 'one per park' }),
];

test('HL-3: on an identity park, retryPhase refuses the healer\'s, a watch landing\'s and the MCP clock\'s retry — naming the kind — and the halt stands as it was', async () => {
  const root = scratch();
  let who = BOUND;
  const { svc, inner, restore } = service(root, () => who);
  try {
    await svc.bootSettled;
    const run = boundRun(root);
    who = CHANGED;
    inner.identityChanged('default', CHANGED);
    const parked = loadRun(root, 'alpha', run.id, null)!;
    const starts: unknown[] = [];
    inner.startRun = async (_slug, options) => { starts.push(options); return parked; };
    for (const actor of AUTOMATIC) {
      await assert.rejects(() => inner.retryPhase('alpha', 2, undefined, actor as never),
        /identity-changed halt is lifted by a person's press/, `${actor.door} is refused`);
    }
    const after = loadRun(root, 'alpha', run.id, null)!;
    assert.deepEqual(after.halt, parked.halt, 'the halt is untouched');
    assert.equal(after.phases['2']?.status, parked.phases['2']?.status, 'the record is untouched');
    assert.deepEqual(starts, [], 'nothing was started');
  } finally {
    restore();
    await svc.close();
    rmSync(root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ *
 * HL-4 — the start refuses every door that is not a person's press
 * ------------------------------------------------------------------ */

function stubbedPlan() {
  return stubRepo({
    prefix: 'pc-heal-loop-runner-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
set -u
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    d=""; r=""; w=""; found=0
    for p in 1 2; do
      if grep -qx "$p" "$S/done" 2>/dev/null; then d="$d$p,"
      elif [ "$found" -eq 0 ]; then r="$r$p,"; found=1
      else w="$w$p,"; fi
    done
    echo "done: \${d%,}"; echo "in-progress: "; echo "stuck: "
    echo "ready: \${r%,}"; echo "waiting: \${w%,}"
    ;;
  --gate-status) echo "clear (no gate)" ;;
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

test('HL-4: Runner.start on an identity park refuses every door that is not a person\'s press — run.relaunch-refused {reason, door}, nothing started — and a press starts it', async () => {
  const r = stubbedPlan();
  try {
    const spawned: number[] = [];
    const spawn: SpawnFn = async (request) => {
      const phase = Number(/BOOT phase (\d+)/.exec(request.prompt)?.[1]);
      spawned.push(phase);
      r.markDone(phase);
      return {
        signal: { subtype: 'success', code: 0, text: '' }, sessionId: `sess-${phase}`, costUsd: 0.01, turns: 2,
        resultText: 'done', durationMs: 5, argv: ['-p', '<prompt>'],
      } as never;
    };
    const stored = newRun({ slug: 'demo', root: r.root });
    stored.status = 'halted';
    stored.stoppedBy = 'system';
    stored.identity = { ...BOUND, at: '2026-12-06T05:30:00.000Z' };
    stored.halt = { at: '2026-12-06T05:39:00.000Z', reason: 'the machine login changed identity', kind: 'identity-changed' };
    saveRun(stored);
    const doors = [
      ...AUTOMATIC,
      doorActor('converge-relaunch', { by: 'converge', via: 'timer', origin: 'converge:timer', trigger: 'test', guard: 'automaticResumeGate', counter: 'MAX_BOOT_RESUMES:1/3' }),
      doorActor('wait-clock', { by: 'console', via: 'timer', origin: 'resumeOverdueWait:timer', trigger: 'overdue', guard: 'waitClockVerdict', counter: 'one per wait clock' }),
      doorActor('supervisor', { by: 'supervisor', via: 'supervisor', origin: 'supervisor', trigger: 'stale-credential', guard: 'policy', counter: 'one' }),
    ];
    for (const actor of doors) {
      const instance = new Runner({ scriptsDir: r.scripts, spawn, verificationText: () => '`true`', identityOf: () => CHANGED });
      const back = await instance.start({ slug: 'demo', root: r.root, resumeRunId: stored.id, autonomy: 'keep-going', actor: actor as never });
      await instance.wait();
      assert.equal(back.status, 'halted', `${actor.door}: the state comes back untouched`);
      assert.equal(back.halt?.kind, 'identity-changed');
      assert.equal(instance.current(), null, `${actor.door}: the runner drives nothing`);
    }
    const lines = readFileSync(journalFile(r.root, 'demo', stored.id), 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; data: Record<string, unknown> });
    const refused = lines.filter((line) => line.event === 'run.relaunch-refused');
    assert.deepEqual(refused.map((line) => line.data.door), doors.map((actor) => actor.door), 'one refusal per door, naming it');
    assert.ok(refused.every((line) => line.data.reason === 'identity-changed'), 'each names the halt kind');
    assert.equal(lines.filter((line) => line.event === 'run.start').length, 0, 'no run.start');
    assert.deepEqual(spawned, [], 'nothing boarded');

    // A person's press opens it — here on the login the run started on, so it boards and finishes.
    const pressed = new Runner({ scriptsDir: r.scripts, spawn, verificationText: () => '`true`', identityOf: () => BOUND });
    await pressed.start({ slug: 'demo', root: r.root, resumeRunId: stored.id, autonomy: 'keep-going', actor: pressActor(PERSON as never) });
    await pressed.wait();
    const after = readFileSync(journalFile(r.root, 'demo', stored.id), 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; data: Record<string, unknown> });
    assert.equal(after.filter((line) => line.event === 'run.start').length, 1, 'the press starts it');
    assert.deepEqual(spawned, [1, 2]);
    assert.equal(pressed.current()?.status, 'finished');
  } finally { r.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * HL-5 — Recover & continue answers the park's errand
 * ------------------------------------------------------------------ */

test('HL-5: Recover & continue on an identity park answers `errand` with the park\'s two choices and starts nothing', async () => {
  const root = scratch();
  let who = BOUND;
  const { svc, inner, restore } = service(root, () => who);
  try {
    await svc.bootSettled;
    const run = boundRun(root);
    who = CHANGED;
    inner.identityChanged('default', CHANGED);
    const starts: unknown[] = [];
    inner.startRun = async (_slug, options) => { starts.push(options); return loadRun(root, 'alpha', run.id, null)!; };
    const answer = await inner.recoverPlan('alpha', pressActor(PERSON as never) as never) as {
      outcome: string; detail: string; errand?: { identity?: { was: string; now: string }; how: string };
    };
    assert.equal(answer.outcome, 'errand');
    assert.ok(answer.errand?.identity, 'the park\'s errand, with both identities');
    assert.match(answer.errand!.identity!.was, /info@example\.com/);
    assert.match(answer.errand!.identity!.now, /mobin@example\.com/);
    assert.match(answer.detail, /continue on the new login/);
    assert.match(answer.detail, /move the run to the profile of the identity it started on/);
    assert.deepEqual(starts, [], 'nothing was started');
    const after = loadRun(root, 'alpha', run.id, null)!;
    assert.equal(after.halt?.kind, 'identity-changed', 'the park stands');
  } finally {
    restore();
    await svc.close();
    rmSync(root, { recursive: true, force: true });
  }
});
