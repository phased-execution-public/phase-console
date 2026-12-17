/**
 * A gate read the engine could not answer is not a gate (#508, steady-console phase 3).
 *
 * The incident (2026-12-04, hub, run `8956bbb65f8c`): Homebrew's bash died
 * under the console's `--gate-status` read (exit 139, not a byte said, #509),
 * `readGateStatus` turned the empty text into `{clear: false, kind: 'none'}`,
 * `runPhase` stored it and parked the phase `gated` — "gate not clear: none" —
 * on a plan that declares no gate at all. The re-read loop read only phases
 * the board lists `ready`, so a resumed (`in-progress`) phase was never read
 * again, and the run parked `nothing-ready` six seconds later.
 *
 * GU-1: a `--gate-status` read that dies with exit 139 twice leaves a `pending`
 *       phase `pending` — no `phase.gated`, no `{kind: 'none'}` stored —
 *       journals `phase.gate-unreadable` with the exit, halts nothing, and the
 *       phase boards once its gate reads clear.
 * GU-2: converge's gate verdicts skip an unreadable read (no `none`).
 * GU-3: `GET /api/plans/<slug>/gate/<N>` (`Service.gateStatus`) answers kind
 *       `unreadable` with its words; `readGateStatus` never answers `none`, and
 *       an empty exit 0 is not CLEAR.
 * GU-4: a phase held on `GATE_HELD_NOTE` while the board lists it
 *       `in-progress` is read again and released when its gate reads clear.
 * GU-5: a phase that boards carries no gate of kind `none`, no
 *       `gate not clear:` note, and its run no `nothing-ready` halt.
 * GU-6: the inbox keeps the gate answer it had over an unreadable re-read.
 */

