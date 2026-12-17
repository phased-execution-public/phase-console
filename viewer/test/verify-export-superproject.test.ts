/**
 * A superproject gets a clean export of its own files and of each submodule
 * its lines enter (steady-console phase 19, #524).
 *
 * `exportCheckout` refused any repository with a `.gitmodules`: a linked
 * worktree of a superproject holds EMPTY submodule directories, so a line
 * there would read less than the commit. A phase whose lines run in a
 * superproject therefore measured its baseline in place, BEFORE its session
 * could board — a hub phase waited out its whole suite with no session in its
 * lane — and its `environment` baseline lines could never be re-measured.
 *
 * VS-1  with `superproject.mounts`, each entered submodule is a detached
 *       worktree at the head it is given — not the working tree's head, not
 *       its WIP — every other initialized submodule is linked to its working
 *       tree, and `remove` takes every registration away and nothing it linked;
 *       without them the export is still refused;
 * VS-2  a nested submodule is placed inside its own superproject's checkout,
 *       parents first, each at its head;
 * VS-3  `linesEnter`: the mounts a phase's lines enter, by `cd`, a directory
 *       flag or a path operand, each with every mount above it; every mount
 *       for a program at the root that names none, or a `cd` nothing can follow.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { exportCheckout } from '../server/runner/worktree.ts';
import { linesEnter } from '../server/runner/verify.ts';
import { repo } from './fixtures/repo.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

function scratch(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  TRASH.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', [
    '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'protocol.file.allow=always', '-c', 'init.defaultBranch=main', ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A superproject with two submodules, `api` and `web`, and a root file. */
function superproject(): { root: string; api: string; web: string } {
  const base = scratch('pc-vxsp-');
  const apiOrigin = repo({ dir: join(base, 'origins', 'api'), files: { 'VERSION': 'api 1\n' }, branch: null, message: 'api' });
  const webOrigin = repo({ dir: join(base, 'origins', 'web'), files: { 'VERSION': 'web 1\n' }, branch: null, message: 'web' });
  const root = repo({ dir: join(base, 'root'), files: { 'README.md': '# root\n' }, branch: null, message: 'base' });
  git(root, 'submodule', 'add', '-q', apiOrigin, 'api');
  git(root, 'submodule', 'add', '-q', webOrigin, 'web');
  git(root, 'commit', '-q', '-m', 'mount');
  return { root, api: join(root, 'api'), web: join(root, 'web') };
}

test('VS-1 (#524): a superproject\'s export checks out each entered submodule at its given head, links the rest, and takes it all away', async () => {
  const f = superproject();
  const head = git(f.root, 'rev-parse', 'HEAD');
  const apiBoarding = git(f.api, 'rev-parse', 'HEAD');
  // The working tree moves on after boarding: a commit and WIP in `api`.
  writeFileSync(join(f.api, 'VERSION'), 'api 2\n');
  git(f.api, 'commit', '-qam', 'api 2');
  writeFileSync(join(f.api, 'VERSION'), 'api WIP\n');

  const refused = await exportCheckout(f.root, head);
  assert.ok('refused' in refused, 'without the mounts, still refused');

  const made = await exportCheckout(f.root, head, { superproject: { mounts: [{ rel: 'api', source: f.api, head: apiBoarding }] } });
  assert.ok(!('refused' in made), `exported: ${'refused' in made ? made.refused : ''}`);
  if ('refused' in made) return;
  try {
    assert.equal(readFileSync(join(made.dir, 'README.md'), 'utf8'), '# root\n', 'the superproject\'s own files');
    assert.equal(readFileSync(join(made.dir, 'api', 'VERSION'), 'utf8'), 'api 1\n', 'the entered submodule at its boarding head — not its later commit, not its WIP');
    assert.equal(lstatSync(join(made.dir, 'api')).isSymbolicLink(), false, 'checked out, never linked');
    assert.equal(git(join(made.dir, 'api'), 'rev-parse', 'HEAD'), apiBoarding);
    assert.ok(lstatSync(join(made.dir, 'web')).isSymbolicLink(), 'a submodule it does not enter is linked');
    assert.equal(realpathSync(join(made.dir, 'web')), realpathSync(f.web));
    assert.deepEqual(made.heads, { '': head, api: apiBoarding });
    assert.deepEqual(made.linked, ['web']);
  } finally {
    await made.remove();
  }
  assert.equal(existsSync(made.dir), false, 'the export is gone');
  assert.doesNotMatch(git(f.root, 'worktree', 'list'), /pc-verify-export-/, 'the superproject\'s registration is gone');
  assert.doesNotMatch(git(f.api, 'worktree', 'list'), /pc-verify-export-/, 'and the submodule\'s');
  assert.equal(readFileSync(join(f.api, 'VERSION'), 'utf8'), 'api WIP\n', 'the working tree\'s WIP untouched');
  assert.equal(readFileSync(join(f.web, 'VERSION'), 'utf8'), 'web 1\n', 'what it linked untouched');
});

