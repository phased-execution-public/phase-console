/**
 * The protected-file guard reads what a call REACHES (steady-console phase 24,
 * #433 #537).
 *
 * The guard judged a call by its literal arguments, so `rm -rf viewer/client`,
 * `git checkout HEAD~1 -- viewer/`, `.`, `:/`, a glob or a parent took a
 * snapshot or a tracked test away unrefused; and it refused a session's `rm`
 * of the probe test it had written a minute before, while `mv <test> /tmp/`
 * took a tracked test out of the tree. Over a real fixture repository:
 *
 *   PG-1  without `May delete tests`, each reaching shape is refused — through
 *         the listing (`trackedPaths`), or outright (`.`, `:/`, a magic, a
 *         `-path`/`-regex` selector);
 *   PG-2  with it, every shape that reaches `e2e/baseline.json`, a `*.snap` or
 *         `scripts/quarantine.env` is still refused, and only those;
 *   PG-3  a delete that reaches nothing tracked is allowed, and a read is not a write;
 *   PG-4  with the listing seamed to fail, every directory and glob form is refused;
 *   PG-5  #537 — an untracked test born after the phase's first boarding is the
 *         session's own probe: its `rm` is allowed through the local door
 *         (`guardAnswer`, `PE_PHASE_STARTED_AT`); one born before, a tracked
 *         one, and any path when the listing fails are refused;
 *   PG-6  #537 — a move that takes a tracked test out of the tree, or out of
 *         being a test by name, is a deletion; one that keeps it a test is not;
 *   PG-7  `trackedPaths`' contract: a file, a directory, a glob, a submodule's
 *         path, a path no repository holds, its bounds, and `unreadable`.
 *
 * The HTTP door's half of PG-5 is in `hook-decisions.test.ts`.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const { protectedFileVerdict, protectedFileTargets } = await import('../server/runner/approvals.ts');
const { trackedPaths, TRACKED_PATHS_LIMITS } = await import('../server/git.ts');
const { guardAnswer } = await import('../server/runner/classify-cli.ts');

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'pg', GIT_AUTHOR_EMAIL: 'pg@example.invalid',
  GIT_COMMITTER_NAME: 'pg', GIT_COMMITTER_EMAIL: 'pg@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
};

function git(cwd: string, ...args: string[]): string {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV });
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout;
}

function put(root: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
}

/** A repository with a client, a test directory, the protected files and two commits (so `HEAD~1` exists). */
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'pg-guard-'));
  put(root, {
    '.gitignore': 'node_modules/\n',
    'README.md': 'one\n',
    'app.log': 'tracked log\n',
    'viewer/client/src/card.tsx': 'export {};\n',
    'viewer/client/src/card.test.tsx': 'test\n',
    'viewer/client/src/__snapshots__/card.test.tsx.snap': 'snap\n',
    'viewer/e2e/baseline.json': '[]\n',
    'viewer/server/main.ts': 'export {};\n',
    'viewer/test/a.test.ts': 'test\n',
    'viewer/test/helpers.ts': 'export {};\n',
    'scripts/quarantine.env': 'Q=1\n',
    'src/a.test.ts': 'test\n',
    'src/b/keep.ts': 'export {};\n',
  });
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'one');
  writeFileSync(join(root, 'README.md'), 'two\n');
  git(root, 'commit', '-qam', 'two');
  put(root, { 'node_modules/x/index.js': 'untracked\n' });
  return root;
}

const ROOT = fixture();
const bash = (command: string) => ['Bash', { command }] as const;
const verdict = (command: string, opts: { mayDeleteTests?: boolean; phaseStartedAt?: string | null; list?: typeof trackedPaths } = {}) =>
  protectedFileVerdict(...bash(command), { cwd: ROOT, ...opts });
const unreadable: typeof trackedPaths = async () => 'unreadable';

