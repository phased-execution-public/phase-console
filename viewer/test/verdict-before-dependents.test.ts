/**
 * A dependent boards on its parent's VERDICT, not on its handoff
 * (steady-console phase 14, N-30, #608).
 *
 * 2026-12-05 15:03Z: phase 15 of a run was admitted the moment phase 6's
 * handoff read `complete` — the board's word — while phase 6's own session was
 * still closing and its §Verification had not run; the verdict came at
 * 15:20:13Z. #68's fix already called §Verification "a gate now" and held the
 * dependents of a RE-OPENED parent; the gap was the minutes between the
 * handoff and the verdict.
 *
 *   VD-1  phase 6 done on the board, its record `verifying`: its dependent 15,
 *         on a disjoint scope under `maxParallel: 2`, is not admitted —
 *         `phase.dependency-held {reason: 'verdict', unmet: [6]}` once, no
 *         `phase.undriven` — and boards once phase 6's record reads `done`;
 *   VD-2  a person's re-board of phase 15 boards it at once, journals
 *         `phase.boarded-unverified {parents: [6]}`, and its boot prompt says
 *         it boarded on an unverified parent;
 *   VD-3  a parent done in an earlier run, or by hand, holds nothing.
 *
 * A red verdict that re-opens the parent still holds the dependent through
 * `phase.verification-held` — `verification-gates.test.ts` VG-2.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import { Scheduler } from '../server/runner/scheduler.ts';
import { newRun, phaseRecord, saveRun } from '../server/runner/state.ts';
import type { SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';

for (const key of ['PE_WORKTREE', 'PE_BRANCH', 'PE_SCOPE', 'PE_OWNER', 'PE_PROOFS_FILE', 'PE_OUTCOME_FILE']) {
  delete process.env[key];
}
process.env.PHASE_CONSOLE_LOG = '';

const GIT_ENV = {
  ...process.env, LC_ALL: 'C',
  GIT_AUTHOR_NAME: 'vd', GIT_AUTHOR_EMAIL: 'vd@example.invalid',
  GIT_COMMITTER_NAME: 'vd', GIT_COMMITTER_EMAIL: 'vd@example.invalid',
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const OUTCOME = {
  signal: { subtype: 'success', code: 0, text: 'done' },
  sessionId: 'sess-verdict', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
} as unknown as SpawnOutcome;
const DEPS: Record<number, number[]> = { 6: [], 15: [6] };
const tick = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A repository under a phase-graph stub: a phase reads done once its boot
 * prompt was served (or its `served/<N>` file is there), ready once every
 * dependency reads done. Phase 6's §Verification announces itself
 * (`.stub/verifying`) and waits for `.stub/verdict`.
 */