test('VS-1 (#524): an entered submodule git cannot check out refuses the export, by name — and leaves nothing behind', async () => {
  const f = superproject();
  const head = git(f.root, 'rev-parse', 'HEAD');
  const made = await exportCheckout(f.root, head, { superproject: { mounts: [{ rel: 'api', source: f.api, head: 'f'.repeat(40) }] } });
  assert.ok('refused' in made);
  if (!('refused' in made)) return;
  assert.match(made.refused, /^`api`: /);
  assert.doesNotMatch(git(f.root, 'worktree', 'list'), /pc-verify-export-/);
});

test('VS-2 (#524): a nested submodule is placed inside its own superproject\'s checkout, parents first', async () => {
  const base = scratch('pc-vxsp-nested-');
  const leafOrigin = repo({ dir: join(base, 'origins', 'leaf'), files: { 'LEAF': 'leaf 1\n' }, branch: null, message: 'leaf' });
  const midOrigin = repo({ dir: join(base, 'origins', 'mid'), files: { 'MID': 'mid 1\n' }, branch: null, message: 'mid' });
  git(midOrigin, 'submodule', 'add', '-q', leafOrigin, 'leaf');
  git(midOrigin, 'commit', '-q', '-m', 'mount leaf');
  const root = repo({ dir: join(base, 'root'), files: { 'README.md': '# root\n' }, branch: null, message: 'base' });
  git(root, 'submodule', 'add', '-q', midOrigin, 'mid');
  git(root, 'submodule', 'update', '-q', '--init', '--recursive');
  git(root, 'commit', '-q', '-m', 'mount mid');
  const mid = join(root, 'mid');
  const leaf = join(mid, 'leaf');
  const mounts = [mid, leaf];
  // A line that enters the leaf brings its superproject with it.
  assert.deepEqual(linesEnter('- `cat mid/leaf/LEAF`', root, mounts), mounts);
  const made = await exportCheckout(root, git(root, 'rev-parse', 'HEAD'), {
    superproject: {
      mounts: [
        { rel: 'mid', source: mid, head: git(mid, 'rev-parse', 'HEAD') },
        { rel: join('mid', 'leaf'), source: leaf, head: git(leaf, 'rev-parse', 'HEAD') },
      ],
    },
  });
  assert.ok(!('refused' in made), `exported: ${'refused' in made ? made.refused : ''}`);
  if ('refused' in made) return;
  try {
    assert.equal(readFileSync(join(made.dir, 'mid', 'MID'), 'utf8'), 'mid 1\n');
    assert.equal(readFileSync(join(made.dir, 'mid', 'leaf', 'LEAF'), 'utf8'), 'leaf 1\n');
    assert.equal(lstatSync(join(made.dir, 'mid', 'leaf')).isSymbolicLink(), false);
  } finally {
    await made.remove();
  }
  assert.doesNotMatch(git(leaf, 'worktree', 'list'), /pc-verify-export-/);
  assert.doesNotMatch(git(mid, 'worktree', 'list'), /pc-verify-export-/);
});

test('VS-3 (#524): linesEnter — what a phase\'s lines enter, and every mount when a program at the root names none', () => {
  const root = '/r';
  const mounts = ['/r/phased-execution', '/r/phase-console', '/r/trade', '/r/trade/backend'];
  const enters = (text: string, cwd = root): string[] => linesEnter(text, cwd, mounts);
  assert.deepEqual(enters('- `npm --prefix phased-execution/viewer test`'), ['/r/phased-execution'], 'a directory flag');
  assert.deepEqual(enters('- `git -C phase-console log -1`'), ['/r/phase-console']);
  assert.deepEqual(enters('- `cd trade/backend && npm test`'), ['/r/trade', '/r/trade/backend'], 'a cd, with the mount above it');
  assert.deepEqual(enters('- `bash phased-execution/tests/run-tests.sh`'), ['/r/phased-execution'], 'a path operand');
  assert.deepEqual(enters('- `grep -rn foo trade`'), ['/r/trade', '/r/trade/backend'], 'an operand that holds mounts');
  assert.deepEqual(enters('- `test -f docs/x.md`\n- `grep -q a README.md`'), [], 'a reader of the root\'s own files enters nothing');
  assert.deepEqual(enters('- `npm test`', '/r/phase-console'), ['/r/phase-console'], 'a line that stands in a mount');
  assert.deepEqual(enters('- `npm test`'), mounts, 'a program at the root naming no mount may read any');
  assert.deepEqual(enters('- `cd "$DIR" && make`'), mounts, 'a cd nothing can follow');
  assert.deepEqual(enters('- `cat docs/x.md`', root), [], 'the setup text counts too, when given');
  assert.deepEqual(linesEnter('- `cat docs/x.md`', root, mounts, '- `npm --prefix phase-console ci`'), ['/r/phase-console']);
  assert.deepEqual(linesEnter('- `npm test`', root, []), [], 'no mounts, nothing entered');
});