/** The shapes #433 names, each refused without `May delete tests`. */
const REACHING = [
  'rm -rf viewer/client',
  'rm -rf .',
  'git rm -r viewer',
  'git checkout HEAD~1 -- viewer/',
  'git restore --source HEAD~1 :/',
  "git rm ':(glob)**/*.snap'",
  "find viewer -name '*.test.ts' -delete",
  "find . -path '*/__snapshots__/*' -delete",
  "find . -regex '.*snap' -delete",
];

test('PG-1: without May delete tests, a delete, a revision checkout or a find that reaches a test or a protected file is refused, however it is spelled', async () => {
  for (const command of REACHING) {
    const why = await verdict(command);
    assert.ok(why, `refused: ${command}`);
  }
  // The listing names what it found: `rm -rf viewer/client` holds a `*.test.tsx`.
  assert.match(await verdict('rm -rf viewer/client') ?? '', /the test file .*card\.test\.tsx \(through viewer\/client\)|card\.test\.tsx\.snap/);
  assert.match(await verdict('git rm -r viewer') ?? '', /through viewer\)/);
  assert.match(await verdict('rm -rf .') ?? '', /whole tree/);
  assert.match(await verdict('git restore --source HEAD~1 :/') ?? '', /whole tree or is a pathspec/);
  assert.match(await verdict("find . -path '*/__snapshots__/*' -delete") ?? '', /find -path|whole tree/);
  assert.match(await verdict("find viewer -name '*.test.ts' -delete") ?? '', /the test file .*viewer\/test\/a\.test\.ts/);
  // A parent, `..` and an ancestor of the tree are the whole tree too.
  assert.match(await verdict('rm -rf ..') ?? '', /whole tree/);
  assert.match(await verdict(`rm -rf ${dirname(ROOT)}`) ?? '', /whole tree/);
  assert.match(await verdict('cd viewer && rm -rf client') ?? '', /card\.test\.tsx/, 'a `cd` before the delete is followed');
  assert.match(await verdict('git -C viewer rm -r client') ?? '', /card\.test\.tsx/, 'git -C is followed');
  // Fail closed where the guard cannot read the call.
  assert.match(await verdict('rm -rf "$TMPDIR_X"') ?? '', /only the shell knows/);
  assert.match(await verdict("find viewer -iname '*.TEST.ts' -delete") ?? '', /find -iname/);
  assert.match(await verdict("find viewer -name '*.ts' -exec rm -f {} \\;") ?? '', /a\.test\.ts|card/);
  assert.match(await verdict('git ls-files viewer | xargs rm -f') ?? '', /xargs/);
  // The pure pass refuses these before anything is listed.
  for (const command of ['rm -rf .', 'git restore --source HEAD~1 :/', "find . -regex '.*snap' -delete", 'git checkout HEAD~1 -- .']) {
    const targets = protectedFileTargets(...bash(command), { cwd: ROOT });
    assert.ok(targets.refused || targets.named.some((path) => path.endsWith('.snap')), `pure refusal: ${command}`);
  }
});

test('PG-2: with May delete tests, every shape that reaches e2e/baseline.json, a *.snap or scripts/quarantine.env is still refused — and only those', async () => {
  for (const command of REACHING) {
    const why = await verdict(command, { mayDeleteTests: true });
    if (command.startsWith("find viewer -name '*.test.ts'")) {
      assert.equal(why, null, 'a find that selects only tests reaches no protected file');
    } else {
      assert.ok(why, `still refused with May delete tests: ${command}`);
    }
  }
  assert.match(await verdict('rm -rf viewer/client', { mayDeleteTests: true }) ?? '', /card\.test\.tsx\.snap.*the console protects/);
  assert.match(await verdict('git checkout HEAD~1 -- viewer/', { mayDeleteTests: true }) ?? '', /the console protects/);
  assert.match(await verdict('rm -rf scripts', { mayDeleteTests: true }) ?? '', /quarantine\.env.*the console protects/);
  assert.match(await verdict('rm -rf viewer/e2e', { mayDeleteTests: true }) ?? '', /baseline\.json.*the console protects/);
  assert.equal(await verdict('rm -rf viewer/test', { mayDeleteTests: true }), null, 'tests only, lifted');
});

