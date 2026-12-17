/**
 * The plan-lint halt (steady-console phase 4: #487, #510).
 *
 * After a phase verifies, the runner lints the whole plan. Two things were
 * wrong with what it did on a red. It kept only the summary — "VALIDATE FAIL:
 * … 2 handoff problem(s)" — and every halt #487 measured read clean again
 * before anyone could see what it had named (#487). And it charged the phase
 * that had just finished for every problem the lint counted, so a green,
 * verified phase was failed, charged and halted over OTHER phases' handoffs
 * unless every one of them was a live sibling's half-written scaffold (#510,
 * the regression of #225).
 *
 *   LH-1 `lintCharge`: the counted lines split into this phase's own handoff,
 *        the plan's structure and the other phases' handoffs; only the first
 *        two charge. Read off the real `validate.sh`'s words too.
 *   LH-2 a red on both reads halts `plan-lint` keeping its lines: the first two
 *        in the sentence, every one on the halt, on `run.halt` and on the
 *        record — at most 20, each at most 300 characters.
 *   LH-3 the second read waits for the lock mirrors and decides: red then green
 *        charges nothing and settles done; a second read that could not run
 *        leaves the first standing; the wait follows the chain's tail and
 *        gives up at its limit.
 *   LH-4 a red verdict the service holds lives RED_LINT_TTL_MS with no file
 *        changed, `fresh` asks again over it, and Recover asks fresh.
 *   LH-5 #510's fixture: a sibling's broken handoff — live or lapsed — leaves
 *        the finishing phase done, uncharged and named, and the line on the
 *        sibling's `lintWarning`; a problem of its own or of the plan halts.
 *   LH-6 the next post-finish lint that no longer names a phase clears its
 *        warning.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SpawnFn, SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';
import { stubRepo, type StubRepo } from './fixtures/repo.ts';

const { SKILL_DIR } = await import('../server/config.ts');
const { run: engineRun, readLint, setEngineRetryBackoff, ENGINE_RETRY_BACKOFF_MS } = await import('../server/engine.ts');
const { Runner } = await import('../server/runner/runner.ts');
const { lintCharge, keptLintLines, lintHaltReason, LINT_KEPT_LINES, LINT_KEPT_CHARS, LINT_REREAD_WAIT_MS } = await import('../server/runner/lint-siblings.ts');
const { loadRun, newRun, phaseRecord, runDir, saveRun } = await import('../server/runner/state.ts');

type Events = { event: string; data: Record<string, unknown> }[];

/** The payloads of every journal line with this name — `emit` nests them one deep. */
const journalled = (events: Events, name: string) => events
  .filter((e) => e.event === 'run:journal' && e.data.event === name)
  .map((e) => (e.data.data ?? {}) as Record<string, unknown>);

const SCAFFOLD_2 = 'phase 2: handoff-scaffold-complete — phase-02-beta.md says complete but its "What this phase did" is still the template; the board reads it in-progress until the body is written';
const BOOT_2 = '✗ phase-02-beta.md: missing the \'▶ Start next phase(s)\' boot section';
const BOOT_1 = '✗ phase-01-alpha.md: missing the \'▶ Start next phase(s)\' boot section';
const DEPS_1 = '✗ phase-01-alpha.md: depends_on [] disagrees with plan graph [3]';
const never = () => false;

/* ------------------------------------------------------------------ *
 * LH-1 — lintCharge: whose problem each counted line is (#510)
 * ------------------------------------------------------------------ */

test('LH-1: a VALIDATE FAIL counts its ✗ lines — this phase\'s own charge it, another phase\'s are that phase\'s, and advisories and warnings are never counted', () => {
  const charge = lintCharge({
    summary: 'VALIDATE FAIL: demo — 3 handoff problem(s)',
    issues: [
      'F15 phase 4: MCP server(s) not registered on this machine: playwright',
      BOOT_2,
      '⚠ phase-01-alpha.md: its body is 412 lines — over 300',
      BOOT_1,
      '✗ phase-03-gamma.md: invalid/missing status: \'done\'',
    ],
  }, 1, (sibling) => sibling === 2);
  assert.deepEqual(charge.own, [BOOT_1]);
  assert.deepEqual(charge.structure, []);
  assert.deepEqual(charge.others, [
    { phase: 2, live: true, lines: [BOOT_2] },
    { phase: 3, live: false, lines: ['✗ phase-03-gamma.md: invalid/missing status: \'done\''] },
  ]);
  assert.equal(charge.charged, true, 'its own handoff line charges it');
  assert.deepEqual(charge.counted, [BOOT_1, BOOT_2, '✗ phase-03-gamma.md: invalid/missing status: \'done\''],
    'the charged lines first, then the others\' by phase');
});

