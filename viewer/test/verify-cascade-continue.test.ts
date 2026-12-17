/**
 * A verdict names what ran (steady-console phase 17, #422).
 *
 * ai-builder-v7's verification stopped at its third line — a pytest red its
 * baseline already had — and the five lines after it, `task verify:local`
 * among them, were "skipped after an earlier command failed". The red was
 * inherited, so the phase passed: `done`, over lines nobody ran.
 *
 * VC-1  the pass goes on past a red the verdict does not call the phase's own
 *       — an inherited red, a line the machine could not run — and runs every
 *       line after it; `phase.verify-continued {after, lines}` says so
 * VC-2  an own red among the lines run after it still fails the phase
 * VC-3  no `phase.done` while a line still reads CASCADE_SKIP_REASON: the
 *       guard parks the run `needs-human`, charges nothing, and names the
 *       lines that never ran
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CASCADE_SKIP_REASON, verifyPhase, type VerifyOptions } from '../server/runner/verify.ts';
import { Runner } from '../server/runner/runner.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { continuedSummary } from '../server/runner/runner-attempt.ts';
import type { RunState, VerifySummary } from '../server/runner/state.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pc-vc-')));
  TRASH.push(dir);
  return dir;
}

/** Eight lines; `red` names the ones that exit 1 — each prints the same failing test every run. */
function eightLines(dir: string, red: number[]): string {
  for (let n = 1; n <= 8; n += 1) {
    writeFileSync(join(dir, `line${n}.sh`), red.includes(n)
      ? `#!/bin/bash\necho "FAILED tests/test_${n}.py::test_line_${n} - assert False"\nexit 1\n`
      : `#!/bin/bash\necho "line ${n} green"\n`, { mode: 0o755 });
  }
  return Array.from({ length: 8 }, (_, i) => `- \`bash line${i + 1}.sh\``).join('\n');
}

test('VC-1: verifyPhase goes on past a red its caller does not call the phase\'s own — every line after it runs', async () => {
  const dir = scratch();
  const text = eightLines(dir, [3]);
  const stopped = await verifyPhase(text, { cwd: dir, timeoutMs: 30_000 });
  assert.equal(stopped.notRun.filter((entry) => entry.reason === CASCADE_SKIP_REASON).length, 5, 'without the word, the pass stops as it always did');

  const asked: string[] = [];
  const summary = await verifyPhase(text, {
    cwd: dir, timeoutMs: 30_000, retryRed: () => false,
    continuePast: (row) => { asked.push(row.command); return true; },
  });
  assert.deepEqual(asked, ['bash line3.sh'], 'asked once, about the red');
  assert.deepEqual(summary.ran.map((row) => row.command), Array.from({ length: 8 }, (_, i) => `bash line${i + 1}.sh`), 'lines 4–8 ran');
  assert.equal(summary.notRun.length, 0);
  assert.deepEqual(summary.continued, [{ after: 'bash line3.sh', lines: 5 }]);
  assert.match(summary.reason, /the pass went on past it — 5 more lines ran/);
  assert.equal(summary.ok, false, 'the red stands on the record');
});

test('VC-1: two runs of a pass that went on fold into one record — the second pass\'s lines, and what is still left', () => {
  const first: VerifySummary = {
    ok: false, reason: '`bash line3.sh` exited 1', ran: [{ command: 'bash line3.sh', ok: false, code: 1, ms: 1, output: '' }],
    notRun: [{ text: 'bash line4.sh', reason: CASCADE_SKIP_REASON }, { text: 'a prose check', reason: 'not a command' }],
  };
  const more: VerifySummary = { ok: true, reason: '1 command green', ran: [{ command: 'bash line4.sh', ok: true, code: 0, ms: 1, output: '' }], notRun: [{ text: 'a prose check', reason: 'not a command' }] };
  const merged = continuedSummary(first, more, 'bash line3.sh');
  assert.deepEqual(merged.ran.map((row) => row.command), ['bash line3.sh', 'bash line4.sh']);
  assert.deepEqual(merged.notRun, [{ text: 'a prose check', reason: 'not a command' }], 'the skipped line ran; the prose stands once');
  assert.deepEqual(merged.continued, [{ after: 'bash line3.sh', lines: 1 }]);
  assert.equal(merged.ok, false);
});

/* ------------------------------------------------------------------ *
 * The runner: a git repository, one phase, the real verifier
 * ------------------------------------------------------------------ */

function repo(): { root: string; scripts: string } {
  const root = scratch();
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done\n');
  // A superproject: measured and verified in place, so the lines read this tree.
  writeFileSync(join(root, '.gitmodules'), '');
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/bin/bash
case "$2" in
  --memory-block) if [ -f "${root}/.done" ]; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scripts, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scripts, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  return { root, scripts };
}

function base(root: string): void {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
}