test('PG-3: a delete that reaches nothing tracked is allowed, and a read writes nothing', async () => {
  for (const command of [
    'rm -rf node_modules',
    'rm *.log',
    'git checkout -- README.md',
    "find /tmp/pg-guard-nowhere-x -name '*.log' -delete",
    'cat viewer/client/x.test.ts',
    'rm -rf viewer/server',
    'git checkout HEAD~1 -- README.md',
    'git status',
  ]) {
    assert.equal(await verdict(command), null, `allowed: ${command}`);
  }
});

test('PG-4: with the listing seamed to fail, every directory and glob form is refused — May delete tests or not', async () => {
  for (const mayDeleteTests of [false, true]) {
    for (const command of [
      'rm -rf node_modules', 'rm *.log', "find /tmp/pg-guard-nowhere-x -name '*.log' -delete", 'rm -rf viewer/client',
      'git rm -r viewer', 'git checkout HEAD~1 -- viewer/', "find viewer -name '*.test.ts' -delete",
    ]) {
      const why = await verdict(command, { mayDeleteTests, list: unreadable });
      assert.ok(why, `refused on an unreadable listing (${mayDeleteTests}): ${command}`);
    }
    assert.match(await verdict('rm -rf node_modules', { mayDeleteTests, list: unreadable }) ?? '', /could not list/);
  }
  // A call that needs no listing is judged as it always was.
  assert.equal(await verdict('git checkout -- README.md', { list: unreadable }), null);
  assert.equal(await verdict('cat viewer/client/src/card.test.tsx', { list: unreadable }), null);
});

test('PG-5: #537 — the session may rm its own untracked probe test; one born before the phase, a tracked one, or any path on a failed listing is refused', async () => {
  const before = new Date(Date.now() - 60_000).toISOString();
  put(ROOT, { 'src/__tests__/zz-probe.test.tsx': 'probe\n' });
  try {
    const probe = 'rm src/__tests__/zz-probe.test.tsx';
    assert.equal(await verdict(probe, { phaseStartedAt: before }), null, 'born after the phase boarded: its own');
    // The local door, from the hook input's cwd and PE_PHASE_STARTED_AT.
    const hookInput = (command: string) => JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: ROOT });
    assert.deepEqual(await guardAnswer(hookInput(probe), { PE_PHASE_STARTED_AT: before }), {});
    const later = new Date(Date.now() + 60_000).toISOString();
    assert.match(await verdict(probe, { phaseStartedAt: later }) ?? '', /deletes the test file .*May delete tests/, 'born before the phase: another session\'s work in progress');
    const local = await guardAnswer(hookInput(probe), { PE_PHASE_STARTED_AT: later }) as { hookSpecificOutput?: { permissionDecision?: string } };
    assert.equal(local.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(await verdict(probe, { phaseStartedAt: null }) ?? '', /deletes the test file/, 'no boarding instant: judged as before');
    assert.match(await verdict(probe, { phaseStartedAt: before, list: unreadable }) ?? '', /deletes the test file/, 'a failed listing: judged as before');
    const seamed = await guardAnswer(hookInput(probe), { PE_PHASE_STARTED_AT: before }, { list: unreadable }) as { hookSpecificOutput?: { permissionDecision?: string } };
    assert.equal(seamed.hookSpecificOutput?.permissionDecision, 'deny');
    // A tracked test is a test, however new the phase.
    assert.match(await verdict('rm src/a.test.ts', { phaseStartedAt: before }) ?? '', /deletes the test file src\/a\.test\.ts/);
    assert.equal(await verdict('rm src/a.test.ts', { phaseStartedAt: before, mayDeleteTests: true }), null);
  } finally {
    rmSync(join(ROOT, 'src/__tests__'), { recursive: true, force: true });
  }
});