test('LH-1: only other phases\' handoff problems — live or not, scaffold or missing section — charge nothing', () => {
  const charge = lintCharge({ summary: 'VALIDATE FAIL: demo — 1 handoff problem(s)', issues: [BOOT_2] }, 1, never);
  assert.equal(charge.charged, false);
  assert.deepEqual(charge.others, [{ phase: 2, live: false, lines: [BOOT_2] }]);
  const lapsed = lintCharge({ summary: 'LINT FAIL: demo (1 issue[s])', issues: ['F15 phase 2: advisory', SCAFFOLD_2] }, 1, never);
  assert.equal(lapsed.charged, false, 'a sibling\'s scaffold whose lock lapsed is still the sibling\'s (#225 widened)');
  assert.deepEqual(lapsed.others, [{ phase: 2, live: false, lines: [SCAFFOLD_2] }]);
});

test('LH-1: a LINT FAIL counts the issue lines it prints last; anything about the plan is structure, and charges', () => {
  const charge = lintCharge({
    summary: 'LINT FAIL: demo (2 issue[s])',
    issues: ['F16 phase 3: verification-unbounded — …', SCAFFOLD_2, 'phase 3: depends on undefined phase 9'],
  }, 1, never);
  assert.deepEqual(charge.structure, ['phase 3: depends on undefined phase 9']);
  assert.deepEqual(charge.others.map((sibling) => sibling.phase), [2]);
  assert.equal(charge.charged, true);
  // The finishing phase's own scaffold is its own problem.
  const mine = lintCharge({ summary: 'LINT FAIL: demo (1 issue[s])', issues: ['phase 1: handoff-scaffold-complete — mine'] }, 1, never);
  assert.deepEqual(mine.own, ['phase 1: handoff-scaffold-complete — mine']);
  assert.equal(mine.charged, true);
});

test('LH-1: a count the lines do not account for is charged — the conservative side', () => {
  const short = lintCharge({ summary: 'VALIDATE FAIL: demo — 2 handoff problem(s)', issues: [BOOT_2] }, 1, never);
  assert.equal(short.charged, true, 'one of the two problems has no line: it could be this phase\'s');
  assert.match(short.structure[0]!, /^1 problem\(s\) the verdict counted but no line named/);
  const countless = lintCharge({ summary: 'VALIDATE FAIL: demo', issues: [BOOT_2] }, 1, never);
  assert.equal(countless.charged, true, 'a verdict with no count cannot be accounted for');
  assert.deepEqual(countless.others.map((sibling) => sibling.phase), [2], 'its lines are still classified');
  const nothing = lintCharge({ summary: 'LINT FAIL: demo (0 issue[s])', issues: ['F15 plan: an advisory'] }, 1, never);
  assert.equal(nothing.charged, true, 'a red verdict that names no problem is nobody else\'s to excuse');
  assert.match(nothing.structure[0]!, /^the verdict is red and names no problem/);
});

