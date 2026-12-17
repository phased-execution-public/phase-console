/**
 * A board-done phase whose record the reconcile HOLDS is open work for every
 * door (steady-console phase 22, #494).
 *
 * Measured on the hub, run `atlases-v2` / `a38d9ae608ca`, 2026-10-31: phase 7
 * read `verify-red:reopened` (its handoff complete, its §Verification red) and
 * parked on its rung cap. After the cap was raised, *Recover & continue*
 * answered an errand for phase 8, a gated sibling (the heal's candidates
 * skipped every board-done phase); *Re-check* returned the run untouched with
 * no `run.recheck` line (`preRecoveryGate` answered `superseded` on the
 * board's word); only Retry — the door the card said would not work — moved
 * it. On 2026-11-01 a `failed` record over a red verification met the same
 * gate.
 *
 * RO-1  Re-check on a `failed` record whose red verification the reconcile
 *       held runs the §Verification without a session and journals
 *       `run.recheck {verdict}`
 * RO-2  `preRecoveryGate` answers `proceed` for a held record, `superseded`
 *       only when this pass's reconcile closed the phase or its record is done
 * RO-3  the heal's candidates keep a reopened board-done phase — never only the
 *       gated sibling the halt names
 * RO-4  the cap errand for `verify-red:reopened` names Re-check (no session)
 *       and Retry (a fix session)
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
const { loadRun, saveRun } = await import('../server/runner/state.ts');
const { journalFile } = await import('../server/runner/run-paths.ts');
const { capErrand } = await import('../server/runner/ladder.ts');
const { heldAgainstBoard } = await import('../server/service-runs.ts');
type RunState = import('../server/runner/state.ts').RunState;
type VerifySummary = import('../server/runner/state.ts').VerifySummary;

const SLUG = 'demo';
const SUITE = 'task verify:local';

const PLAN = `---
slug: ${SLUG}
created: 2026-12-12
status: active
phases: 2
---

# ${SLUG}

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | suite | — | — | app | it verifies |
| 2 | gated | — | — | web | a person signs |

## Phases

### Phase 1 — suite
- **Size:** S

### Phase 2 — gated
- **Size:** S
`;

const RED: VerifySummary = {
  ok: false, reason: `\`${SUITE}\` exited 201`, notRun: [],
  ran: [{ command: SUITE, ok: false, code: 201, ms: 70, output: 'drift' }],
};
const GREEN: VerifySummary = { ok: true, reason: '1 command green', notRun: [], ran: [{ command: SUITE, ok: true, code: 0, ms: 5, output: '' }] };

/**
 * Phase 1's session lands its handoff (the board reads it done) and the
 * console's §Verification of it is RED; phase 2 is behind a person's gate.
 */
async function heldRed() {
  const root = tempDir('ro-root');
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', SLUG), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', `${SLUG}.md`), PLAN, 'utf8');
  const scripts = tempDir('ro-scripts');
  const doneFile = join(root, 'done.txt');
  writeFileSync(doneFile, '');
  const script = (name: string, body: string) => { writeFileSync(join(scripts, name), body, 'utf8'); chmodSync(join(scripts, name), 0o755); };
  script('phase-graph.sh', `#!/usr/bin/env bash
set -u
shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "${doneFile}"; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: 2" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) if [ "$arg" = 2 ]; then echo "manual: a person signs"; else echo "clear (no gate)"; fi ;;
  --size) echo S ;;
  *) echo "" ;;
esac
exit 0
`);
  for (const name of ['phase-lock.sh', 'next-phase-prompt.sh', 'new-handoff.sh']) script(name, '#!/usr/bin/env bash\nexit 0\n');
  script('validate.sh', '#!/usr/bin/env bash\necho "VALIDATE OK"\n');
  let red = true;
  let spawned = 0;
  const verified: boolean[] = [];
  const runner = new Runner({
    scriptsDir: scripts,
    spawn: async () => {
      spawned += 1;
      writeFileSync(doneFile, '1\n');
      return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: `sid-${spawned}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    verify: async () => { verified.push(!red); return red ? RED : GREEN; },
    verificationText: () => `\`${SUITE}\``,
  } as never);
  const state = await runner.start({ slug: SLUG, root, autonomy: 'keep-going', autoRecover: false, onlyPhases: [1] } as never);
  await runner.wait();
  return {
    root, scripts, runner, runId: state.id, verified,
    spawnedCount: () => spawned, turnGreen: () => { red = false; },
  };
}

function serviceOver(root: string, scripts: string) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: true, scriptsDir: scripts, logFile: null,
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

test('RO-1: Re-check on a failed record whose red verification the reconcile held runs the §Verification without a session and journals run.recheck', async () => {
  const lib = await heldRed();
  const before = stored(lib.root, lib.runId).phases['1']!;
  assert.equal(before.status, 'failed', `the red verdict settles the record failed: ${JSON.stringify(before).slice(0, 400)}`);
  assert.equal(before.verification?.ok, false);
  const sessions = lib.spawnedCount();
  lib.turnGreen();
  const svc = serviceOver(lib.root, lib.scripts);
  svc.runners.set(SLUG, lib.runner);
  try {
    await svc.recoverPhase(SLUG, 1, 'recheck', { by: 'operator', settled: true });
    const rechecks = journal(lib.root, lib.runId).filter((line) => line.event === 'run.recheck' && line.phase === 1);
    assert.ok(rechecks.length >= 1, 'run.recheck is journalled — the press is never silent');
    assert.ok(typeof rechecks.at(-1)?.data.verdict === 'string', JSON.stringify(rechecks.at(-1)));
    assert.equal(lib.verified.at(-1), true, 'the §Verification ran again, green');
    assert.equal(lib.spawnedCount(), sessions, 'no session was spawned');
    const after = stored(lib.root, lib.runId).phases['1']!;
    assert.equal(after.status, 'done', JSON.stringify(after).slice(0, 300));
    assert.equal(after.verification?.ok, true);
  } finally {
    svc.runners.delete(SLUG);
    svc.close();
  }
});