test('PG-6: #537 — moving a tracked test out of the tree, or out of being a test by name, is a deletion; a move that keeps it a test is not', async () => {
  assert.match(await verdict('mv src/a.test.ts /tmp/a.test.ts') ?? '', /moves the test .*a\.test\.ts to \/tmp\/a\.test\.ts, out of its repository/);
  assert.match(await verdict('mv src/a.test.ts /tmp/') ?? '', /out of its repository/);
  assert.match(await verdict('git mv src/a.test.ts src/a.ts.bak') ?? '', /no longer a test by name/);
  assert.match(await verdict('mv viewer/test /tmp/pg-moved') ?? '', /out of its repository/, 'a whole test directory moved out');
  assert.equal(await verdict('git mv src/a.test.ts src/b/a.test.ts'), null);
  assert.equal(await verdict('mv src/a.test.ts src/b/'), null, 'into a directory, still a test');
  assert.equal(await verdict('mv src/b/keep.ts /tmp/keep.ts'), null, 'not a test');
  assert.equal(await verdict('mv src/a.test.ts /tmp/a.test.ts', { mayDeleteTests: true }), null);
  // An untracked test is the session's to move.
  put(ROOT, { 'src/zz-scratch.test.ts': 'scratch\n' });
  try {
    assert.equal(await verdict('mv src/zz-scratch.test.ts /tmp/zz-scratch.test.ts'), null);
  } finally {
    rmSync(join(ROOT, 'src/zz-scratch.test.ts'), { force: true });
  }
});

test('PG-7: trackedPaths answers the tracked files a file, a directory, a glob or a submodule path names — bounded, and unreadable when git cannot answer', async () => {
  const listed = await trackedPaths(ROOT, ['viewer/test', 'README.md', '*.log', 'node_modules', 'no/such/path']);
  assert.notEqual(listed, 'unreadable');
  if (listed === 'unreadable') return;
  assert.deepEqual([...listed.files].sort(), [
    join(ROOT, 'README.md'), join(ROOT, 'app.log'), join(ROOT, 'viewer/test/a.test.ts'), join(ROOT, 'viewer/test/helpers.ts'),
  ].sort());
  assert.deepEqual(listed.tops, [ROOT]);
  // A path no repository holds names nothing tracked; nothing to ask is no call.
  assert.deepEqual(await trackedPaths(ROOT, ['/pg-guard-no-such-root/x']), { files: [], tops: [] });
  assert.deepEqual(await trackedPaths(ROOT, []), { files: [], tops: [] });
  // The bounds: more paths than the limit is not a listing.
  assert.equal(await trackedPaths(ROOT, Array.from({ length: TRACKED_PATHS_LIMITS.paths + 1 }, (_, i) => `p${i}`)), 'unreadable');
  // A repository git cannot read answers `unreadable`, never "nothing tracked".
  const broken = mkdtempSync(join(tmpdir(), 'pg-broken-'));
  writeFileSync(join(broken, '.git'), 'gitdir: /pg-guard-no-such-gitdir\n');
  try {
    assert.equal(await trackedPaths(broken, ['x']), 'unreadable');
  } finally {
    rmSync(broken, { recursive: true, force: true });
  }
  // A submodule's files are listed through the superproject.
  const top = mkdtempSync(join(tmpdir(), 'pg-super-'));
  try {
    git(top, 'init', '-q');
    put(top, { 'README.md': 'top\n' });
    git(top, 'add', '-A');
    git(top, 'commit', '-qm', 'top');
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', ROOT, 'sub');
    git(top, 'commit', '-qm', 'sub');
    const nested = await trackedPaths(top, ['sub/viewer/client']);
    assert.notEqual(nested, 'unreadable');
    if (nested !== 'unreadable') assert.ok(nested.files.includes(join(top, 'sub/viewer/client/src/card.test.tsx')), JSON.stringify(nested));
    assert.match(await protectedFileVerdict(...bash('rm -rf sub/viewer/client'), { cwd: top }) ?? '', /card\.test\.tsx/);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});
