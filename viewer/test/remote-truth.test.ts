/**
 * The conflict radar and the landing proof read the REMOTE's word
 * (steady-console phase 10, N-9 — and the `own` record #574's card reads).
 *
 * Measured on the supervisor's estate: a local `main` 164 commits ahead of
 * `origin/main` was the radar's base, so every run branch "conflicted" with
 * work nobody had pushed; and a local branch behind its own pushed tip — a tip
 * already squash-merged — was judged on the stale local ref and read as an
 * unlanded conflict.
 *
 *   RT-1  a local `main` three commits ahead of `origin/main`, carrying a change
 *         that conflicts with a run branch, raises no conflict: the radar's base
 *         is `origin/main`, and the inbox raises no card;
 *   RT-2  a branch whose local ref is behind its pushed tip, and whose content
 *         is squash-merged into `origin/main`, reads `contained` from `origin`
 *         (`remoteLandingOf` and `landingProofs`) and is in no conflicted pair;
 *   RT-3  `remoteLandingOf` fetches the trunk and the branch before it compares:
 *         the same question unfetched reads the stale local tip;
 *   RT-4  a fetch that fails is said (`fetched: 'failed'`), and the proof still
 *         answers from the refs as they stand;
 *   RT-5  a branch never pushed: the trunk is fetched all the same (the one
 *         retry, trunk alone) and the local tip is judged (`from: 'local'`);
 *   RT-6  a conflicted pair records which of its files each side changed since
 *         it left the trunk (`own`): the side that changed none inherited the
 *         conflict from the trunk;
 *   RT-7  the radar fetches one repository's trunk and branch at most once per
 *         `RADAR_FETCH_MS`.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as worktree from '../server/runner/worktree.ts';
import { buildInbox } from '../server/inbox.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

/** An origin with `main` (`ledger.py`, `readme.md`), the console's clone (`work`) and a second clone (`other`). */
function estate() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pc-rt-')));
  TRASH.push(dir);
  const origin = join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', origin);
  const seed = join(dir, 'seed');
  git(dir, 'clone', '-q', origin, seed);
  writeFileSync(join(seed, 'ledger.py'), 'one\ntwo\nthree\n');
  writeFileSync(join(seed, 'readme.md'), 'base\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'base');
  git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const work = join(dir, 'work');
  git(dir, 'clone', '-q', origin, work);
  const other = join(dir, 'other');
  git(dir, 'clone', '-q', origin, other);
  return { dir, origin, work, other };
}

/** The run's branch `pe/demo` off `origin/main`, in its own checkout, with one commit to `ledger.py` line two, pushed. */
function runBranch(dir: string, work: string, line: string): string {
  git(work, 'branch', '--no-track', 'pe/demo', 'origin/main');
  const tree = join(dir, 'tree');
  git(work, 'worktree', 'add', '-q', tree, 'pe/demo');
  writeFileSync(join(tree, 'ledger.py'), `one\n${line}\nthree\n`);
  git(tree, 'commit', '-q', '-am', `the run: ${line}`);
  git(tree, 'push', '-q', 'origin', 'pe/demo');
  return tree;
}

/** In `other`: `pe/demo` moves on to `final`, is pushed, and lands on `main` by a squash. */
function finishAndSquashElsewhere(other: string): void {
  git(other, 'fetch', '-q', 'origin');
  git(other, 'switch', '-q', '-c', 'pe/demo', 'origin/pe/demo');
  writeFileSync(join(other, 'ledger.py'), 'one\nTWO final\nthree\n');
  git(other, 'commit', '-q', '-am', 'the run, finished elsewhere');
  git(other, 'push', '-q', 'origin', 'pe/demo');
  git(other, 'switch', '-q', 'main');
  git(other, 'merge', '-q', '--squash', 'pe/demo');
  git(other, 'commit', '-q', '-m', 'Squash pe/demo (#7)');
  git(other, 'push', '-q', 'origin', 'main');
}