function events(root: string, state: RunState): { event: string; data: Record<string, unknown> }[] {
  const file = journalFile(root, state.slug, state.id);
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
}

const session = (root: string, then?: () => void) => async () => {
  then?.();
  writeFileSync(join(root, '.done'), '');
  return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
};

test('VC-1: an inherited red third line — the run goes on to lines 4–8, journals phase.verify-continued, and the phase passes on its own work', async () => {
  const h = repo();
  const text = eightLines(h.root, [3]);
  base(h.root);
  const runner = new Runner({ scriptsDir: h.scripts, verifyBaseline: () => true, spawn: session(h.root), verificationText: () => text } as never);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  const record = state.phases['1'];
  assert.equal(record.status, 'done', record.note ?? '');
  assert.deepEqual([...new Set(record.verification?.ran.map((row) => row.command))].length, 8, 'every line ran');
  assert.ok(!record.verification?.notRun.some((entry) => entry.reason === CASCADE_SKIP_REASON));
  const continued = events(h.root, state).filter((entry) => entry.event === 'phase.verify-continued');
  assert.deepEqual(continued.map((entry) => entry.data), [{ after: 'bash line3.sh', lines: 5 }]);
  assert.deepEqual(record.verification?.inherited?.map((red) => red.failures), [['tests/test_3.py::test_line_3']]);
});

test('VC-1: a line the machine could not run goes on too — the pass reads it unproven and runs the rest', async () => {
  const h = repo();
  const text = eightLines(h.root, []);
  writeFileSync(join(h.root, 'line2.sh'), '#!/bin/bash\necho "PRECONDITION FAILED: the dev database is not up"\nexit 1\n', { mode: 0o755 });
  base(h.root);
  const runner = new Runner({ scriptsDir: h.scripts, spawn: session(h.root), verificationText: () => text } as never);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  const record = state.phases['1'];
  assert.equal(record.status, 'done', record.note ?? '');
  assert.equal(record.verification?.ran.length, 8, 'never retried, and every line after it ran');
  assert.deepEqual(record.verification?.unproven?.map((row) => row.command), ['bash line2.sh']);
  assert.deepEqual(events(h.root, state).filter((entry) => entry.event === 'phase.verify-continued').map((entry) => entry.data),
    [{ after: 'bash line2.sh', lines: 6 }]);
});

test('VC-2: an own red among the lines run after an inherited one fails the phase', async () => {
  const h = repo();
  const text = eightLines(h.root, [3]);
  base(h.root);
  // The session breaks line 6 — a red the base tree did not have.
  const runner = new Runner({
    scriptsDir: h.scripts, verifyBaseline: () => true, verificationText: () => text,
    spawn: session(h.root, () => {
      writeFileSync(join(h.root, 'line6.sh'), '#!/bin/bash\necho "FAILED tests/test_6.py::test_new - assert False"\nexit 1\n', { mode: 0o755 });
    }),
  } as never);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  const record = state.phases['1'];
  assert.notEqual(record.status, 'done');
  const names = events(h.root, state).map((entry) => entry.event);
  assert.ok(!names.includes('phase.done'));
  const ran = new Set(record.verification?.ran.map((row) => row.command));
  assert.ok(ran.has('bash line6.sh'), 'line 6 ran: the pass went on past the inherited line 3');
  assert.ok(!ran.has('bash line7.sh'), 'and stopped at the red that is the phase\'s own');
});

test('VC-3: no phase.done while a line still reads "skipped after an earlier command failed"', async () => {
  const h = repo();
  base(h.root);
  // A verifier that cascades whatever it is told — the guard is the last word.
  const cascading = async (_text: string, opts: VerifyOptions): Promise<VerifySummary> => {
    if (opts.purpose === 'baseline') return { ok: true, reason: 'green', notRun: [], ran: [{ command: 'bash line1.sh', ok: true, code: 0, ms: 1, output: '' }] };
    return {
      ok: false, reason: '`bash line1.sh` exited 1',
      ran: [{ command: 'bash line1.sh', ok: false, code: 1, ms: 1, output: 'PRECONDITION FAILED', environment: 'PRECONDITION FAILED' }],
      notRun: [{ text: 'bash line2.sh', reason: CASCADE_SKIP_REASON }],
      unproven: [{ command: 'bash line1.sh', why: 'PRECONDITION FAILED' }],
    };
  };
  const runner = new Runner({
    scriptsDir: h.scripts, spawn: session(h.root), verify: cascading,
    verificationText: () => '- `bash line1.sh`\n- `bash line2.sh`',
  } as never);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  const names = events(h.root, state).map((entry) => entry.event);
  assert.ok(!names.includes('phase.done'), names.join(', '));
  assert.notEqual(state.phases['1'].status, 'done');
  assert.match(state.phases['1'].note ?? '', /never ran/);
  assert.deepEqual(state.consecutiveFailures, 0, 'not charged');
});