test('RO-2: preRecoveryGate answers proceed for a board-done phase whose record the reconcile held, superseded only for one it closes', async () => {
  const lib = await heldRed();
  const svc = serviceOver(lib.root, lib.scripts);
  const gate = (state: RunState) => (svc as unknown as {
    preRecoveryGate(slug: string, state: RunState, phase: number, opts?: object): Promise<string>;
  }).preRecoveryGate(SLUG, state, 1, { persist: () => {} });
  try {
    const reopened = stored(lib.root, lib.runId);
    assert.ok(reopened.phases['1']!.reopened, 'the red verdict over a done handoff re-opens the record');
    assert.equal(await gate(reopened), 'proceed', 'a reopened record is held');
    // The 2026-11-01 shape: `failed` over a red verification that RAN, no re-open mark.
    const failed = stored(lib.root, lib.runId);
    delete failed.phases['1']!.reopened;
    assert.equal(await gate(failed), 'proceed', 'a failed record over a red verification that ran is held');
    // A failed record with NO verification behind it (a session that died) is the board's to close.
    const closable = stored(lib.root, lib.runId);
    delete closable.phases['1']!.reopened;
    delete closable.phases['1']!.verification;
    delete closable.phases['1']!.halt;
    assert.equal(await gate(closable), 'superseded', 'the reconcile closed it this pass');
    assert.equal(closable.phases['1']!.status, 'done');
  } finally { svc.close(); }
});

test('RO-3: Recover keeps a reopened board-done phase as a candidate and climbs its rung — never answering for the gated sibling the halt names', async () => {
  const lib = await heldRed();
  const state = stored(lib.root, lib.runId);
  assert.ok(state.phases['1']!.reopened);
  state.halt = { at: new Date().toISOString(), reason: 'phase 2 reads Gate needs a person', phase: 2, kind: 'nothing-ready' } as never;
  saveRun(state);
  lib.turnGreen();
  const svc = serviceOver(lib.root, lib.scripts);
  // The heal drives the test's runner — a runner the service made would spawn for real.
  svc.runners.set(SLUG, lib.runner);
  (svc as unknown as Record<string, unknown>).startRun = async (slug: string, opts: { resumeRunId?: string }) =>
    lib.runner.start({ slug, root: lib.root, resumeRunId: opts.resumeRunId } as never);
  try {
    const candidates = await (svc as unknown as {
      classifyOpenPhases(slug: string, state: RunState, board: Record<number, string>): Promise<{ phase: number }[]>;
    }).classifyOpenPhases(SLUG, state, { 1: 'done', 2: 'waiting' });
    assert.ok(candidates.some((c) => c.phase === 1), `phase 1 is a candidate: ${JSON.stringify(candidates.map((c) => c.phase))}`);
    const sessions = lib.spawnedCount();
    const report = await svc.recoverPlan(SLUG, { by: 'operator', via: 'api', origin: 'local', remoteUser: null } as never);
    const errandPhase = report.errand?.phase;
    assert.notEqual(errandPhase, 2, `Recover never answers for the gated sibling: ${report.detail}`);
    assert.equal(report.outcome, 'recovering', report.detail);
    assert.ok(report.steps.some((step) => /^phase 1 reads Verification red · reopened — .*\(rung /.test(step)), `the step names phase 1's rung: ${JSON.stringify(report.steps)}`);
    assert.equal(svc.runners.get(SLUG), lib.runner);
    // The heal launches the rung on its own clock; wait (bounded) for it to settle.
    const settled = () => journal(lib.root, lib.runId).find((line) => line.event === 'phase.rung-settled' && line.phase === 1);
    for (let i = 0; i < 100 && !settled(); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    await lib.runner.wait();
    assert.equal(settled()?.data.situation, 'verify-red:reopened');
    assert.equal(settled()?.data.outcome, 'fixed');
    assert.ok(lib.spawnedCount() > sessions, 'phase 1\'s rung boarded a session through the runner');
    assert.equal(lib.verified.at(-1), true, 'and its §Verification ran green after it');
    // The candidates' rule, pure: held against a board that reads it done, open anyway otherwise.
    assert.deepEqual([...heldAgainstBoard(state, { 1: 'done', 2: 'waiting' })], [1]);
    assert.deepEqual([...heldAgainstBoard(state, { 1: 'ready', 2: 'waiting' })], [], 'a phase the board does not read done is open anyway');
  } finally { svc.runners.delete(SLUG); svc.close(); }
});

test('RO-4: the cap errand for verify-red:reopened names Re-check (no session) and Retry (a fix session)', () => {
  const errand = capErrand(
    { ok: false, exhausted: true, reason: 'spent', key: 'verify-red:reopened', refusal: 'ladder-budget-spent', cap: 'phase-rungs', spent: 3, limit: 3 } as never,
    { phase: 7, tried: [] },
  );
  assert.match(errand.how, /Re-check re-runs its §Verification without a session/);
  assert.match(errand.how, /Retry boards a fix session/);
  assert.doesNotMatch(errand.how, /would not lift it/);
});
