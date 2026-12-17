/**
 * steady-console phase 7, N-64 (#642) — a git read that is cut or fails is never
 * "no changes".
 *
 * `git status` in a 13 GB worktree is cut at its 5 s ceiling. The old `gitRead`
 * answered `''` for that, `evidenceFor` skipped the row, and the approval card
 * showed a person nothing, which reads as a clean tree. The phase report's
 * `gitPorcelain` did the same. Both now answer phase 2's shape (the text, or
 * unreadable with `timedOut` and the stderr tail), and the card and the report
 * say "could not be read".
 *
 * The cut is real: a `git` that sleeps sits first on PATH and the seam
 * `setGitEvidenceTimeout` shortens the ceiling, so the shell seam kills it.
 */

import './state-sandbox.ts';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

import { SLUG, harness, saveRun } from './turn-harness.ts';

const core = await import('../server/service-core.ts');
const { newRun, phaseRecord } = await import('../server/runner/state.ts');
const { recoveryPrompt } = await import('../server/recovery.ts');

type Row = { label: string; body: string };

/** A `git` that never answers `status`, first on PATH for the one test. */
function slowGit(): { restore: () => void } {
  const bin = mkdtempSync(join(tmpdir(), 'pc-n64-bin-'));
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" status "*) exec sleep 30;; esac\nexec ${real} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${before}`;
  core.setGitEvidenceTimeout(300);
  return {
    restore: () => {
      process.env.PATH = before;
      core.setGitEvidenceTimeout(null);
      rmSync(bin, { recursive: true, force: true });
    },
  };
}

test('N-64: a git status cut at its ceiling puts "could not be read" on the approval card, never an empty tree', async () => {
  const lane = mkdtempSync(join(tmpdir(), 'pc-n64-lane-'));
  const h = harness();
  const slow = slowGit();
  try {
    execFileSync('git', ['init', '-q', lane]);
    writeFileSync(join(lane, 'changed.txt'), 'x\n');
    const evidenceFor = (h.svc as unknown as { evidenceFor(phase: number, at: object): Promise<Row[]> }).evidenceFor;
    const run = { root: lane, workRoot: lane, phases: {} };
    const evidence = await evidenceFor.call(h.svc, 3, { run });
    const tree = evidence.find((e) => e.label === 'Working tree');
    assert.ok(tree, `the row still exists: ${JSON.stringify(evidence)}`);
    assert.match(tree.body, /could not be read/);
    assert.match(tree.body, /`git status` was cut after \d+ s/);
    // The diff read is not slowed: its own row is the real answer, not unreadable.
    assert.ok(!evidence.some((e) => e.label === 'Uncommitted changes' && /could not be read/.test(e.body)));
  } finally {
    slow.restore();
    h.cleanup();
    rmSync(lane, { recursive: true, force: true });
  }
});

test('N-64: a failed git read is unreadable with its reason, and a good one is the text', async () => {
  const notRepo = mkdtempSync(join(tmpdir(), 'pc-n64-plain-'));
  try {
    const failed = await core.gitRead(notRepo, ['status', '--short']);
    assert.equal(failed.kind, 'unreadable');
    if (failed.kind === 'unreadable') {
      assert.equal(failed.unreadable.timedOut, false);
      assert.match(core.describeGitUnreadable(failed.unreadable), /`git status` failed \(exit \d+\)/);
    }
    execFileSync('git', ['init', '-q', notRepo]);
    assert.deepEqual(await core.gitRead(notRepo, ['status', '--short']), { kind: 'ok', text: '' });
  } finally { rmSync(notRepo, { recursive: true, force: true }); }
});

test('N-64: the phase report says "could not be read" for a cut git status, never clean', async () => {
  const h = harness();
  const slow = slowGit();
  try {
    execFileSync('git', ['init', '-q', h.root]);
    const state = newRun({ slug: SLUG, root: h.root, onlyPhases: [1] } as never);
    phaseRecord(state, 1).status = 'failed';
    saveRun(state);
    const diagnosis = await h.svc.phaseDiagnosis(SLUG, 1);
    assert.ok(diagnosis, 'the diagnosis is built');
    assert.match(diagnosis.workingTreeUnreadable ?? '', /`git status` was cut after \d+ s/);
    assert.deepEqual(diagnosis.workingTree, []);
    const text = recoveryPrompt({
      class: 'halted-verification', slug: SLUG, phase: 1, runId: state.id, scriptsDir: '/s', skillId: 'phased-execution',
      runStatus: 'halted', haltReason: 'x', newOwner: 'console/recover-p1', board: [], diagnosis,
    } as never);
    assert.match(text, /Working tree — could not be read: `git status` was cut/);
  } finally {
    slow.restore();
    h.cleanup();
  }
});
