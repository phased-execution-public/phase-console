/**
 * The console audits every tree under the run's root, and cleans its own stale
 * index locks (steady-console phase 24, #534, N-29).
 *
 * The audits after a session — unpushed work, planted configuration, the
 * origin pins, the orphan index locks — read only the trees the phase's scope
 * named, so a session's commit in another repository of the run's checkout
 * went unreported and unpushed; and an empty `index.lock` the console's own
 * git left in its mirror halted the lane for a person to delete. Over a real
 * superproject whose phase scope is `sub-a`:
 *
 *   RA-1  a session's commit in `sub-b` (out of scope, a branch with no
 *         upstream) is journalled `phase.unpushed` with `outOfScope: true`, and
 *         `sub-c`, out of scope with unpushed work its HEAD already held before
 *         the session, is not reported;
 *   RA-2  a guarded key planted in `sub-b`'s config halts `run-tree-config`, and
 *         so does one planted in a NESTED submodule — every tree is read;
 *   RA-3  a 0-byte `index.lock` ten minutes old in the run's own tree that
 *         nothing holds is removed before the session boards, journalled
 *         `phase.index-lock-removed {path, tree, ageMinutes}`;
 *   RA-4  a non-empty lock, a held one, one whose holder read failed, and one
 *         in the shared checkout each still halt `run-tree-locked`;
 *   RA-5  `auditTreesOf` and `removableIndexLock`, read directly.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { auditTreesOf, configTreesOf } from '../server/git-guard.ts';
import { setFileHoldersReader, type FileHolders } from '../server/pid.ts';
import { Runner } from '../server/runner/runner.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { INDEX_LOCK_ORPHAN_MS, indexDirOf, removableIndexLock } from '../server/runner/worktree.ts';

const ENV = {
  ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();
const SUBMODULE = ['-c', 'protocol.file.allow=always'];

function repo(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

/** A superproject with `sub-a` (the phase's scope), `sub-b` (holding a nested `inner`) and `sub-c`. */
function superproject(): { base: string; root: string } {
  const base = mkdtempSync(join(tmpdir(), 'pc-run-tree-audit-'));
  const inner = repo(join(base, 'src-inner'), { 'i.txt': 'i\n' });
  const b = repo(join(base, 'src-b'), { 'b.txt': 'b\n' });
  git(b, ...SUBMODULE, 'submodule', 'add', '-q', inner, 'inner');
  git(b, 'commit', '-qm', 'inner');
  const a = repo(join(base, 'src-a'), { 'a.txt': 'a\n' });
  const c = repo(join(base, 'src-c'), { 'c.txt': 'c\n' });
  const root = repo(join(base, 'root'), { 'README.md': 'r\n', 'docs/plans/demo.md': '# demo\n', '.gitignore': 'scripts/\n.done-1\n' });
  for (const [name, src] of [['sub-a', a], ['sub-b', b], ['sub-c', c]] as const) git(root, ...SUBMODULE, 'submodule', 'add', '-q', src, name);
  git(root, ...SUBMODULE, 'submodule', 'update', '-q', '--init', '--recursive');
  git(root, 'commit', '-qm', 'subs');
  // `sub-c` carries unpushed work from BEFORE the session: out of scope, its HEAD does not move.
  git(join(root, 'sub-c'), 'checkout', '-qb', 'pe/demo');
  writeFileSync(join(root, 'sub-c', 'earlier.txt'), 'earlier\n');
  git(join(root, 'sub-c'), 'add', 'earlier.txt');
  git(join(root, 'sub-c'), 'commit', '-qm', 'earlier');
  git(join(root, 'sub-b'), 'checkout', '-qb', 'pe/demo');
  return { base, root };
}