function plan(doneByHand: number[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'pc-verdict-'));
  const stub = join(dir, '.stub');
  const scripts = join(stub, 'scripts');
  const served = join(stub, 'served');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(served, { recursive: true });
  mkdirSync(join(dir, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(dir, '.gitignore'), '.stub/\n');
  writeFileSync(join(dir, 'README.md'), 'verdicts\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  for (const p of doneByHand) writeFileSync(join(served, String(p)), '');
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/bin/bash
S="${served}"
deps_of() {
  case "$1" in
    6) echo "" ;;
    15) echo "6" ;;
  esac
}
case "$2" in
  --memory-block)
    d=""; r=""; w=""
    for p in 6 15; do
      if [ -f "$S/$p" ]; then d="$d$p,"; continue; fi
      ok=1
      for q in $(deps_of "$p"); do [ -f "$S/$q" ] || ok=0; done
      if [ "$ok" = 1 ]; then r="$r$p,"; else w="$w$p,"; fi
    done
    echo "ready: \${r%,}"; echo "done: \${d%,}"; echo "waiting: \${w%,}" ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3"; touch "$S/$3" ;;
  *) exit 2 ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(stub, 'wait-verdict.sh'), `touch "${stub}/verifying"
for i in $(seq 1 400); do [ -f "${stub}/verdict" ] && exit 0; sleep 0.05; done
exit 1
`, { mode: 0o755 });
  writeFileSync(join(scripts, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scripts, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  return { dir, stub, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

type Journalled = { event: string; phase?: number; data: Record<string, unknown> };

/** One run of phases 6 and 15 on disjoint scopes, two lanes; phase 6's verdict comes when the test says. */
/** Wait — at most `ms` — for `seen` to hold; the verdict waits on the test meanwhile. */
async function until(seen: () => boolean, ms = 8_000): Promise<void> {
  for (let waited = 0; waited < ms && !seen(); waited += 25) await tick(25);
}

async function drive(opts: { doneByHand?: number[]; personHint15?: boolean; whileVerifying?: (ctx: {
  runner: InstanceType<typeof Runner>; events: Journalled[]; spawned: SpawnRequest[];
}) => Promise<void> } = {}) {
  const p = plan(opts.doneByHand ?? []);
  const events: Journalled[] = [];
  const spawned: SpawnRequest[] = [];
  const scheduler = new Scheduler({ max: 4, locks: () => [] });
  const runner = new Runner({
    scriptsDir: join(p.stub, 'scripts'),
    scheduler,
    spawn: async (request: SpawnRequest) => {
      spawned.push(request);
      events.push({ event: 'spawn', phase: Number(/BOOT phase (\d+)/.exec(request.prompt)?.[1] ?? request.env?.PE_PHASE ?? 0), data: {} });
      return OUTCOME;
    },
    phaseScope: (_slug: string, phase: number) => (phase === 6 ? ['api'] : ['web']),
    verificationText: (_slug: string, phase: number) => (phase === 6
      ? `- \`bash ${p.stub}/wait-verdict.sh\``
      : '- `true`'),
    phaseDependencies: (_slug: string, phase: number) => DEPS[phase] ?? [],
    onEvent: (event: string, data: Record<string, unknown>) => {
      if (event === 'run:journal') {
        events.push({ event: String(data.event), phase: data.phase as number | undefined, data: (data.data ?? {}) as Record<string, unknown> });
      }
    },
  } as never);
  const stored = newRun({ slug: 'demo', root: p.dir, autonomy: 'keep-going', autoRecover: true } as never);
  stored.status = 'parked';
  phaseRecord(stored, 6).status = 'pending';
  Object.assign(phaseRecord(stored, 15), {
    status: 'pending',
    ...(opts.personHint15 ? { boardingHint: { situation: 'retry', rung: 'person', brief: 'fresh', at: new Date().toISOString(), by: 'operator' } } : {}),
  });
  saveRun(stored);
  const watcher = (async () => {
    // Phase 6's §Verification is running: wake the loop (a docs change would),
    // let the test look, then let the verdict come.
    const waits = opts.doneByHand?.includes(6) ? 0 : 400;
    for (let i = 0; i < waits && !existsSync(join(p.stub, 'verifying')); i += 1) await tick(25);
    if (existsSync(join(p.stub, 'verifying'))) {
      runner.noteDocsChanged();
      await tick(400);
      await opts.whileVerifying?.({ runner, events, spawned });
    }
    writeFileSync(join(p.stub, 'verdict'), '');
  })();
  try {
    await runner.start({ slug: 'demo', root: p.dir, resumeRunId: stored.id, maxParallel: 2 } as never);
    await runner.wait();
    await watcher;
  } finally {
    scheduler.close();
    runner.stop?.();
    p.cleanup();
  }
  const journalled = (name: string, phase?: number) => events
    .filter((e) => e.event === name && (phase === undefined || e.phase === phase)).map((e) => e.data);
  const at = (match: (e: Journalled) => boolean) => events.findIndex(match);
  return { events, spawned, journalled, at, state: runner.current()! };
}

test('VD-1 (N-30): a dependent waits for its parent\'s verdict — held once, never undriven — and boards when the parent\'s record reads done', async () => {
  let duringVerify: number[] = [];
  const { journalled, at, state, spawned, events } = await drive({
    whileVerifying: async ({ spawned: now, events: seen }) => {
      await until(() => seen.some((e) => e.event === 'phase.dependency-held' && e.phase === 15));
      duringVerify = now.map((r) => Number(/BOOT phase (\d+)/.exec(r.prompt)?.[1] ?? 0));
    },
  });
  assert.deepEqual(duringVerify, [6], `nothing boarded on phase 6's handoff while its verdict was owed: ${JSON.stringify(events.map((e) => `${e.event}:${e.phase}`))}`);
  const held = journalled('phase.dependency-held', 15);
  assert.equal(held.length, 1, `held once per unmet set: ${JSON.stringify(held)}`);
  assert.equal(held[0]!.reason, 'verdict');
  assert.deepEqual(held[0]!.unmet, [6]);
  assert.deepEqual(journalled('phase.undriven', 15), [], 'a held dependent is driven by its parent');
  const doneAt = at((e) => e.event === 'phase.done' && e.phase === 6);
  const boardedAt = at((e) => e.event === 'spawn' && e.phase === 15);
  assert.ok(doneAt >= 0 && boardedAt > doneAt, `phase 15 boarded after phase 6's verdict (${doneAt} → ${boardedAt})`);
  assert.equal(state.phases['15']!.status, 'done');
  assert.equal(spawned.length, 2);
});

test('VD-2 (N-30): a person\'s re-board boards on the unverified parent at once, and says so', async () => {
  let duringVerify: number[] = [];
  const { journalled, spawned } = await drive({
    personHint15: true,
    whileVerifying: async ({ spawned: now }) => {
      await until(() => now.some((r) => /BOOT phase 15\b/.test(r.prompt)));
      duringVerify = now.map((r) => Number(/BOOT phase (\d+)/.exec(r.prompt)?.[1] ?? 0));
    },
  });
  assert.deepEqual(duringVerify, [6, 15], `the person's word outranks the hold: ${JSON.stringify(duringVerify)}`);
  const said = journalled('phase.boarded-unverified', 15);
  assert.equal(said.length, 1, JSON.stringify(said));
  assert.deepEqual(said[0]!.parents, [6]);
  assert.deepEqual(journalled('phase.dependency-held', 15), [], 'not held');
  const prompt = spawned.find((r) => /BOOT phase 15\b/.test(r.prompt))!.prompt;
  assert.match(prompt, /BOARDED ON AN UNVERIFIED PARENT: phase 6/);
});

test('VD-3 (N-30): a parent done in an earlier run, or by hand, holds nothing', async () => {
  const { journalled, spawned, state } = await drive({ doneByHand: [6] });
  assert.deepEqual(journalled('phase.dependency-held', 15), []);
  assert.deepEqual(spawned.map((r) => Number(/BOOT phase (\d+)/.exec(r.prompt)?.[1] ?? 0)), [15]);
  assert.equal(state.phases['15']!.status, 'done');
});
