/**
 * `phase-console doctor` (phase 11, exit criterion 5): every row answers
 * `ok|fail|skip` with a reason; a failing BLOCKING row fails the report and
 * names itself first; the report the route serves is the report the CLI
 * prints (one `doctorReport`, two deps builders); `--help` exits 0.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { RELAY_CLI_FLOOR } from '../shared/run-settings.js';
import { PROBE_STATUSES } from '../shared/ops-vocab.js';
import {
  atLeast, cliVerdict, consoleVerdict, doctorExitCode, doctorReport, environmentVerdict, formatDoctor, gitVerdict, hooksVerdict,
  nodeArgsVerdict, presenceDirs, presenceVerdict, ptyHelperVerdict, skipped,
  type DoctorDeps, type DoctorRow,
} from '../server/doctor.ts';
import type { HooksStatus } from '../server/hooks-install.ts';
import { spawnHelperFacts } from '../server/pty/spawn-helper.ts';
import { skillCopyReport } from '../server/skill-copy.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const NOW = '2026-09-14T12:00:00.000Z';

const okv = (reason: string) => ({ status: 'ok' as const, ok: true, reason });
const failv = (reason: string) => ({ status: 'fail' as const, ok: false, reason });

const hooks = (over: Partial<HooksStatus> = {}): HooksStatus => ({
  path: '/home/someone/.claude/settings.json', exists: true, installed: true, partial: false,
  events: { SessionStart: true, SessionEnd: true, Stop: true, Notification: true },
  command: 'bash /x/scripts/session-hook.sh', stale: false, ...over,
});

function deps(over: Partial<DoctorDeps> = {}): DoctorDeps {
  return {
    instance: { id: 'abcd1234-demo', name: 'demo', root: '/home/someone/demo', port: 4130, default: false },
    mode: 'console',
    accounts: async () => okv('1 of 1 declared account usable: the machine login'),
    mcp: async () => skipped('no MCP server registered'),
    credentials: async () => okv('1 of 1 credential held'),
    delivery: async () => okv('1 subscribed device'),
    hooks: async () => hooks(),
    presence: async () => [{ dir: '/home/someone/.claude', accounts: ['default'], status: hooks() }],
    unit: async () => ({ installed: true, disabled: false, runAtLoad: true, stoppedMarker: false, label: 'com.phase-console.abcd1234-demo' }),
    cliVersion: async () => '2.1.270',
    gh: async () => okv('gh auth status: signed in'),
    git: async () => ({ version: 'git version 2.50.0', code: 0, insideWorkTree: true, path: '/opt/homebrew/bin/git', root: '/home/someone/demo' }),
    environment: () => [],
    console: async () => ({ healthy: true, serverStale: false, version: 'built at deadbeef' }),
    execArgv: () => [HEAP],
    ptyHelper: () => ({ state: 'executable', path: '/home/someone/console/viewer/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper', mode: 0o755 }),
    now: () => NOW,
    ...over,
  };
}

const HEAP = '--max-old-space-size=6144';

test('every row answers ok|fail|skip with a reason, in the documented order; a clean machine is ok', async () => {
  const report = await doctorReport(deps());
  const order = ['accounts', 'mcp', 'credentials', 'delivery', 'hooks', 'presence', 'skill', 'seed', 'node', 'pty', 'cli', 'gh', 'publish', 'git', 'environment', 'console'];
  assert.deepEqual(report.rows.map((r) => r.id), order);
  for (const row of report.rows) {
    assert.ok((PROBE_STATUSES as readonly string[]).includes(row.status), `${row.id}: ${row.status}`);
    assert.ok(row.reason.length > 8, `${row.id} carries a reason`);
    assert.equal(typeof row.blocking, 'boolean');
  }
  assert.deepEqual(
    report.rows.filter((r) => r.blocking).map((r) => r.id),
    ['accounts', 'credentials', 'hooks', 'git', 'environment', 'console'],
  );
  assert.equal(report.ok, true);
  assert.equal(report.firstFailing, null);
  assert.equal(doctorExitCode(report), 0);
  assert.equal(report.cliFloor, RELAY_CLI_FLOOR);
  assert.equal(report.mode, 'console');
  assert.equal(report.at, NOW);
  assert.match(formatDoctor(report), /^phase-console doctor — demo \(abcd1234-demo, :4130\) — answered by the running console/);
  assert.match(formatDoctor(report), /\ndoctor: ok$/);
});


test('a failing blocking row fails the report and is named first; a failing non-blocking row only reports', async () => {
  const blocked = await doctorReport(deps({
    delivery: async () => failv('no delivery channel'),
    hooks: async () => hooks({ installed: false, partial: true }),
    environment: () => [{ kind: 'path-missing-dir', detail: 'PATH entry does not exist: /nope', fix: 'remove it' }],
  }));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.firstFailing?.id, 'hooks', 'the first BLOCKING failure, not the first failure');
  const environment = blocked.rows.find((r) => r.id === 'environment')!;
  assert.equal(environment.status, 'ok', 'a PATH advisory is a warning on an ok row, never a failure');
  assert.deepEqual(environment.warnings, ['path-missing-dir ×1: /nope — remove it']);
  assert.equal(doctorExitCode(blocked), 1);
  const text = formatDoctor(blocked);
  assert.match(text, /✗ Delivery channel {2,}no delivery channel\n/, 'a non-blocking fail prints without the tag');
  assert.match(text, /✗ Session-presence hooks .* \[blocking\]/);
  assert.match(text, /\ndoctor: hooks — partially installed in .* — run phase-console install-hooks$/);
  const advisory = await doctorReport(deps({ delivery: async () => failv('no delivery channel'), cliVersion: async () => '2.1.200' }));
  assert.equal(advisory.ok, true, 'delivery and the CLI floor report, they do not block');
  assert.equal(advisory.rows.find((r) => r.id === 'cli')?.status, 'fail');
  // A probe that throws is a skip with the error in its reason — never a crash, never a fail.
  const thrown = await doctorReport(deps({ accounts: async () => { throw new Error('registry unreadable'); } }));
  const accounts = thrown.rows.find((r) => r.id === 'accounts')!;
  assert.equal(accounts.status, 'skip');
  assert.match(accounts.reason, /the accounts probe could not be asked — registry unreadable/);
  assert.equal(thrown.ok, true);
});

test('the per-row verdicts: hooks, unit, CLI floor, environment, console', () => {
  assert.equal(hooksVerdict(null).status, 'skip');
  assert.equal(hooksVerdict(hooks()).status, 'ok');
  assert.match(hooksVerdict(hooks({ stale: true })).reason, /points at another checkout/);
  assert.match(hooksVerdict(hooks({ installed: false })).reason, /not installed in .* — run phase-console install-hooks/);
  assert.match(hooksVerdict(hooks({ parseError: 'Unexpected token' })).reason, /does not parse/);


  assert.equal(atLeast('2.1.270', RELAY_CLI_FLOOR), true);
  assert.equal(atLeast('2.1.268', RELAY_CLI_FLOOR), true);
  assert.equal(atLeast('2.1.267', RELAY_CLI_FLOOR), false);
  assert.equal(atLeast('2.2.0', RELAY_CLI_FLOOR), true);
  assert.equal(atLeast('v3.0', RELAY_CLI_FLOOR), true);
  assert.equal(atLeast(undefined, RELAY_CLI_FLOOR), null);
  assert.equal(cliVerdict(undefined).status, 'skip');
  assert.match(cliVerdict('2.1.100').reason, /below 2\.1\.268 — the relay will not arm/);
  assert.match(cliVerdict('2.1.270').reason, /the relay can arm/);

  assert.equal(environmentVerdict([]).status, 'ok');
  const env = environmentVerdict([{ kind: 'push-broken', detail: 'VAPID key unreadable', fix: 'x' }]);
  assert.equal(env.status, 'fail');
  assert.match(env.reason, /1 issue: push-broken — VAPID key unreadable/);
  const paths = environmentVerdict([
    { kind: 'path-missing-dir', detail: 'PATH entry does not exist: /a', fix: 'remove it' },
    { kind: 'path-missing-dir', detail: 'PATH entry does not exist: /b', fix: 'remove it' },
    { kind: 'path-foreign-home', detail: 'PATH entry under a different user\'s home: /home/x/bin', fix: 'remove it' },
  ]);
  assert.equal(paths.status, 'ok');
  assert.match(paths.reason, /3 PATH advisories \(not fatal/);
  assert.deepEqual(paths.warnings, ['path-missing-dir ×2: /a, /b — remove it', 'path-foreign-home ×1: /home/x/bin — remove it']);

  assert.equal(consoleVerdict(null, 4130).status, 'skip');
  assert.match(consoleVerdict(null, 4130).reason, /no console is answering on :4130/);
  assert.equal(consoleVerdict({ healthy: false }, 4130).status, 'fail');
  const stale = consoleVerdict({ healthy: true, serverStale: true }, 4130);
  assert.equal(stale.status, 'ok');
  assert.deepEqual(stale.warnings, ['server code is stale — restart the console']);
});

test('the console row names the booted revision and the served client apart, and says plainly when they differ (N-42, N-43, N-51)', async () => {
  const A = '1a2b3c4d5e6f'.padEnd(40, '0');
  const B = '9f8e7d6c5b4a'.padEnd(40, '0');
  const same = consoleVerdict({ healthy: true, bootRev: A, servedRev: A }, 4130);
  assert.equal(same.status, 'ok');
  assert.match(same.reason, /booted 1a2b3c4d5e6f, serves client 1a2b3c4d5e6f/);
  assert.doesNotMatch(same.reason, /two revisions/);
  const apart = consoleVerdict({ healthy: true, bootRev: A, servedRev: B }, 4130);
  assert.match(apart.reason, /booted 1a2b3c4d5e6f, serves client 9f8e7d6c5b4a/);
  assert.match(apart.reason, /two revisions: a build or a checkout moved one without the other/);
  assert.match(consoleVerdict({ healthy: true, bootRev: null, servedRev: B }, 4130).reason, /booted an unknown revision/);
  // The in-process dep names both, off the same two readers the state route uses.
  const { bootRev, primeBootRev } = await import('../server/config.ts');
  primeBootRev();
  assert.equal(typeof bootRev() === 'string' || bootRev() === null, true);
});


test('the offline report says so, and formatDoctor prints warnings under their row', async () => {
  const report = await doctorReport(deps({
    instance: null, mode: 'offline',
    mcp: async () => skipped('MCP probes need a running console'),
    accounts: async () => ({ status: 'ok', ok: true, reason: '1 of 2 declared accounts usable: a', warnings: ['b — retired by the breaker'] }),
    console: async () => null,
  }));
  assert.equal(report.mode, 'offline');
  assert.equal(report.instance, null);
  const text = formatDoctor(report);
  assert.match(text, /^phase-console doctor — no instance resolved; machine rows only/);
  assert.match(text, /↳ b — retired by the breaker/);
  assert.match(text, /– MCP servers .* need a running console/);
  const rows: DoctorRow[] = report.rows;
  assert.equal(rows.find((r) => r.id === 'console')?.status, 'skip');
});

test('`phase-console doctor --help` exits 0 with the usage, from both bins', () => {
  // In the free tree `bin/phase-console.mjs` IS the free bin, and `free/` is not there to name.
  const bins = [join(REPO, 'bin', 'phase-console.mjs')];
  for (const bin of bins) {
    const run = spawnSync(process.execPath, [bin, 'doctor', '--help'], {
      encoding: 'utf8', env: { ...process.env, PHASE_CONSOLE_HOME: REPO },
    });
    assert.equal(run.status, 0, `${bin}: ${run.stderr}`);
    assert.match(run.stdout, /^phase-console doctor \[instance\] \[--json\]/);
    assert.match(run.stdout, /Exit 0 when every blocking row passes/);
  }
  const bad = spawnSync(process.execPath, [join(REPO, 'bin', 'phase-console.mjs'), 'doctor', '--bogus'], {
    encoding: 'utf8', env: { ...process.env, PHASE_CONSOLE_HOME: REPO },
  });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown argument --bogus/);
});

/* ------------------------------------------------------------------ *
 * The `skill` row (control-tower phase 98, #151)
 * ------------------------------------------------------------------ */