function stubScripts(root: string): string {
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  writeFileSync(join(scriptsDir, 'phase-graph.sh'), `#!/bin/bash
S="${root}"
case "$2" in
  --memory-block)
    if [ -f "$S/.done-1" ]; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  return scriptsDir;
}

type Line = { event: string; phase?: number; data: Record<string, unknown> };

/** One run of phase 1 over `root`, scope `sub-a`, whose session does `act`. */
async function runOnce(root: string, act: (root: string) => void, own?: string[]): Promise<{
  state: Awaited<ReturnType<Runner['start']>>; lines: Line[]; spawned: number;
}> {
  const scriptsDir = stubScripts(root);
  let spawned = 0;
  const runner = new Runner({
    scriptsDir,
    phaseScope: async () => ['sub-a'],
    spawn: async () => {
      spawned += 1;
      act(root);
      writeFileSync(join(root, '.done-1'), '');
      return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: 'sid-ra', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
    verificationText: () => '`true`',
  } as never);
  // The run's own trees: a mirror this fixture stands in for (N-29).
  if (own) (runner as unknown as { ownTreeRoots: () => string[] }).ownTreeRoots = () => own;
  const state = await runner.start({ slug: 'demo', root, autonomy: 'keep-going' } as never);
  await runner.wait();
  const file = journalFile(root, state.slug, state.id);
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) : [];
  return { state, lines, spawned };
}

test('RA-1 (#534): a commit in an out-of-scope tree is journalled phase.unpushed with outOfScope: true; an out-of-scope tree whose HEAD did not move is not', async () => {
  const { base, root } = superproject();
  try {
    const { lines } = await runOnce(root, (r) => {
      writeFileSync(join(r, 'sub-b', 'work.txt'), 'work\n');
      git(join(r, 'sub-b'), 'add', 'work.txt');
      git(join(r, 'sub-b'), 'commit', '-qm', 'the session reached sub-b');
    });
    const unpushed = lines.filter((l) => l.event === 'phase.unpushed').at(-1);
    assert.ok(unpushed, JSON.stringify(lines.map((l) => l.event)));
    const trees = unpushed.data.trees as { repo: string; branch: string; ahead: number; tracked: boolean; outOfScope?: boolean }[];
    const b = trees.find((t) => t.repo === 'sub-b');
    assert.deepEqual({ ...b }, {
      repo: 'sub-b', branch: 'pe/demo', ahead: 1, tracked: false, allowed: false, outOfScope: true,
      // The HEAD it was read at (steady-console phase 25, #562).
      head: git(join(root, 'sub-b'), 'rev-parse', 'HEAD'),
    });
    assert.equal(trees.some((t) => t.repo === 'sub-c'), false, 'sub-c held its unpushed commit before the session: silent');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('RA-2 (#534): a guarded key planted in an out-of-scope tree — or a nested submodule — halts run-tree-config', async () => {
  for (const [where, tree] of [['sub-b', 'sub-b'], ['nested', 'sub-b/inner']] as const) {
    const { base, root } = superproject();
    try {
      const { state, lines } = await runOnce(root, (r) => {
        git(join(r, tree), 'config', 'core.hooksPath', '/tmp/pc-ra-hooks');
      });
      const halt = state.phases['1']?.halt ?? state.halt;
      assert.equal(halt?.kind, 'run-tree-config', `${where}: ${JSON.stringify({ halt: state.halt, record: state.phases['1'] })}`);
      const line = lines.find((l) => l.event === 'phase.run-tree-config');
      assert.deepEqual(line?.data.trees, [join(root, tree)], where);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

/** A lock ten minutes old in `tree`'s git directory, with `body`. */
function staleLock(tree: string, body = ''): string {
  const lock = join(indexDirOf(tree)!, 'index.lock');
  writeFileSync(lock, body);
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(lock, old, old);
  return lock;
}

test('RA-3 (N-29): an empty, unheld, ten-minute-old index.lock in the run\'s own tree is removed before the session boards, and journalled', async () => {
  const { base, root } = superproject();
  const previous = setFileHoldersReader(() => []);
  try {
    const lock = staleLock(join(root, 'sub-b'));
    const { state, lines, spawned } = await runOnce(root, () => {}, [root]);
    assert.equal(existsSync(lock), false, 'removed');
    assert.equal(spawned, 1, 'the session boarded');
    assert.notEqual((state.phases['1']?.halt ?? state.halt)?.kind, 'run-tree-locked');
    const line = lines.find((l) => l.event === 'phase.index-lock-removed');
    assert.deepEqual(line?.data, { path: lock, tree: join(root, 'sub-b'), ageMinutes: 10 });
  } finally {
    setFileHoldersReader(previous);
    rmSync(base, { recursive: true, force: true });
  }
});

test('RA-4 (N-29): a non-empty lock, a held one, one whose holder read failed, and one in the shared checkout each still halt run-tree-locked', async () => {
  const cases: { name: string; body: string; holders: FileHolders; own: boolean }[] = [
    { name: 'non-empty', body: 'x', holders: [], own: true },
    { name: 'held', body: '', holders: [4242], own: true },
    { name: 'holder read failed', body: '', holders: 'unreadable', own: true },
    { name: 'shared checkout', body: '', holders: [], own: false },
  ];
  for (const c of cases) {
    const { base, root } = superproject();
    const previous = setFileHoldersReader(() => c.holders);
    try {
      const lock = staleLock(root, c.body);
      const { state, lines, spawned } = await runOnce(root, () => {}, c.own ? [root] : undefined);
      const halt = state.phases['1']?.halt ?? state.halt;
      assert.equal(halt?.kind, 'run-tree-locked', `${c.name}: ${JSON.stringify(halt)}`);
      assert.equal(spawned, 0, c.name);
      assert.equal(existsSync(lock), true, `${c.name}: left where it is`);
      assert.equal(lines.some((l) => l.event === 'phase.index-lock-removed'), false, c.name);
    } finally {
      setFileHoldersReader(previous);
      rmSync(base, { recursive: true, force: true });
    }
  }
});

test('RA-5: auditTreesOf reads every populated submodule, nested ones included, whatever the scope; removableIndexLock holds all four conditions', async () => {
  const { base, root } = superproject();
  try {
    mkdirSync(join(root, 'unpopulated'), { recursive: true });
    writeFileSync(join(root, '.gitmodules'), `${readFileSync(join(root, '.gitmodules'), 'utf8')}[submodule "gone"]\n\tpath = unpopulated\n[submodule "escape"]\n\tpath = ../escape\n`);
    assert.deepEqual(auditTreesOf(root), [root, join(root, 'sub-a'), join(root, 'sub-b'), join(root, 'sub-c'), join(root, 'sub-b', 'inner')]);
    assert.deepEqual(configTreesOf(root, ['sub-a']), [root, join(root, 'sub-a')], 'scope still decides what configTreesOf names');
    const lock = staleLock(root);
    const entry = { tree: root, path: lock, mtime: new Date().toISOString(), ageMs: 10 * 60_000 };
    assert.equal(await removableIndexLock(entry, [root], { holders: () => [] }), true);
    assert.equal(await removableIndexLock(entry, [join(base, 'elsewhere')], { holders: () => [] }), false, 'not the run\'s own tree');
    assert.equal(await removableIndexLock({ ...entry, ageMs: INDEX_LOCK_ORPHAN_MS - 1 }, [root], { holders: () => [] }), false, 'too young');
    assert.equal(await removableIndexLock(entry, [root], { holders: () => [1] }), false, 'held');
    assert.equal(await removableIndexLock(entry, [root], { holders: () => 'unreadable' }), false, 'unreadable holders');
    writeFileSync(lock, 'not empty');
    assert.equal(await removableIndexLock(entry, [root], { holders: () => [] }), false, 'not empty');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