test('LH-1: the real validate.sh\'s words — a sibling\'s in-progress handoff without its boot section is the sibling\'s, never the finishing phase\'s', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-linthalt-real-'));
  try {
    realPlan(root);
    handoffFile(root, 1, 'schema', { status: 'complete', dependsOn: [] });
    handoffFile(root, 2, 'cart-api', { status: 'in-progress', dependsOn: [1], boot: false });
    const lint = readLint(await engineRun({ scriptsDir: join(SKILL_DIR, 'scripts'), root }, 'validate.sh', ['alpha']));
    assert.equal(lint.ok, false, lint.summary);
    assert.equal(lint.summary, 'VALIDATE FAIL: alpha — 1 handoff problem(s)');
    const finishing3 = lintCharge(lint, 3, never);
    assert.equal(finishing3.charged, false, 'phase 3 is not charged for phase 2\'s handoff');
    assert.deepEqual(finishing3.others, [{ phase: 2, live: false, lines: ['✗ phase-02-cart-api.md: missing the \'▶ Start next phase(s)\' boot section'] }]);
    assert.equal(lintCharge(lint, 2, never).charged, true, 'phase 2 is charged for its own');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('LH-1: the kept lines are at most 20, each at most 300 characters; the sentence quotes the first two', () => {
  const lines = Array.from({ length: 25 }, (_, i) => `✗ phase-01-alpha.md: problem ${i}${i === 0 ? ` ${'x'.repeat(400)}` : ''}`);
  const kept = keptLintLines(lines);
  assert.equal(kept.length, LINT_KEPT_LINES);
  assert.equal(kept[0]!.length, LINT_KEPT_CHARS);
  assert.match(kept[0]!, /…$/);
  const reason = lintHaltReason(1, 'VALIDATE FAIL: demo — 25 handoff problem(s)', lines);
  assert.match(reason, /^phase 1 left the plan failing validate\.sh: VALIDATE FAIL: demo — 25 handoff problem\(s\) — ✗ phase-01-alpha\.md: problem 0 x+…; ✗ phase-01-alpha\.md: problem 1 \(and 23 more\)$/);
});

/* ------------------------------------------------------------------ *
 * The runner fixture: phases driven one after another over a stub engine,
 * and a validate.sh each test writes
 * ------------------------------------------------------------------ */

type Fixture = StubRepo & {
  /** Write validate.sh's body; `$S` is the state directory, `$n` this call's number (1-based). */
  lint: (body: string) => void;
  calls: () => number;
  events: Events;
  runner: InstanceType<typeof Runner>;
};

/** `phases` are driven in order: each is ready once every one before it is done. */
function fixture(phases: number[] = [1], onEvent?: (event: string, data: Record<string, unknown>) => void): Fixture {
  const r = stubRepo({
    prefix: 'pc-linthalt-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
set -u
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    # the engine's own shape: each bucket a comma-separated list
    done=""; ready=""; waiting=""; open=1
    for p in ${phases.join(' ')}; do
      if grep -qx "$p" "$S/done" 2>/dev/null; then done="\${done:+$done, }$p"
      elif [ "$open" = 1 ]; then ready="$p"; open=0
      else waiting="\${waiting:+$waiting, }$p"; fi
    done
    echo "done: $done"; echo "in-progress: "; echo "stuck: "; echo "ready: $ready"; echo "waiting: $waiting" ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg of $slug" ;;
  --size) echo S ;;
  *) echo "unsupported stub mode: $mode" >&2; exit 2 ;;
esac
`,
      'phase-lock.sh': `#!/usr/bin/env bash
set -u
[ "\${2:-}" = "status" ] && { echo "phase \${3:-?}: free"; exit 0; }
exit 0
`,
      'validate.sh': '#!/usr/bin/env bash\necho "VALIDATE OK: demo"\n',
    }),
  });
  const events: Events = [];
  const spawn: SpawnFn = async (request: SpawnRequest): Promise<SpawnOutcome> => {
    const phase = Number(/BOOT phase (\d+)/.exec(request.prompt)?.[1]);
    assert.ok(phase > 0, 'the stub session knows its phase from its boot prompt');
    r.markDone(phase);
    return {
      signal: { subtype: 'success', code: 0, text: '' },
      sessionId: `sess-lh-${phase}`, costUsd: 0.01, turns: 2, resultText: 'done', durationMs: 10, argv: ['-p', '<prompt>'],
      injected: 0,
    };
  };
  const runner = new Runner({
    scriptsDir: r.scripts, spawn, verificationText: () => '`true`',
    onEvent: (event, data) => { events.push({ event, data }); onEvent?.(event, data); },
  });
  return {
    ...r,
    events,
    runner,
    lint: (body) => {
      const path = join(r.scripts, 'validate.sh');
      writeFileSync(path, `#!/usr/bin/env bash\nS="${r.state}"\nn=$(( $(cat "$S/lint-calls" 2>/dev/null || echo 0) + 1 ))\necho "$n" > "$S/lint-calls"\n${body}\n`, 'utf8');
      chmodSync(path, 0o755);
    },
    calls: () => { try { return Number(readFileSync(join(r.state, 'lint-calls'), 'utf8').trim()); } catch { return 0; } },
  };
}

/** validate.sh's red, as the real script prints it: `LINT OK`, the ✗ lines and a warning on stderr, the verdict last. */
function red(lines: string[], extra: string[] = []): string {
  return [
    'echo "LINT OK: demo — 3 phases, well-formed and acyclic"',
    ...extra.map((line) => `echo ${JSON.stringify(`  ${line}`)} >&2`),
    ...lines.map((line) => `echo ${JSON.stringify(`  ${line}`)} >&2`),
    `echo "VALIDATE FAIL: demo — ${lines.length} handoff problem(s)" >&2`,
    'exit 1',
  ].join('\n');
}

/** Replace the runner's lock-mirror wait — `onWait` runs where the chain would have settled. */
function stubSettle(runner: InstanceType<typeof Runner>, onWait: (ms: number) => void = () => {}): number[] {
  const waits: number[] = [];
  (runner as unknown as { lockMirrorsSettled: (ms: number) => Promise<boolean> }).lockMirrorsSettled = async (ms) => {
    waits.push(ms);
    onWait(ms);
    return true;
  };
  return waits;
}

/** A sibling's handoff in the docs root, with its lock (`leaseFromNow` seconds; null for none). */
function sibling(root: string, opts: { phase?: number; leaseFromNow: number | null; status?: string; boot?: boolean }): void {
  const phase = opts.phase ?? 2;
  const dir = join(root, 'docs', 'handoffs', 'demo');
  mkdirSync(join(dir, '.locks'), { recursive: true });
  if (opts.leaseFromNow !== null) {
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(join(dir, '.locks', `phase-0${phase}.lock`), [
      'slug=demo', `phase=${phase}`, 'owner=autopilot/r-sibling', 'host=h',
      `claimed_at=${now - 60}`, `lease_until=${now + opts.leaseFromNow}`, 'scope=repoA', '',
    ].join('\n'), 'utf8');
  }
  writeFileSync(join(dir, `phase-0${phase}-beta.md`), [
    '---', `phase: ${phase}`, `status: ${opts.status ?? 'in-progress'}`, '---', '', `# Phase ${phase} — Beta`, '',
    '## What this phase did', '<!-- what changed, and why -->', '',
    ...(opts.boot === false ? [] : ['## ▶ Start next phase(s)', 'closeout', '']),
  ].join('\n'), 'utf8');
}