/**
 * The console updated itself and the skill every session read did not: the
 * plugin sat 49 commits behind, and nothing on the machine said which of about
 * fourteen copies was the one in use. The row names it — per config dir, the
 * plugin install's path and commit — against the console's own commit.
 */
function pluginDir(root: string, name: string, commit: string): string {
  const dir = join(root, name);
  const installPath = join(dir, 'plugins', 'cache', 'phased-execution-public', 'phased-execution', commit.slice(0, 12));
  mkdirSync(installPath, { recursive: true });
  writeFileSync(join(dir, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: { 'phased-execution@phased-execution-public': [{ scope: 'user', installPath, version: commit.slice(0, 12), gitCommitSha: commit }] },
  }));
  return dir;
}

const CONSOLE_REV = '8bd2f800320d9ca5519a791a83affb65bd4de561';
const OLDER_REV = '77e57a59b79b1f2c3d4e5f60718293a4b5c6d7e8';

test('SKILL-1 — the row names each config dir’s copy and its commit; one at another commit fails the row, never the report', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-doctor-skill-'));
  try {
    const here = pluginDir(root, '.claude', CONSOLE_REV);
    const behind = pluginDir(root, '.claude-a', OLDER_REV);
    const same = await doctorReport(deps({ skillCopy: () => skillCopyReport({ configDirs: [here], consoleRev: CONSOLE_REV, copyRoot: null }) }));
    const ok = same.rows.find((r) => r.id === 'skill')!;
    assert.equal(ok.status, 'ok');
    assert.ok(ok.reason.includes(here) && ok.reason.includes(CONSOLE_REV.slice(0, 12)), ok.reason);

    const drifted = await doctorReport(deps({ skillCopy: () => skillCopyReport({ configDirs: [here, behind], consoleRev: CONSOLE_REV, copyRoot: null }) }));
    const row = drifted.rows.find((r) => r.id === 'skill')!;
    assert.equal(row.status, 'fail');
    assert.equal(row.blocking, false);
    assert.equal(drifted.ok, true, 'a drifted skill is told, never a failed doctor');
    assert.ok(row.reason.includes(behind) && row.reason.includes(OLDER_REV.slice(0, 12)), row.reason);
    assert.match(formatDoctor(drifted), /✗ Skill copy .*update it: /);
    assert.equal((await doctorReport(deps({ skillCopy: () => { throw new Error('unreadable'); } }))).rows
      .find((r) => r.id === 'skill')?.status, 'skip', 'a reader that throws is a skip, never a crash');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('SKILL-2 — the offline doctor reads the same copies, through the same reader, with no console answering', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-doctor-skill-cli-'));
  try {
    const behind = pluginDir(root, '.claude', OLDER_REV);
    const run = spawnSync(process.execPath, [join(REPO, 'bin', 'phase-console.mjs'), 'doctor', '--json'], {
      encoding: 'utf8', cwd: root, timeout: 60_000,
      // No `claude` and no `gh` on this PATH: the machine's own logins are never asked.
      env: {
        ...process.env, PHASE_CONSOLE_HOME: REPO, HOME: root, PE_CLAUDE_CONFIG_DIRS: behind,
        PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      },
    });
    const report = JSON.parse(run.stdout) as { mode: string; rows: DoctorRow[] };
    assert.equal(report.mode, 'offline');
    const row = report.rows.find((r) => r.id === 'skill');
    assert.ok(row, run.stderr);
    assert.ok(row.reason.includes(behind) && row.reason.includes(OLDER_REV.slice(0, 12)), row.reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ *
 * The `presence` row (control-tower phase 108, #194)
 * ------------------------------------------------------------------ */

/**
 * A run that moved to a profile account at a boundary spawned 13 phase
 * sessions the registry never saw — and the `hooks` row stayed green, because
 * it reads ONE settings file, the login's. The presence row reads every config
 * dir the pool's sessions run from.
 */
test('PR-1 — the pool grouped by config dir: the login for the machine login and a token, each profile its own', () => {
  const read = (path: string) => (path.includes('/work/') ? hooks({ path, installed: false, events: { SessionStart: false, SessionEnd: false, Stop: false, Notification: false } }) : hooks({ path }));
  const dirs = presenceDirs([
    { id: 'default', dir: '/home/someone/.claude' },
    { id: 'pasted', dir: '/home/someone/.claude' },
    { id: 'work', dir: '/state/accounts/work/config' },
  ], read);
  assert.deepEqual(dirs.map((one) => [one.dir, one.accounts]), [
    ['/home/someone/.claude', ['default', 'pasted']],
    ['/state/accounts/work/config', ['work']],
  ]);
  assert.equal(dirs[1]!.status?.path, '/state/accounts/work/config/settings.json', 'each dir\'s own settings file is what is read');
  const thrown = presenceDirs([{ id: 'x', dir: '/nope' }], () => { throw new Error('EACCES'); });
  assert.equal(thrown[0]!.status, null, 'a read that throws is unknown, never a crash');

  const green = presenceVerdict([dirs[0]!]);
  assert.equal(green.status, 'ok');
  assert.match(green.reason, /every pooled account's config dir/);
  const red = presenceVerdict(dirs);
  assert.equal(red.status, 'fail');
  assert.match(red.reason, /1 of 2 config dirs without the presence hook/);
  assert.match(red.reason, /work: not installed in \/state\/accounts\/work\/config\/settings\.json/);
  assert.deepEqual(red.warnings?.length, 1);
  assert.match(red.warnings![0]!, /phase-console install-hooks --settings \/state\/accounts\/work\/config\/settings\.json/);
  assert.match(presenceVerdict([{ ...dirs[1]!, status: hooks({ parseError: 'Unexpected token' }) }]).reason, /does not parse — Unexpected token/);
  assert.match(presenceVerdict([{ ...dirs[1]!, status: hooks({ stale: true }) }]).reason, /another checkout/);
  assert.equal(presenceVerdict(null).status, 'skip');
  assert.equal(presenceVerdict([]).status, 'skip');
});

test('PR-2 — a profile without the hook fails the presence row and never the report; an older deps builder is a skip', async () => {
  const report = await doctorReport(deps({
    presence: async () => [
      { dir: '/home/someone/.claude', accounts: ['default'], status: hooks() },
      { dir: '/state/accounts/account-4e86/config', accounts: ['account-4e86'], status: null },
    ],
  }));
  const row = report.rows.find((r) => r.id === 'presence')!;
  assert.equal(row.status, 'fail');
  assert.equal(row.blocking, false, 'the console provisions a profile at its next session — a report, not a stop');
  assert.match(row.reason, /account-4e86: \/state\/accounts\/account-4e86\/config\/settings\.json could not be read/);
  assert.equal(report.ok, true);
  assert.match(formatDoctor(report), /✗ Presence on every account .*account-4e86/);

  const older = await doctorReport(deps({ presence: undefined }));
  assert.equal(older.rows.find((r) => r.id === 'presence')?.status, 'skip');
});

test('PR-3 — the offline doctor reads the instance\'s pooled accounts off disk, and names the profile dir that lacks the hook', async () => {
  const { instanceStateDir, registerInstance } = await import('../shared/instances.mjs');
  const { installHooks } = await import('../server/hooks-install.ts');
  const root = mkdtempSync(join(tmpdir(), 'pc-doctor-presence-'));
  let stateDir: string | undefined;
  try {
    mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
    // A registered console on a port nothing listens on, named by id: the
    // doctor must read it off disk, never ask whichever console holds the
    // default's port (a cwd under /var resolves as /private/var, which is not
    // the registered spelling, and the walk would find a default candidate).
    // Pro registers a NON-default one; the free tree's registry holds one slot,
    // always the default, so there the root is that.
    const patch: { name: string; port: number; default?: boolean } = { name: 'pr3', port: 1 };
    const entry = registerInstance(root, patch);
    assert.ok(entry, 'the root is registered');
    stateDir = instanceStateDir(entry.id, entry.default === true);
    const env = {
      ...process.env, PHASE_CONSOLE_HOME: REPO, HOME: root,
      PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    };
    const doctorJson = () => {
      const run = spawnSync(process.execPath, [join(REPO, 'bin', 'phase-console.mjs'), 'doctor', '--json', '--instance', entry.id], {
        encoding: 'utf8', cwd: root, timeout: 60_000, env,
      });
      return JSON.parse(run.stdout) as { mode: string; instance: { id: string; default: boolean } | null; rows: DoctorRow[] };
    };
    const accountsDir = join(stateDir, 'accounts');
    mkdirSync(join(accountsDir, 'work', 'config'), { recursive: true });
    writeFileSync(join(accountsDir, 'accounts.json'), JSON.stringify({
      version: 1, accounts: [{ id: 'work', kind: 'profile', name: 'work', createdAt: NOW }],
    }));
    installHooks({ skillDir: REPO, settingsPath: join(root, '.claude', 'settings.json') });

    const report = doctorJson();
    assert.equal(report.mode, 'offline');
    const row = report.rows.find((r) => r.id === 'presence')!;
    assert.equal(row.status, 'fail', row.reason);
    assert.ok(row.reason.includes(join(accountsDir, 'work', 'config', 'settings.json')), row.reason);
    assert.ok(!row.reason.includes(join(root, '.claude')), `the login has it: ${row.reason}`);

    installHooks({ skillDir: REPO, settingsPath: join(accountsDir, 'work', 'config', 'settings.json') });
    const fixed = doctorJson().rows.find((r) => r.id === 'presence')!;
    assert.equal(fixed.status, 'ok', fixed.reason);
  } finally {
    rmSync(root, { recursive: true, force: true });
    // The default's state is the state home itself: take the pool back out.
    if (stateDir) rmSync(join(stateDir, 'accounts'), { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ *
 * The `git` row (5.1.0, errand E7)
 * ------------------------------------------------------------------ */

/**
 * Why this row exists, in one incident.
 *
 * Under launchd the console's `PATH` leads with `/usr/bin`, where macOS keeps
 * Apple's `git` SHIM. Until `xcodebuild -license` has been accepted that shim
 * exits 69 and prints the licence notice to stderr — for every invocation, of
 * every subcommand, forever. On 2026-09-16 this console's own run `f0da619a`
 * therefore read its repository as `not-a-repo`, was refused isolation, and
 * degraded to the shared root. `doctor` reported the environment HEALTHY
 * throughout, because nothing it probed ran git.
 *
 * So the row runs git under **this process's own `PATH`** rather than a shell's:
 * a probe that finds the Homebrew git a developer has in their interactive
 * shell answers a question nobody asked, and answers it reassuringly.
 */
test('GIT-1 — an unaccepted Xcode licence is a red row that names the command', () => {
  const verdict = gitVerdict({
    version: null,
    code: 69,
    stderr: 'You have not agreed to the Xcode license agreements. Please run sudo xcodebuild -license.',
    insideWorkTree: null,
  });
  assert.equal(verdict.status, 'fail');
  assert.match(verdict.reason, /xcodebuild -license/, 'the errand is the useful half of this row');
});

test('GIT-2 — git missing from PATH is a fail, not a skip: nothing this console does works without it', () => {
  const verdict = gitVerdict({ version: null, code: null, insideWorkTree: null });
  assert.equal(verdict.status, 'fail');
  assert.match(verdict.reason, /PATH/);
});

test('GIT-3 — a working git over an open repository is ok, and says which git', () => {
  const verdict = gitVerdict({
    version: 'git version 2.39.5 (Apple Git-154)',
    code: 0,
    insideWorkTree: true,
    path: '/usr/bin/git',
    root: '/home/someone/demo',
  });
  assert.equal(verdict.status, 'ok');
  assert.match(verdict.reason, /2\.39\.5/);
  assert.match(verdict.reason, /\/usr\/bin\/git/, 'WHICH git is the whole point — two are usually installed');
});

test('GIT-4 — git works but the root is not a repository: that is the symptom E7 produced', () => {
  const verdict = gitVerdict({ version: 'git version 2.50.0', code: 0, insideWorkTree: false, root: '/home/someone/demo' });
  assert.equal(verdict.status, 'fail');
  assert.match(verdict.reason, /not a git repository/);
});

test('GIT-5 — no source directory open is ok, not a fail: there is nothing to be inside', () => {
  const verdict = gitVerdict({ version: 'git version 2.50.0', code: 0, insideWorkTree: null });
  assert.equal(verdict.status, 'ok');
});

test('GIT-6 — a probe that could not run is a skip, which is not the same as a failure', () => {
  assert.equal(gitVerdict(null).status, 'skip');
});

test('GIT-7 — the row is in the report, blocking, and a red one fails the exit code', async () => {
  const green = await doctorReport(deps());
  const row = green.rows.find((one: DoctorRow) => one.id === 'git');
  assert.ok(row, `there is no git row: ${green.rows.map((one: DoctorRow) => one.id).join(', ')}`);
  assert.equal(row.blocking, true, 'a console whose git is broken cannot do anything at all');
  assert.equal(doctorExitCode(green), 0);

  const red = await doctorReport(deps({ git: async () => ({ version: null, code: 69, stderr: 'Xcode license', insideWorkTree: null }) }));
  assert.equal(doctorExitCode(red), 1, 'E7 must be an exit code, not a sentence nobody reads');
  assert.equal(red.firstFailing?.id, 'git');
});

/* ------------------------------------------------------------------ *
 * The `node` row — this console's node arguments, and its unit's
 * ------------------------------------------------------------------ */

/**
 * A console's heap is a NODE argument, so `process.argv` never shows it and a
 * console started without one runs on V8's default with nothing anywhere
 * saying so. The row reports what the process actually runs with.
 */
test('NODE-1 — the node row reports this console’s execArgv, and a console with none runs on V8’s default heap', async () => {
  const given = nodeArgsVerdict({ execArgv: [HEAP] });
  assert.equal(given.status, 'ok');
  assert.match(given.reason, /--max-old-space-size=6144/);
  const none = nodeArgsVerdict({ execArgv: [] });
  assert.equal(none.status, 'ok');
  assert.match(none.reason, /default heap/);
  assert.equal(nodeArgsVerdict({ execArgv: null }).status, 'skip', 'no console answered: its arguments are its own to report');

  // In the report: never blocking, and read from THIS process when the running
  // console builds the report itself — offline there is no process to ask.
  const report = await doctorReport(deps({ execArgv: undefined }));
  const row = report.rows.find((r) => r.id === 'node')!;
  assert.equal(row.blocking, false);
  assert.deepEqual((row.detail as { execArgv: string[] }).execArgv, process.execArgv);
  const offline = await doctorReport(deps({ mode: 'offline', execArgv: undefined, unit: async () => null }));
  assert.equal(offline.rows.find((r) => r.id === 'node')?.status, 'skip');
});

/* ------------------------------------------------------------------ *
 * The `pty` row — node-pty's spawn helper (control-tower #89)
 * ------------------------------------------------------------------ */

/**
 * npm 11 skips node-pty's install scripts, so an `npm ci` leaves its helper
 * 0644, and every terminal then fails `posix_spawnp failed` — a message that
 * says nothing about a mode bit. The doctor names the file and the fix.
 */
test('PTY-1 — a spawn helper nothing may execute fails the pty row, naming the file and the chmod; never blocking', async () => {
  const path = '/home/someone/console/viewer/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper';
  const broken = ptyHelperVerdict({ state: 'not-executable', path, mode: 0o644 });
  assert.equal(broken.status, 'fail');
  assert.match(broken.reason, /0644/);
  assert.match(broken.reason, /posix_spawnp/);
  assert.ok(broken.reason.includes(`chmod +x ${path}`), broken.reason);
  assert.equal(ptyHelperVerdict({ state: 'executable', path, mode: 0o755 }).status, 'ok');
  assert.equal(ptyHelperVerdict({ state: 'absent' }).status, 'skip');
  assert.equal(ptyHelperVerdict({ state: 'no-helper', root: '/x/node-pty' }).status, 'skip');

  const report = await doctorReport(deps({ ptyHelper: () => ({ state: 'not-executable', path, mode: 0o644 }) }));
  const row = report.rows.find((r) => r.id === 'pty')!;
  assert.equal(row.status, 'fail');
  assert.equal(row.blocking, false, 'terminals are optional — everything else still works');
  assert.equal(report.ok, true);
  assert.match(formatDoctor(report), /✗ Terminal helper .*chmod \+x/);
});

test('PTY-2 — spawnHelperFacts reads the helper node-pty would execute, beside the pty.node it loads', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-doctor-pty-'));
  try {
    assert.deepEqual(spawnHelperFacts(null), { state: 'absent' });
    assert.deepEqual(spawnHelperFacts(root), { state: 'no-helper', root });
    const prebuild = join(root, 'prebuilds', `${process.platform}-${process.arch}`);
    mkdirSync(prebuild, { recursive: true });
    writeFileSync(join(prebuild, 'pty.node'), '');
    writeFileSync(join(prebuild, 'spawn-helper'), '#!/bin/sh\n', { mode: 0o644 });
    chmodSync(join(prebuild, 'spawn-helper'), 0o644);
    assert.deepEqual(spawnHelperFacts(root), { state: 'not-executable', path: join(prebuild, 'spawn-helper'), mode: 0o644 });
    chmodSync(join(prebuild, 'spawn-helper'), 0o755);
    assert.equal(spawnHelperFacts(root).state, 'executable');
    // A local build wins when it is the one that loads: node-pty looks there first.
    const release = join(root, 'build', 'Release');
    mkdirSync(release, { recursive: true });
    writeFileSync(join(release, 'pty.node'), '');
    writeFileSync(join(release, 'spawn-helper'), '#!/bin/sh\n', { mode: 0o644 });
    chmodSync(join(release, 'spawn-helper'), 0o644);
    assert.deepEqual(spawnHelperFacts(root), { state: 'not-executable', path: join(release, 'spawn-helper'), mode: 0o644 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});



test('a console whose doctor does not answer fails the Console row instead of passing on disk rows (#279)', () => {
  const missed = consoleVerdict({ healthy: true, liveMissed: 'did not answer GET /api/doctor within 30 s' }, 4123);
  assert.equal(missed.status, 'fail');
  assert.match(missed.reason, /the console on :4123 answers, but did not answer GET \/api\/doctor within 30 s — its live rows are unknown and the rows above were read from disk/);
  assert.doesNotMatch(missed.reason, /before doctor existed/);
});

test('askConsole: a slow /api/doctor is reported as slow, a 404 alone is a pre-doctor build (#279)', async () => {
  const { createServer } = await import('node:http');
  const { askConsole, DOCTOR_ROUTE_TIMEOUT_MS } = await import('../../bin/doctor-verb.mjs');
  assert.ok(DOCTOR_ROUTE_TIMEOUT_MS >= 20_000, 'the doctor route must outlast the slowest probe it runs');
  let doctorMode: 'slow' | '404' | 'ok' = 'slow';
  const held: import('node:http').ServerResponse[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/api/state') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ health: { healthy: true }, serverStale: false, execArgv: ['--max-old-space-size=6144'] }));
      return;
    }
    if (req.url === '/api/doctor') {
      if (doctorMode === 'slow') { held.push(res); return; }
      if (doctorMode === '404') { res.statusCode = 404; res.end('{}'); return; }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ rows: [], ok: true }));
      return;
    }
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const port = (server.address() as import('node:net').AddressInfo).port;
  try {
    const slow = await askConsole(port, 300);
    assert.equal(slow.report, undefined);
    assert.equal(slow.state.liveMissed, 'did not answer GET /api/doctor within 0.3 s');
    assert.equal(slow.state.version, undefined);
    assert.deepEqual(slow.execArgv, ['--max-old-space-size=6144']);
    assert.equal(consoleVerdict(slow.state, port).status, 'fail');

    doctorMode = '404';
    const old = await askConsole(port, 300);
    assert.equal(old.state.liveMissed, undefined);
    assert.match(old.state.version, /a build from before doctor existed/);
    assert.equal(consoleVerdict(old.state, port).status, 'ok');

    doctorMode = 'ok';
    assert.deepEqual((await askConsole(port, 300)).report, { rows: [], ok: true });
  } finally {
    for (const res of held) res.destroy();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
