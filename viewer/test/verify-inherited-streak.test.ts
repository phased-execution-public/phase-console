/**
 * A line three phases in a row left unverified raises one item
 * (steady-console phase 17, N-32 — issue #610).
 *
 * The hub's run carried `task verify:local` inherited through phase after
 * phase: every verdict was honest about it — "inherited, not charged" — and
 * nobody was ever told that no phase had verified it for a day.
 *
 * IS-1  three consecutive verdicts of one run that leave the same line
 *       inherited or unproven raise ONE `run.verify-inherited-streak {command,
 *       phases, first}` and ONE Your turn heads-up naming the line, the three
 *       phases and where its first red was read; a fourth adds no item
 * IS-2  a verdict that reads it green, charges it, or a waiver clears it; a
 *       closed plan's run shows none
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { countUnverified, newRun, UNVERIFIED_STREAK, type RunState, type VerifySummary } from '../server/runner/state.ts';
import { foldCommand, type VerifyOptions } from '../server/runner/verify.ts';
import { Runner } from '../server/runner/runner.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { unverifiedHeadsUp } from '../server/service.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

const LINE = 'task verify:local';
const AT = (n: number) => `2026-12-12T0${n}:00:00.000Z`;

test('IS-1: three verdicts in a row raise the line once — a fourth adds nothing, and the same phase verified again counts once', () => {
  const state = newRun({ slug: 'demo', root: '/tmp/none' });
  assert.equal(UNVERIFIED_STREAK, 3);
  const unverified = (source: 'baseline' | 'verdict' = 'baseline') => [{ command: LINE, state: 'unverified' as const, source }];
  assert.deepEqual(countUnverified(state, 4, AT(1), unverified(), foldCommand), []);
  assert.deepEqual(countUnverified(state, 4, AT(2), unverified(), foldCommand), [], 'phase 4 verified again: still one phase');
  assert.deepEqual(countUnverified(state, 5, AT(3), unverified('verdict'), foldCommand), []);
  const raised = countUnverified(state, 6, AT(4), unverified(), foldCommand);
  assert.deepEqual(raised.map((line) => [line.command, line.phases, line.first]), [[LINE, [4, 5, 6], { phase: 4, at: AT(1), source: 'baseline' }]]);
  assert.deepEqual(countUnverified(state, 7, AT(5), unverified(), foldCommand), [], 'a fourth phase raises nothing new');
  assert.deepEqual(state.unverifiedLines?.[foldCommand(LINE)]?.phases, [4, 5, 6, 7]);
});

test('IS-2: green, charged or waived settles the line — its streak starts again from nothing', () => {
  const state = newRun({ slug: 'demo', root: '/tmp/none' });
  const reading = (s: 'unverified' | 'settled') => [{ command: LINE, state: s }];
  countUnverified(state, 1, AT(1), reading('unverified'), foldCommand);
  countUnverified(state, 2, AT(2), reading('unverified'), foldCommand);
  countUnverified(state, 3, AT(3), reading('settled'), foldCommand);
  assert.equal(state.unverifiedLines, undefined, 'one settled verdict drops it');
  countUnverified(state, 4, AT(4), reading('unverified'), foldCommand);
  countUnverified(state, 5, AT(5), reading('unverified'), foldCommand);
  assert.deepEqual(countUnverified(state, 6, AT(6), [], foldCommand), [], 'a verdict that never ran the line says nothing of it');
  assert.equal((state.unverifiedLines as RunState['unverifiedLines'])?.[foldCommand(LINE)]?.phases.length, 2);
});

test('IS-1/IS-2: the heads-up names the line, the phases and the first red — once, and never for a closed plan', () => {
  const state = newRun({ slug: 'demo', root: '/tmp/none' });
  for (const phase of [4, 5, 6]) countUnverified(state, phase, AT(phase - 3), [{ command: LINE, state: 'unverified', source: 'baseline' }], foldCommand);
  const items = unverifiedHeadsUp(state);
  assert.equal(items.length, 1);
  assert.match(items[0]!.id, /^unverified-[0-9a-f]{12}$/);
  assert.match(items[0]!.what, /`task verify:local`/);
  assert.match(items[0]!.what, /phases 4, 5 and 6/);
  assert.match(items[0]!.what, /first red was read on phase 4's baseline at 2026-12-12 01:00Z/);
  countUnverified(state, 7, AT(5), [{ command: LINE, state: 'unverified' }], foldCommand);
  assert.equal(unverifiedHeadsUp(state).length, 1, 'a fourth phase adds no item');
  assert.equal(unverifiedHeadsUp(state)[0]!.id, items[0]!.id, 'the same item');
  assert.deepEqual(unverifiedHeadsUp(state, true), [], 'a closed plan shows none');
  countUnverified(state, 8, AT(6), [{ command: LINE, state: 'settled' }], foldCommand);
  assert.deepEqual(unverifiedHeadsUp(state), [], 'green clears it');
});

/* ------------------------------------------------------------------ *
 * The run: three phases, each verdict leaving the line inherited
 * ------------------------------------------------------------------ */

test('IS-1: a run whose three phases each inherit the line journals ONE run.verify-inherited-streak', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-is-')));
  TRASH.push(root);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done-*\n');
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/bin/bash
case "$2" in
  --memory-block)
    d=""; r=""
    for p in 1 2 3 4; do if [ -f "${root}/.done-$p" ]; then d="$d$p,"; else r="$r$p,"; fi; done
    echo "done: \${d%,}"; echo "in-progress: "; echo "stuck: "; echo "ready: \${r%,}"; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scripts, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scripts, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'base'], { cwd: root });
  const red: VerifySummary = {
    ok: false, reason: `\`${LINE}\` exited 1`, notRun: [],
    ran: [{ command: LINE, ok: false, code: 1, ms: 5, output: 'FAILED tests/test_a.py::test_one', failures: ['tests/test_a.py::test_one'] }],
  };
  const runner = new Runner({
    scriptsDir: scripts,
    verifyBaseline: () => true,
    spawn: async (req: { prompt?: string }) => {
      const phase = Number(/BOOT phase (\d+)/.exec(req.prompt ?? '')?.[1]);
      writeFileSync(join(root, `.done-${phase}`), '');
      return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: `sid-${phase}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    verify: async (_text: string, _opts: VerifyOptions) => red,
    verificationText: () => `\`${LINE}\``,
  } as never);
  const state: RunState = await runner.start({ slug: 'demo', root, autonomy: 'keep-going' } as never);
  await runner.wait();
  for (const phase of ['1', '2', '3', '4']) assert.equal(state.phases[phase]?.status, 'done', `phase ${phase}: ${state.phases[phase]?.note ?? ''}`);
  const file = journalFile(root, state.slug, state.id);
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string; data: Record<string, unknown> }) : [];
  const streak = lines.filter((line) => line.event === 'run.verify-inherited-streak');
  assert.equal(streak.length, 1, 'once — the fourth phase adds nothing');
  assert.equal(streak[0]!.data.command, LINE);
  assert.equal((streak[0]!.data.phases as number[]).length, 3);
  assert.equal((streak[0]!.data.first as { source: string }).source, 'baseline');
  assert.equal(unverifiedHeadsUp(state).length, 1);
});