test('RT-1 (N-9): a local main three commits ahead of origin, conflicting with a run branch, raises no conflict — the base is origin/main', async () => {
  const { dir, work } = estate();
  const tree = runBranch(dir, work, 'TWO from the run');
  // Three commits on the local trunk that nobody pushed; the second edits the run's line.
  writeFileSync(join(work, 'readme.md'), 'base\nlocal one\n');
  git(work, 'commit', '-q', '-am', 'local 1');
  writeFileSync(join(work, 'ledger.py'), 'one\nTWO from the local main\nthree\n');
  git(work, 'commit', '-q', '-am', 'local 2');
  writeFileSync(join(work, 'readme.md'), 'base\nlocal one\nlocal three\n');
  git(work, 'commit', '-q', '-am', 'local 3');
  assert.equal(git(work, 'rev-list', '--count', 'origin/main..main'), '3');

  const view = await worktree.probeRunGit({ root: work, branch: 'pe/demo', workRoot: tree });
  assert.equal(view.base, 'origin/main', 'the radar measures against the remote trunk while it exists');
  const conflicted = view.radar.filter((pair) => pair.state === 'conflicted');
  assert.deepEqual(conflicted, [], `the local main is no participant: ${JSON.stringify(view.radar)}`);
  const inbox = buildInbox({ git: [{ slug: 'demo', branch: 'pe/demo', isolation: 'worktree', radar: view.radar }] });
  assert.deepEqual(inbox.items.filter((item) => item.kind === 'conflict').map((item) => item.title), [], 'no conflict card');
});

test('RT-2 (N-9): a branch behind its pushed tip, squash-merged into origin/main, reads contained from origin and is in no conflicted pair', async () => {
  const { dir, work, other } = estate();
  const tree = runBranch(dir, work, 'TWO first draft');
  finishAndSquashElsewhere(other);
  // The operator pulls the trunk; the run branch's local ref stays at its first draft.
  git(work, 'pull', '-q', '--ff-only', 'origin', 'main');
  assert.notEqual(git(work, 'rev-parse', 'pe/demo'), git(other, 'rev-parse', 'pe/demo'), 'the local ref is behind its pushed tip');

  const view = await worktree.probeRunGit({ root: work, branch: 'pe/demo', workRoot: tree });
  assert.deepEqual(view.radar.filter((pair) => pair.state === 'conflicted'), [],
    `the branch is judged on its pushed tip, which the trunk holds: ${JSON.stringify(view.radar)}`);

  const proof = await worktree.remoteLandingOf(work, 'pe/demo');
  assert.equal(proof?.state, 'contained', JSON.stringify(proof));
  assert.equal(proof?.from, 'origin', 'the freshest tip is the pushed one');
  assert.equal(proof?.tip, git(other, 'rev-parse', 'pe/demo'));
  assert.equal(proof?.into, 'origin/main');
  assert.equal(proof?.fetched, 'fetched');

  const [landed] = await worktree.landingProofs({ root: work, runBranch: 'pe/demo' });
  assert.equal(landed?.state, 'contained', `landingProofs proves through remoteLandingOf: ${JSON.stringify(landed)}`);
  assert.equal(landed?.from, 'origin');
});

test('RT-3 (N-9): remoteLandingOf fetches the trunk and the branch before it compares', async () => {
  const { dir, work, other } = estate();
  runBranch(dir, work, 'TWO first draft');
  finishAndSquashElsewhere(other);
  const stale = await worktree.remoteLandingOf(work, 'pe/demo', { fetch: false });
  assert.notEqual(stale?.state, 'contained', `unfetched, the stale refs cannot see the squash: ${JSON.stringify(stale)}`);
  assert.equal(stale?.from, 'local');
  assert.equal(stale?.fetched, undefined, 'nothing was fetched, and nothing says it was');
  const proof = await worktree.remoteLandingOf(work, 'pe/demo');
  assert.equal(proof?.fetched, 'fetched');
  assert.equal(proof?.state, 'contained', JSON.stringify(proof));
  assert.equal(git(work, 'rev-parse', 'origin/pe/demo'), git(other, 'rev-parse', 'pe/demo'), 'the branch\'s remote-tracking ref moved');
  assert.equal(git(work, 'rev-parse', 'origin/main'), git(other, 'rev-parse', 'main'), 'the trunk\'s moved');
});