import './state-sandbox.ts';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readGateStatus, setEngineRetryBackoff, type EngineResult, type GateStatus } from '../server/engine.ts';
import { Runner } from '../server/runner/runner.ts';
import type { SpawnFn, SpawnOutcome } from '../server/runner/spawn.ts';
import { newRun, phaseRecord, saveRun, type RunState } from '../server/runner/state.ts';
import { GATE_HELD_NOTE } from '../server/runner/runner-loop.ts';
import { stubRepo, FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';

const { Service } = await import('../server/service.ts');

let restoreRetry = 0;
before(() => { restoreRetry = setEngineRetryBackoff(1); });
after(() => { setEngineRetryBackoff(restoreRetry); });

type Repo = { root: string; scripts: string; state: string; markDone: (phase: number) => void; cleanup: () => void };

/**
 * A plan whose `--gate-status` dies (exit 139, no output) while `gate-deaths`
 * is above zero — each death spends one — and then reads clear. `board` is the
 * bucket phase 1 reads until it is done.
 */
function stubbedPlan(deaths: number, board: 'ready' | 'in-progress' = 'ready'): Repo {
  return stubRepo({
    prefix: 'pc-gate-unreadable-',
    state: { 'gate-deaths': String(deaths) },
    scripts: ({ state: stub }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${stub}"; mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done"; then echo "done: 1"; echo "ready: "; echo "in-progress: ";
    elif [ "${board}" = in-progress ]; then echo "done: "; echo "ready: "; echo "in-progress: 1";
    else echo "done: "; echo "ready: 1"; echo "in-progress: "; fi
    echo "stuck: "; echo "waiting: " ;;
  --gate-status)
    n=$(cat "$S/gate-deaths" 2>/dev/null || echo 0)
    if [ "$n" -gt 0 ]; then echo $((n - 1)) > "$S/gate-deaths"; exit 139; fi
    echo "clear (no gate)" ;;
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
}

function ok(sessionId: string): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId, costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 10, argv: [], injected: 0,
  };
}

type Frame = { event: string; data: Record<string, unknown>; record?: { status: string; gate: unknown; note: unknown }; halt?: unknown };

function harness(r: Repo, spawn: SpawnFn) {
  const frames: Frame[] = [];
  let instance: Runner;
  instance = new Runner({
    scriptsDir: r.scripts, spawn, verificationText: () => '`true`',
    engineBusyBackoffMs: [5, 5, 5], gateRereadMs: 60,
    onEvent: (event: string, data: unknown) => {
      // The record as it stood when the line was written — what a reader of
      // `/api/runs` would have seen at that instant.
      const state = instance?.current?.() as RunState | null | undefined;
      const one = state?.phases?.['1'];
      frames.push({
        event, data: data as Record<string, unknown>,
        ...(one ? { record: { status: one.status, gate: one.gate ? { ...one.gate } : null, note: one.note ?? null } } : {}),
        ...(state ? { halt: state.halt ?? null } : {}),
      });
    },
  } as never);
  return { instance, frames };
}

const journalled = (frames: Frame[], name: string) => frames.filter((f) => f.event === 'run:journal' && f.data.event === name);
const dataOf = (frame: Frame) => (frame.data.data ?? {}) as Record<string, unknown>;

/** What `run()` makes of the #509 death: exit 139 and nothing said. */
const DIED: EngineResult = { code: 139, stdout: '', stderr: '', ms: 40, timedOut: false };

test('GU-1: a gate read that dies twice leaves a pending phase pending — phase.gate-unreadable with the exit, no gated, no halt — and the phase boards once its gate reads clear', async () => {
  const r = stubbedPlan(4); // two reads, each tried twice by the wrapper
  try {
    const sessions: string[] = [];
    const h = harness(r, async () => { sessions.push('session'); r.markDone(1); return ok('sess-1'); });
    await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await h.instance.wait();
    const state = h.instance.current() as RunState;

    assert.deepEqual(journalled(h.frames, 'phase.gated'), [], 'a read nobody answered never parks a phase gated');
    const unread = journalled(h.frames, 'phase.gate-unreadable');
    assert.equal(unread.length, 1, 'one phase.gate-unreadable after the second dead read');
    const said = dataOf(unread[0]!);
    assert.deepEqual([said.reads, said.why, said.code], [2, 'crash-exit', 139]);
    assert.match(String(said.error), /--gate-status died with exit 139, twice/);
    assert.equal(unread[0]!.record?.status, 'pending', 'the record stays as it was');
    assert.equal(unread[0]!.record?.gate, null, 'and no verdict is stored on it');
    assert.ok(!h.frames.some((f) => (f.record?.gate as GateStatus | null)?.kind === 'none'), 'no gate of kind none, ever');
    assert.deepEqual(journalled(h.frames, 'run.halt'), [], 'nothing halts');
    assert.equal(sessions.length, 1, 'the phase boarded once its gate read clear');
    assert.equal(state.phases['1']?.status, 'done');
    assert.equal((state.phases['1']?.gate as GateStatus | undefined)?.clear, true);
  } finally { r.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * The service's readers: converge, the gate endpoint, the inbox
 * ------------------------------------------------------------------ */

const PLAN = `---
slug: alpha
status: active
phases: 2
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | base | — | — | r | x |
| 2 | later | 1 | — | r | x |

### Phase 1 — base
- **Size:** S

### Phase 2 — later *(GATED)*
- **Gate-check:** date 2099-01-01
- **Size:** S
`;

/** A Service over a plan whose `--gate-status` read dies while `gate-deaths` is above zero. */
function serviceOver(deaths: number) {
  const root = mkdtempSync(join(tmpdir(), 'pc-gate-unreadable-svc-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(root, 'gate-deaths'), String(deaths));
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/usr/bin/env bash
mode="\${2:-}"
case "$mode" in
  --gate-status)
    n=$(cat "${root}/gate-deaths" 2>/dev/null || echo 0)
    if [ "$n" -gt 0 ]; then echo $((n - 1)) > "${root}/gate-deaths"; exit 139; fi
    echo "date: waiting until 2099-01-01"; exit 1 ;;
  --memory-block) echo "done: "; echo "ready: 1"; echo "in-progress: "; echo "stuck: "; echo "waiting: 2" ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(scripts, 'validate.sh'), VALIDATE_OK_SH, { mode: 0o755 });
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true,
    scriptsDir: scripts, logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  return { svc, root, cleanup: () => { svc.close?.(); rmSync(root, { recursive: true, force: true }); } };
}

test('GU-2: converge\'s gate verdicts skip a read the engine could not answer — no `none` verdict', async () => {
  const s = serviceOver(Number.MAX_SAFE_INTEGER);
  try {
    const deps = (s.svc as never as { convergeDeps: () => { gates: (slug: string, phases: number[]) => Promise<Record<number, string>> } }).convergeDeps();
    assert.deepEqual(await deps.gates('alpha', [2]), {}, 'an unreadable read is no verdict');
    writeFileSync(join(s.root, 'gate-deaths'), '0');
    assert.deepEqual(await deps.gates('alpha', [2]), { 2: 'date' }, 'a read that answers is the verdict, as before');
  } finally { s.cleanup(); }
});

test('GU-3: the gate endpoint answers kind `unreadable` with its words; readGateStatus never answers `none`, and an empty exit 0 is not clear', async () => {
  const s = serviceOver(Number.MAX_SAFE_INTEGER);
  try {
    const gate = await s.svc.gateStatus('alpha', 2);
    assert.equal(gate?.clear, false);
    assert.equal(gate?.kind, 'unreadable');
    assert.match(String(gate?.detail), /phase-graph\.sh --gate-status died with exit 139, twice, with no output/);
    assert.equal(gate?.unreadable?.code, 139);
  } finally { s.cleanup(); }

  const dead = readGateStatus(DIED);
  assert.deepEqual([dead.clear, dead.kind, dead.unreadable?.why], [false, 'unreadable', 'crash-exit']);
  const silentFail = readGateStatus({ code: 1, stdout: '', stderr: '', ms: 5, timedOut: false });
  assert.deepEqual([silentFail.clear, silentFail.kind, silentFail.unreadable?.why], [false, 'unreadable', 'no-answer']);
  const silentZero = readGateStatus({ code: 0, stdout: '', stderr: '', ms: 5, timedOut: false });
  assert.deepEqual([silentZero.clear, silentZero.kind], [false, 'unreadable'], 'nothing said is never CLEAR');
  // The engine's own verdicts are unchanged.
  assert.deepEqual(readGateStatus({ code: 0, stdout: 'clear (no gate)\n', stderr: '', ms: 5, timedOut: false }),
    { clear: true, kind: 'clear', detail: 'no gate' });
  assert.deepEqual(readGateStatus({ code: 1, stdout: 'manual: vendor sign-off\n', stderr: '', ms: 5, timedOut: false }),
    { clear: false, kind: 'manual', detail: 'vendor sign-off' });
});

test('GU-4: a phase held on GATE_HELD_NOTE while the board lists it in-progress is read again and released when its gate reads clear', async () => {
  const r = stubbedPlan(0, 'in-progress');
  try {
    const stored = newRun({ slug: 'demo', root: r.root });
    stored.status = 'parked';
    const one = phaseRecord(stored, 1);
    one.status = 'gated';
    one.gate = { clear: false, kind: 'none', detail: '' };
    one.note = `${GATE_HELD_NOTE} none`;
    saveRun(stored);
    const h = harness(r, async () => { r.markDone(1); return ok('sess-4'); });
    await h.instance.start({ slug: 'demo', root: r.root, resumeRunId: stored.id, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await h.instance.wait();

    const cleared = journalled(h.frames, 'phase.gate-cleared');
    assert.equal(cleared.length, 1, 'the held gate was read again in the in-progress bucket');
    assert.equal((dataOf(cleared[0]!).gate as GateStatus).clear, true);
    const record = (h.instance.current() as RunState).phases['1'];
    assert.notEqual(record?.status, 'gated', 'released');
    assert.ok(!String(record?.note ?? '').startsWith(GATE_HELD_NOTE), 'its hold note is gone');
  } finally { r.cleanup(); }
});

test('GU-5: a phase that boards carries no gate of kind none, no `gate not clear:` note, and its run no nothing-ready halt', async () => {
  const r = stubbedPlan(0);
  try {
    const stored = newRun({ slug: 'demo', root: r.root });
    stored.status = 'parked';
    const one = phaseRecord(stored, 1);
    one.status = 'pending';
    one.gate = { clear: false, kind: 'none', detail: '' };
    one.note = `${GATE_HELD_NOTE} none`;
    saveRun(stored);
    const h = harness(r, async () => { r.markDone(1); return ok('sess-5'); });
    await h.instance.start({ slug: 'demo', root: r.root, resumeRunId: stored.id, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await h.instance.wait();
    const start = journalled(h.frames, 'phase.start');
    assert.equal(start.length, 1);
    assert.equal(start[0]!.record?.note, null, 'no gate-held note on a phase that is starting');
    assert.notEqual((start[0]!.record?.gate as GateStatus | null)?.kind, 'none');
  } finally { r.cleanup(); }

  // The run-level half, on the method the boarding and the recovery's drive both call.
  const r2 = stubbedPlan(0);
  try {
    const h = harness(r2, async () => ok('unused'));
    const state = newRun({ slug: 'demo', root: r2.root });
    state.halt = { at: new Date().toISOString(), reason: 'nothing is ready to run: 1 phase(s) are still waiting on a gate or an earlier phase.', kind: 'nothing-ready' };
    state.finishedReason = state.halt.reason;
    const record = phaseRecord(state, 1);
    record.gate = { clear: false, kind: 'unreadable', detail: 'phase-graph.sh --gate-status died with exit 139' };
    record.note = `${GATE_HELD_NOTE} none`;
    (h.instance as never as { state: RunState }).state = state;
    (h.instance as never as { dropStaleHolds: (r: unknown, why: string) => void }).dropStaleHolds(record, 'boarded');
    assert.equal(state.halt, null, 'the nothing-ready halt is gone');
    assert.equal(state.finishedReason, undefined);
    assert.equal(record.gate, undefined);
    assert.equal(record.note, undefined);
    const cleared = journalled(h.frames, 'run.halt-cleared');
    assert.equal(cleared.length, 1);
    assert.deepEqual([dataOf(cleared[0]!).kind, dataOf(cleared[0]!).why], ['nothing-ready', 'boarded']);
  } finally { r2.cleanup(); }
});

test('GU-6: the inbox keeps the gate answer it had over a re-read the engine could not answer', async () => {
  const s = serviceOver(Number.MAX_SAFE_INTEGER);
  try {
    const svc = s.svc as never as {
      inboxGateAnswers: Map<string, { revision: number; gates: Map<number, GateStatus | null> }>;
      inboxGateFills: Set<string>;
      inboxGates: (slug: string, revision: number, phases: readonly number[]) => Map<number, GateStatus | null>;
      store: { get: (slug: string) => { revision: number } | undefined };
    };
    const revision = svc.store.get('alpha')!.revision;
    const had: GateStatus = { clear: false, kind: 'date', detail: 'waiting until 2099-01-01' };
    svc.inboxGateAnswers.set('alpha', { revision: revision - 1, gates: new Map([[2, had]]) });
    svc.inboxGates('alpha', revision, [2]); // the held set is older: one background refill
    for (let i = 0; i < 400 && svc.inboxGateFills.size; i += 1) await new Promise((done) => setTimeout(done, 10));
    assert.equal(svc.inboxGateFills.size, 0, 'the refill landed');
    assert.deepEqual(svc.inboxGateAnswers.get('alpha')?.gates.get(2), had, 'the answer it had, not an unreadable verdict');
  } finally { s.cleanup(); }
});