/* ------------------------------------------------------------------ *
 * LH-2 — a red on both reads halts, and keeps what it named (#487)
 * ------------------------------------------------------------------ */

test('LH-2: a post-finish lint red on both reads halts plan-lint with the summary and the first two lines in its reason, every counted line on the halt, the run.halt line and the record', async () => {
  const f = fixture([1]);
  try {
    f.lint(red([BOOT_1, DEPS_1, BOOT_2], ['⚠ phase-01-alpha.md: its body is 412 lines — over 300']));
    const waits = stubSettle(f.runner);
    await f.runner.start({ slug: 'demo', root: f.root, autonomy: 'keep-going' } as never);
    await f.runner.wait();

    const state = f.runner.current()!;
    const summary = 'VALIDATE FAIL: demo — 3 handoff problem(s)';
    assert.equal(state.halt?.kind, 'plan-lint');
    assert.equal(state.halt!.reason, `phase 1 left the plan failing validate.sh: ${summary} — ${BOOT_1}; ${DEPS_1} (and 1 more)`,
      'the first two problem lines ride the halt\'s own sentence');
    assert.deepEqual(state.halt!.issues, [BOOT_1, DEPS_1, BOOT_2], 'every counted line, the charged ones first; the warning is not one');
    const halts = journalled(f.events, 'run.halt');
    assert.equal(halts.length, 1);
    assert.deepEqual(halts[0]!.issues, [BOOT_1, DEPS_1, BOOT_2], 'and on the run.halt line');
    const record = state.phases['1']!;
    assert.equal(record.status, 'failed');
    assert.deepEqual(record.lint, { ok: false, summary, issues: [BOOT_1, DEPS_1, BOOT_2] }, 'the same lines on the record');
    assert.equal(journalled(f.events, 'run.failure-charged').length, 1);
    assert.equal(f.calls(), 2, 'read twice before it was charged');
    assert.deepEqual(waits, [LINT_REREAD_WAIT_MS], 'the second read waited for the lock mirrors, 30 s at most');
    const reread = journalled(f.events, 'phase.lint-reread');
    assert.equal(reread.length, 1);
    assert.equal(reread[0]!.first, summary);
    assert.equal(reread[0]!.second, summary);
    assert.equal(reread[0]!.decided, 'second');
    assert.equal(state.phases['2']?.lintWarning?.lines[0], BOOT_2, 'the sibling\'s line is a warning on its own record too');
  } finally { f.cleanup(); }
});