test('RT-4 (N-9): a fetch that fails is said, and the proof answers from the refs as they stand', async () => {
  const { dir, work, origin } = estate();
  runBranch(dir, work, 'TWO from the run');
  rmSync(origin, { recursive: true, force: true });
  const proof = await worktree.remoteLandingOf(work, 'pe/demo');
  assert.equal(proof?.fetched, 'failed');
  assert.equal(proof?.state, 'ahead', 'the proof still answers, from what it has');
  assert.match(proof?.detail ?? '', /the fetch failed .*proved against the last fetch/);
});

test('RT-5 (N-9): a branch never pushed — the trunk is fetched all the same, and the local tip is judged', async () => {
  const { work, other } = estate();
  git(work, 'switch', '-q', '-c', 'pe/local');
  writeFileSync(join(work, 'readme.md'), 'base\nlocal only\n');
  git(work, 'commit', '-q', '-am', 'never pushed');
  writeFileSync(join(other, 'ledger.py'), 'one\ntwo\nthree\nfour\n');
  git(other, 'commit', '-q', '-am', 'the trunk moves');
  git(other, 'push', '-q', 'origin', 'main');
  const proof = await worktree.remoteLandingOf(work, 'pe/local');
  assert.equal(proof?.fetched, 'fetched', `the branch's missing remote ref does not cost the trunk its fetch: ${JSON.stringify(proof)}`);
  assert.equal(proof?.from, 'local');
  assert.equal(proof?.state, 'ahead');
  assert.equal(git(work, 'rev-parse', 'origin/main'), git(other, 'rev-parse', 'main'));
});

test('RT-6 (#574): a conflicted pair records which of its files each side changed since it left the trunk', async () => {
  const { work, other } = estate();
  // pe/old forks first and edits line two.
  git(work, 'switch', '-q', '-c', 'pe/old', 'origin/main');
  writeFileSync(join(work, 'ledger.py'), 'one\nTWO old\nthree\n');
  git(work, 'commit', '-q', '-am', 'old edits line two');
  // The trunk edits the same line; pe/new forks from it and never touches the file.
  writeFileSync(join(other, 'ledger.py'), 'one\nTWO trunk\nthree\n');
  git(other, 'commit', '-q', '-am', 'the trunk edits line two');
  git(other, 'push', '-q', 'origin', 'main');
  git(work, 'fetch', '-q', 'origin');
  git(work, 'switch', '-q', '-c', 'pe/new', 'origin/main');
  writeFileSync(join(work, 'readme.md'), 'base\nnew\n');
  git(work, 'commit', '-q', '-am', 'new edits the readme');
  git(work, 'switch', '-q', 'main');

  const pair = await worktree.radarPair(work, 'pe/new', 'pe/old');
  assert.equal(pair.state, 'conflicted', JSON.stringify(pair));
  assert.deepEqual(pair.files, ['ledger.py']);
  assert.deepEqual(pair.own, { a: [], b: ['ledger.py'] }, 'pe/new inherited the conflict from the trunk; pe/old made it');
  assert.equal(pair.base, 'origin/main', 'the trunk the own files are measured from');
});

test('RT-7 (N-9): the radar fetches one repository at most once per RADAR_FETCH_MS', async () => {
  const { dir, work, other } = estate();
  const tree = runBranch(dir, work, 'TWO from the run');
  writeFileSync(join(other, 'readme.md'), 'base\nfirst\n');
  git(other, 'commit', '-q', '-am', 'first');
  git(other, 'push', '-q', 'origin', 'main');
  await worktree.probeRunGit({ root: work, branch: 'pe/demo', workRoot: tree });
  const once = git(work, 'rev-parse', 'origin/main');
  assert.equal(once, git(other, 'rev-parse', 'main'), 'the first probe fetched');
  writeFileSync(join(other, 'readme.md'), 'base\nfirst\nsecond\n');
  git(other, 'commit', '-q', '-am', 'second');
  git(other, 'push', '-q', 'origin', 'main');
  await worktree.probeRunGit({ root: work, branch: 'pe/demo', workRoot: tree });
  assert.equal(git(work, 'rev-parse', 'origin/main'), once, 'the second probe, inside the window, fetched nothing');
  assert.equal(worktree.RADAR_FETCH_MS, 10 * 60_000);
});