test('LH-2: the lines a halt keeps are at most 20 of at most 300 characters', async () => {
  const f = fixture([1]);
  try {
    const lines = Array.from({ length: 24 }, (_, i) => `✗ phase-01-alpha.md: problem ${i}${i === 3 ? ` ${'y'.repeat(500)}` : ''}`);
    f.lint(red(lines));
    stubSettle(f.runner);
    await f.runner.start({ slug: 'demo', root: f.root, autonomy: 'keep-going' } as never);
    await f.runner.wait();
    const state = f.runner.current()!;
    assert.equal(state.halt?.issues?.length, 20);
    assert.ok(state.halt!.issues!.every((line) => line.length <= 300));
    assert.equal(state.halt!.issues![3]!.length, 300);
    assert.deepEqual(state.phases['1']!.lint?.issues, state.halt!.issues);
  } finally { f.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * LH-3 — the second read decides (#487)
 * ------------------------------------------------------------------ */

test('LH-3: a lint red on its first read and green on its second, after the lock mirror, charges nothing, halts nothing, settles the phase done and journals both summaries', async () => {
  const f = fixture([1]);
  try {
    f.lint(`if [ -f "$S/settled" ]; then echo "LINT OK: demo — 3 phases"; echo "VALIDATE OK: demo"; exit 0; fi\n${red([BOOT_1])}`);
    // The green exists only once the mirror wait has run: the second read must come after it.
    const waits = stubSettle(f.runner, () => writeFileSync(join(f.state, 'settled'), ''));
    await f.runner.start({ slug: 'demo', root: f.root, autonomy: 'keep-going' } as never);
    await f.runner.wait();

    const state = f.runner.current()!;
    assert.ok(!state.halt, `nothing halted: ${state.halt?.reason}`);
    assert.equal(state.phases['1']!.status, 'done');
    assert.equal(state.consecutiveFailures, 0);
    assert.equal(journalled(f.events, 'run.failure-charged').length, 0);
    assert.deepEqual(state.phases['1']!.lint, { ok: true, summary: 'VALIDATE OK: demo' });
    assert.deepEqual(waits, [LINT_REREAD_WAIT_MS]);
    const reread = journalled(f.events, 'phase.lint-reread');
    assert.equal(reread.length, 1);
    assert.equal(reread[0]!.first, 'VALIDATE FAIL: demo — 1 handoff problem(s)');
    assert.equal(reread[0]!.second, 'VALIDATE OK: demo');
    assert.equal(reread[0]!.decided, 'second');
    assert.equal(reread[0]!.settled, true);
  } finally { f.cleanup(); }
});

test('LH-3: a green first read is not read again, and a second read that could not run leaves the first — which proved something — standing', async () => {
  const green = fixture([1]);
  try {
    green.lint('echo "VALIDATE OK: demo"');
    await green.runner.start({ slug: 'demo', root: green.root, autonomy: 'keep-going' } as never);
    await green.runner.wait();
    assert.equal(green.calls(), 1);
    assert.equal(journalled(green.events, 'phase.lint-reread').length, 0);
  } finally { green.cleanup(); }

  setEngineRetryBackoff(10);
  const f = fixture([1]);
  try {
    f.lint(`[ "$n" -ge 2 ] && kill -TRAP $$\n${red([BOOT_1])}`);
    stubSettle(f.runner);
    await f.runner.start({ slug: 'demo', root: f.root, autonomy: 'keep-going' } as never);
    await f.runner.wait();
    const state = f.runner.current()!;
    assert.equal(state.halt?.kind, 'plan-lint', 'the first read\'s red stands');
    assert.deepEqual(state.halt!.issues, [BOOT_1]);
    const reread = journalled(f.events, 'phase.lint-reread');
    assert.equal(reread[0]!.decided, 'first');
    assert.match(String(reread[0]!.second), /^validation could not run/);
  } finally {
    setEngineRetryBackoff(ENGINE_RETRY_BACKOFF_MS);
    f.cleanup();
  }
});

test('LH-3: the lock-mirror wait follows the chain\'s tail, and gives up at its limit', async () => {
  type Settle = (this: { lockMirrors: Promise<void> }, ms: number) => Promise<boolean>;
  const settle = (Runner.prototype as unknown as { lockMirrorsSettled: Settle }).lockMirrorsSettled;
  const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

  assert.equal(await settle.call({ lockMirrors: Promise.resolve() }, 1_000), true, 'nothing in flight: settled at once');

  const self = { lockMirrors: delay(30) };
  // A mirror asked while the wait runs joins the chain — the wait must follow it.
  setTimeout(() => { self.lockMirrors = self.lockMirrors.then(() => delay(80)); }, 10);
  const started = Date.now();
  assert.equal(await settle.call(self, 5_000), true);
  assert.ok(Date.now() - started >= 100, `waited for the mirror that joined (${Date.now() - started} ms)`);

  const stuck = { lockMirrors: new Promise<void>(() => {}) };
  const at = Date.now();
  assert.equal(await settle.call(stuck, 60), false, 'a chain that never lands is given up on');
  assert.ok(Date.now() - at < 2_000);
});

/* ------------------------------------------------------------------ *
 * LH-4 — a red verdict's life in the service, and Recover (#487)
 * ------------------------------------------------------------------ */

const PLAN = `---
slug: alpha
created: 2026-08-06
status: active
phases: 3
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | schema | — | — | app | it works |
| 2 | cart api | 1 | — | app | it still works |
| 3 | checkout | 1 | — | app | it ships |

## Phases

### Phase 1 — schema
- **Size:** S
- **Verification:** \`true\`

### Phase 2 — cart api
- **Size:** S
- **Verification:** \`true\`

### Phase 3 — checkout
- **Size:** S
- **Verification:** \`true\`
`;

function realPlan(root: string): void {
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', 'alpha'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
}

function handoffFile(root: string, phase: number, title: string, opts: { status: string; dependsOn: number[]; boot?: boolean }): void {
  writeFileSync(join(root, 'docs', 'handoffs', 'alpha', `phase-0${phase}-${title}.md`), [
    '---', 'plan: docs/plans/alpha.md', `phase: ${phase}`, `title: ${title}`, `status: ${opts.status}`,
    `depends_on: [${opts.dependsOn.join(', ')}]`, '---', `# Phase ${phase} — ${title}`, '',
    '## What this phase did', 'It did the work it was asked to.', '',
    ...(opts.boot === false ? [] : ['## ▶ Start next phase(s)', 'Nothing to add.', '']),
  ].join('\n'), 'utf8');
}

/** The engine's scripts, copied, with a validate.sh that is red until `<scripts>/green` exists and counts its calls. */
function scriptsWithLint(): { scripts: string; calls: () => number; green: () => void; cleanup: () => void } {
  const scripts = mkdtempSync(join(tmpdir(), 'pc-linthalt-scripts-'));
  cpSync(join(SKILL_DIR, 'scripts'), scripts, { recursive: true });
  writeFileSync(join(scripts, 'validate.sh'), `#!/usr/bin/env bash
D="$(cd "$(dirname "$0")" && pwd)"
n=$(( $(cat "$D/calls" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$D/calls"
if [ -f "$D/green" ]; then echo "LINT OK: alpha — 3 phases"; echo "VALIDATE OK: alpha"; exit 0; fi
echo "LINT OK: alpha — 3 phases"
echo "  ✗ phase-02-cart-api.md: missing the '▶ Start next phase(s)' boot section" >&2
echo "VALIDATE FAIL: alpha — 1 handoff problem(s)" >&2
exit 1
`, 'utf8');
  chmodSync(join(scripts, 'validate.sh'), 0o755);
  return {
    scripts,
    calls: () => { try { return Number(readFileSync(join(scripts, 'calls'), 'utf8').trim()); } catch { return 0; } },
    green: () => writeFileSync(join(scripts, 'green'), ''),
    cleanup: () => rmSync(scripts, { recursive: true, force: true }),
  };
}

test('LH-4: a red verdict that RAN is asked again once it is older than RED_LINT_TTL_MS, with no file changed — past the engine\'s own cache too; `fresh` asks again at once; a green keeps its revision', async (t) => {
  const { Service } = await import('../server/service.ts');
  const { RED_LINT_TTL_MS } = await import('../server/service-live.ts');
  const root = mkdtempSync(join(tmpdir(), 'pc-linthalt-svc-'));
  const s = scriptsWithLint();
  realPlan(root);
  const svc = new Service({ port: 0, host: '127.0.0.1', open: false, scriptsDir: s.scripts, logFile: null } as never);
  (svc as unknown as { push: { announce: () => void } }).push.announce = () => {};
  assert.equal(svc.open(root).ok, true);
  const realNow = Date.now;
  t.after(() => {
    Date.now = realNow;
    void (svc as unknown as { close?: () => unknown }).close?.();
    rmSync(root, { recursive: true, force: true });
    s.cleanup();
  });

  const first = await svc.lint('alpha');
  assert.equal(first?.ok, false);
  assert.equal(first?.summary, 'VALIDATE FAIL: alpha — 1 handoff problem(s)');
  assert.equal(s.calls(), 1);
  assert.equal((await svc.lint('alpha'))?.ok, false);
  assert.equal(s.calls(), 1, 'inside its life the red is the answer — the machine is not asked on every request');

  // Past RED_LINT_TTL_MS and inside the engine cache's own ten minutes: asked again.
  Date.now = () => realNow() + RED_LINT_TTL_MS + 1_000;
  assert.equal((await svc.lint('alpha'))?.ok, false);
  assert.equal(s.calls(), 2, 'a red older than RED_LINT_TTL_MS is asked again with no file changed');

  // `fresh` over a held red: asked at once — and now the plan reads clean.
  s.green();
  const fresh = await svc.lint('alpha', { fresh: true });
  assert.equal(fresh?.ok, true, String(fresh?.summary));
  assert.equal(s.calls(), 3);

  // A green verdict keeps its revision, however old.
  Date.now = () => realNow() + 4 * RED_LINT_TTL_MS;
  assert.equal((await svc.lint('alpha'))?.ok, true);
  assert.equal((await svc.lint('alpha', { fresh: true }))?.ok, true);
  assert.equal(s.calls(), 3, 'fresh re-runs over a held RED only');
});

test('LH-4: Recover over a plan-lint halt asks the lint afresh before it answers — a held red does not answer for a plan that reads clean now', async (t) => {
  const { Service } = await import('../server/service.ts');
  const root = mkdtempSync(join(tmpdir(), 'pc-linthalt-recover-'));
  const s = scriptsWithLint();
  realPlan(root);
  handoffFile(root, 1, 'schema', { status: 'complete', dependsOn: [] });
  handoffFile(root, 2, 'cart-api', { status: 'complete', dependsOn: [1] });
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: true, scriptsDir: s.scripts, logFile: null,
  } as never);
  (svc as unknown as { push: { announce: () => void } }).push.announce = () => {};
  assert.equal(svc.open(root).ok, true);
  t.after(() => {
    svc.close();
    rmSync(root, { recursive: true, force: true });
    s.cleanup();
  });
  const started: unknown[] = [];
  (svc as unknown as Record<string, unknown>).startRun = async (slug: string, options: unknown) => { started.push({ slug, options }); return null; };
  const asked: unknown[] = [];
  const realLint = svc.lint.bind(svc);
  (svc as unknown as Record<string, unknown>).lint = (slug: string, opts?: { fresh?: boolean }) => { asked.push(opts ?? {}); return realLint(slug, opts); };

  // The halt, and the red the service already holds for this revision.
  const state = newRun({ slug: 'alpha', root });
  state.status = 'halted';
  state.stoppedBy = 'system';
  state.activePhase = 2;
  state.halt = { at: new Date().toISOString(), reason: 'phase 2 left the plan failing validate.sh: VALIDATE FAIL: alpha — 1 handoff problem(s)', phase: 2, kind: 'plan-lint' };
  phaseRecord(state, 1).status = 'done';
  state.finishedReason = state.halt.reason;
  const two = phaseRecord(state, 2);
  two.status = 'failed';
  two.attempts = 1;
  two.verification = { ok: true, reason: '1 command green', notRun: [], ran: [{ command: 'true', ok: true, code: 0, ms: 1, output: '' }] } as never;
  two.lint = { ok: false, summary: 'VALIDATE FAIL: alpha — 1 handoff problem(s)', issues: ['✗ phase-02-cart-api.md: missing the \'▶ Start next phase(s)\' boot section'] };
  saveRun(state);
  assert.equal((await realLint('alpha'))?.ok, false, 'the red is held');
  const before = s.calls();

  s.green(); // nothing in the plan changed; the engine now reads it clean
  const report = await svc.recoverPlan('alpha', { by: 'operator', door: 'operator' } as never);
  assert.ok(asked.some((opts) => (opts as { fresh?: boolean }).fresh === true), `Recover asked fresh: ${JSON.stringify(asked)}`);
  assert.ok(s.calls() > before, 'validate.sh ran again for the press');
  assert.ok(report.steps.some((step) => /lints clean/.test(step)), `${report.outcome}: ${report.steps.join(' | ')} — ${report.detail}`);
  assert.equal(loadRun(root, 'alpha', state.id, null)!.halt, null, 'the stop the fresh lint answered is gone');
  const journal = readFileSync(join(runDir(root, 'alpha'), `run-${state.id}.jsonl`), 'utf8');
  assert.match(journal, /"step":"lint-clean"/);
});

/* ------------------------------------------------------------------ *
 * LH-5 — #510's fixture
 * ------------------------------------------------------------------ */

for (const [label, leaseFromNow] of [['live', 3600], ['lapsed', -60]] as const) {
  test(`LH-5: phase A's in-progress handoff lacks the boot section (its lock ${label}) and phase B finishes green — B is done, nothing halts or is charged, the skip names A, and A carries the line`, async () => {
    const f = fixture([1]);
    try {
      sibling(f.root, { leaseFromNow, boot: false });
      f.lint(red([BOOT_2]));
      stubSettle(f.runner);
      await f.runner.start({ slug: 'demo', root: f.root, autonomy: 'keep-going' } as never);
      await f.runner.wait();

      const state = f.runner.current()!;
      assert.equal(state.phases['1']!.status, 'done', 'a green phase is never failed for another phase\'s handoff');
      assert.ok(!state.halt, `no halt: ${state.halt?.reason}`);
      assert.equal(state.consecutiveFailures, 0);
      assert.equal(journalled(f.events, 'run.failure-charged').length, 0);
      const skipped = journalled(f.events, 'phase.lint-sibling-skipped');
      assert.equal(skipped.length, 1);
      assert.deepEqual(skipped[0]!.siblings, [2]);
      assert.deepEqual(skipped[0]!.issues, [BOOT_2]);
      assert.deepEqual(skipped[0]!.live, label === 'live' ? [2] : []);
      assert.equal(skipped[0]!.summary, 'VALIDATE FAIL: demo — 1 handoff problem(s)');
      const warning = state.phases['2']!.lintWarning!;
      assert.deepEqual(warning.lines, [BOOT_2]);
      assert.equal(warning.by, 1);
      assert.ok(Date.parse(warning.at) > 0);
      assert.equal(state.phases['1']!.lint?.ok, true, 'B\'s own record does not read as blocked on the lint');
      assert.match(state.phases['1']!.lint!.summary, /none of it this phase's: phase 2's handoff/);
    } finally { f.cleanup(); }
  });
}

test('LH-5: a problem in B\'s own handoff beside A\'s still halts plan-lint, and so does an undefined dependency in the plan', async () => {
  const own = fixture([1]);
  try {
    sibling(own.root, { leaseFromNow: 3600, boot: false });
    own.lint(red([BOOT_2, BOOT_1]));
    stubSettle(own.runner);
    await own.runner.start({ slug: 'demo', root: own.root, autonomy: 'keep-going' } as never);
    await own.runner.wait();
    const state = own.runner.current()!;
    assert.equal(state.halt?.kind, 'plan-lint');
    assert.deepEqual(state.halt!.issues, [BOOT_1, BOOT_2], 'its own line first');
    assert.match(state.halt!.reason, /— ✗ phase-01-alpha\.md: missing the '▶ Start next phase\(s\)' boot section; ✗ phase-02-beta\.md/);
    assert.equal(state.phases['1']!.status, 'failed');
  } finally { own.cleanup(); }

  const plan = fixture([1]);
  try {
    plan.lint([
      `echo ${JSON.stringify(SCAFFOLD_2)} >&2`,
      'echo "phase 3: depends on undefined phase 9" >&2',
      'echo "LINT FAIL: demo (2 issue[s])" >&2',
      'exit 1',
    ].join('\n'));
    stubSettle(plan.runner);
    await plan.runner.start({ slug: 'demo', root: plan.root, autonomy: 'keep-going' } as never);
    await plan.runner.wait();
    const state = plan.runner.current()!;
    assert.equal(state.halt?.kind, 'plan-lint', 'the plan\'s structure is everyone\'s');
    assert.deepEqual(state.halt!.issues, ['phase 3: depends on undefined phase 9', SCAFFOLD_2]);
  } finally { plan.cleanup(); }
});

test('LH-5: a LINT FAIL naming only a sibling\'s scaffold stops validate.sh before the handoff checks — so the finishing phase\'s own handoff is read by itself, and charged when it is broken', async () => {
  const f = fixture([1]);
  try {
    f.lint([
      'if [ "${2:-}" = "--phase" ]; then',
      `  echo ${JSON.stringify(`  ${BOOT_1}`)} >&2`,
      '  echo "VALIDATE FAIL: demo phase 1 — 1 handoff problem(s)" >&2',
      '  exit 1',
      'fi',
      `echo ${JSON.stringify(SCAFFOLD_2)} >&2`,
      'echo "LINT FAIL: demo (1 issue[s])" >&2',
      'exit 1',
    ].join('\n'));
    stubSettle(f.runner);
    await f.runner.start({ slug: 'demo', root: f.root, autonomy: 'keep-going' } as never);
    await f.runner.wait();
    const state = f.runner.current()!;
    assert.equal(state.halt?.kind, 'plan-lint');
    assert.deepEqual(state.halt!.issues, [BOOT_1, SCAFFOLD_2]);
    assert.match(state.halt!.reason, /VALIDATE FAIL: demo phase 1 — 1 handoff problem\(s\) — ✗ phase-01-alpha\.md/);
    assert.equal(f.calls(), 3, 'two reads of the plan, then phase 1\'s handoff alone');
  } finally { f.cleanup(); }

  const clean = fixture([1]);
  try {
    clean.lint([
      'if [ "${2:-}" = "--phase" ]; then echo "VALIDATE OK: demo phase 1"; exit 0; fi',
      `echo ${JSON.stringify(SCAFFOLD_2)} >&2`,
      'echo "LINT FAIL: demo (1 issue[s])" >&2',
      'exit 1',
    ].join('\n'));
    stubSettle(clean.runner);
    await clean.runner.start({ slug: 'demo', root: clean.root, autonomy: 'keep-going' } as never);
    await clean.runner.wait();
    const state = clean.runner.current()!;
    assert.ok(!state.halt, `no halt: ${state.halt?.reason}`);
    assert.equal(state.phases['1']!.status, 'done');
    assert.deepEqual(state.phases['2']!.lintWarning?.lines, [SCAFFOLD_2]);
  } finally { clean.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * LH-6 — the next lint that no longer names A clears A's warning
 * ------------------------------------------------------------------ */

test('LH-6: the next post-finish lint that no longer names phase A clears A\'s lintWarning', async () => {
  // Phases 1 and 3 are driven in turn; phase 2 (A) is a sibling this run never boards.
  let warnedAtSkip: { lines?: string[]; by?: number } | null = null;
  const f = fixture([1, 3], (event, data) => {
    // The skip is journalled once the warning is written: read A's record there.
    if (event === 'run:journal' && data.event === 'phase.lint-sibling-skipped') {
      warnedAtSkip = f.runner.current()?.phases['2']?.lintWarning ?? null;
    }
  });
  try {
    sibling(f.root, { leaseFromNow: -60, boot: false });
    // Red over A's handoff until phase 3 is done — A's session mended it in between.
    f.lint(`if grep -qx 3 "$S/done"; then echo "VALIDATE OK: demo"; exit 0; fi\n${red([BOOT_2])}`);
    stubSettle(f.runner);
    await f.runner.start({ slug: 'demo', root: f.root, autonomy: 'keep-going' } as never);
    await f.runner.wait();

    const state = f.runner.current()!;
    assert.equal(state.phases['1']!.status, 'done');
    assert.equal(state.phases['3']!.status, 'done');
    assert.ok(!state.halt, `no halt: ${state.halt?.reason}`);
    assert.deepEqual((warnedAtSkip as { lines?: string[]; by?: number } | null)?.lines, [BOOT_2], 'phase 1\'s finish put the line on A');
    assert.equal((warnedAtSkip as { by?: number } | null)?.by, 1);
    assert.equal(state.phases['2']!.lintWarning, undefined, 'phase 3\'s finish read a lint that no longer names A, and cleared it');
    assert.equal(journalled(f.events, 'phase.lint-sibling-skipped').length, 1);
  } finally { f.cleanup(); }
});
