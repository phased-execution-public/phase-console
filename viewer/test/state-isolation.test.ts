/**
 * The suite writes under its own temporary directory, and nowhere else.
 *
 * This exists because it once did not. A phase lock owned by
 * `test…/test` turned up in a real handoff folder — in a plan
 * nobody was working on — and `phase-lock.sh conflicts` scans every plan, so
 * that one stray file refused a claim on unrelated work until someone found and
 * deleted it by hand. Whatever wrote it, the shape of the accident is the same:
 * a test booting real machinery against the operator's real state.
 *
 * Two rules keep it from happening again, and both are checked here rather than
 * remembered:
 *
 *   1. Every console the suite spawns gets its own `XDG_CONFIG_HOME` — the
 *      console keeps everything it persists under that one directory, so an
 *      isolated one means an isolated console.
 *   2. Every console the suite spawns gets a sandbox `--root`. Without one it
 *      opens whatever the config remembers, which on a working machine is the
 *      operator's real plan library, and then watches it, schedules against it
 *      and offers to write to it.
 *
 * Both are enforced by construction: `test/spawn-console.ts` is the only way to
 * spawn one. The source check below is what stops the next test file from
 * quietly going back to a bare `spawn()`.
 */

// The guard this suite polices also polices IT: sandbox before ../server loads.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { availableParallelism, loadavg } from 'node:os';

import { VIEWER_DIR } from '../server/config.ts';
import { DEFAULT_LOAD_FACTOR, loadReading, loadReason } from '../shared/orchestration-model.js';
import { endConsoles, sandbox, spawnConsole } from './spawn-console.ts';

const TEST_DIR = join(VIEWER_DIR, 'test');

/**
 * The one that reaches people. `~/.local/state/phase-console/push/subscriptions.json`
 * is the operator's actual subscribed browsers and phones; anything that
 * constructs a real Service or spawns a real console loads it and can deliver.
 * It happened: a shutdown test's console announced its own shutdown, and the
 * notification arrived on the operator's machine from a console they never
 * started.
 */
test('no test file touches the console state directory for real', () => {
  // Deliberately "imports anything from server/" rather than a list of the
  // modules that resolve STATE_DIR. Those seven are reached transitively as
  // often as directly — `runner/transcript.ts` pulls in `runner/state.ts`, and
  // an import list that has to be right about the whole graph is an import list
  // that will be wrong. Redirecting costs one line and is never wrong.
  const consumers = /from '\.\.\/server\//;
  const offenders: string[] = [];

  for (const file of readdirSync(TEST_DIR).filter((f) => f.endsWith('.test.ts'))) {
    const source = readFileSync(join(TEST_DIR, file), 'utf8');
    if (!consumers.test(source)) continue;
    // Either redirect inline before your own dynamic imports, or import the
    // sandbox module first. Both resolve before `server/config.ts` reads them.
    const serverAt = source.search(consumers);
    const sandboxAt = source.search(/'\.\/state-sandbox\.ts'/);
    const inlineAt = source.search(/XDG_STATE_HOME/);
    const redirectAt = [sandboxAt, inlineAt].filter((at) => at >= 0).sort((a, b) => a - b)[0] ?? -1;
    // Present AND first: a redirect below a server import runs after the
    // damage — static imports evaluate in source order.
    if (redirectAt < 0 || redirectAt > serverAt) offenders.push(file);
  }

  assert.deepEqual(offenders, [],
    `these files would read the operator's real push subscriptions — import './state-sandbox.ts' first:\n  ${offenders.join('\n  ')}`);
});

test('a sandboxed console keeps its state out of the real state directory', async (t) => {
  const port = await freePort();
  const { child, box } = spawnConsole(VIEWER_DIR, port, [], { withRoot: true });
  t.after(async () => { await endConsoles(box, [child]); });
  if (!await up(port)) assert.fail('the console did not come up');

  // A console writes its log the moment it starts; that it landed in the
  // sandbox is proof the whole state directory moved with it — push register
  // included, which is the file this is really about.
  assert.ok(existsSync(join(box.stateHome, 'phase-console')),
    `the console put its state somewhere else — expected it under ${box.stateHome}`);
});

/**
 * Every file that may boot a console for a test: the node suite's `test/` and
 * the real-browser harness's `e2e/` (its fixture console is the one a whole
 * tour runs against), relative to `viewer/`.
 */
function spawnerCandidates(): string[] {
  const e2e = join(VIEWER_DIR, 'e2e');
  return [
    ...readdirSync(TEST_DIR).filter((f) => f.endsWith('.ts')).map((f) => `test/${f}`),
    ...(existsSync(e2e) ? filesUnder(e2e) : [])
      .filter((f) => /\.(ts|mjs|js)$/.test(f) && !/\/e2e\/\./.test(f)) // not .shots/ or .results/
      .map((f) => f.slice(VIEWER_DIR.length + 1)),
  ];
}

/** The server entry point named inside a spawn argv is the tell. Naming it in
 * prose or in a path is fine; handing it to a child process is not. */
const spawnsConsoleDirectly = (source: string): boolean =>
  /spawn\([^)]*\bserver['"]?\s*,\s*['"]index\.ts|spawn\([^)]*server\/index\.ts/s.test(source);

test('no test file spawns the console without the sandbox helper', () => {
  const offenders: string[] = [];
  for (const file of spawnerCandidates()) {
    if (file === 'test/spawn-console.ts') continue;
    if (spawnsConsoleDirectly(readFileSync(join(VIEWER_DIR, file), 'utf8'))) offenders.push(file);
  }
  assert.deepEqual(offenders, [],
    `these files spawn a console directly — use spawnConsole() from test/spawn-console.ts:\n  ${offenders.join('\n  ')}`);
});

test('the spawn scan reaches the browser harness, and would name an e2e fixture that spawns the console itself', () => {
  assert.ok(spawnerCandidates().includes('e2e/fixture/console.ts'),
    'the scan no longer reads e2e/ — the tour\'s console could boot unsandboxed and nothing would say so');
  // Assembled, so this file's own source is not the offender it describes.
  const entry = ['server', 'index.ts'].join('/');
  const direct = `spawn(process.execPath, ['${entry}', '--port', '4961'])`;
  assert.equal(spawnsConsoleDirectly(direct), true, 'a fixture handing server/index.ts to spawn() must be caught');
  assert.equal(spawnsConsoleDirectly("spawnConsole(VIEWER, port, ['--no-converge'], { sandbox: box })"), false);
});

test('no test points a live console at the operator\'s real plan library', () => {
  const offenders: string[] = [];
  for (const file of readdirSync(TEST_DIR).filter((f) => f.endsWith('.ts'))) {
    const source = readFileSync(join(TEST_DIR, file), 'utf8');
    // `PHASE_CONSOLE_TEST_ROOT` is a *reading* root for the parity tests. A
    // `--root` argument next to it is a console told to open real work.
    if (/--root['"]?\s*,\s*[^)\n]*PHASE_CONSOLE_TEST_ROOT/.test(source)) offenders.push(file);
  }
  assert.deepEqual(offenders, [],
    `a spawned console must never be rooted at the real library:\n  ${offenders.join('\n  ')}`);
});

/**
 * The runtime half: boot one for real and prove its whole footprint landed in
 * the sandbox. A source check alone would pass just as happily if the helper
 * stopped isolating anything.
 */
test('a spawned console keeps its state inside the sandbox', async (t) => {
  const port = await freePort();
  const { child, box } = spawnConsole(VIEWER_DIR, port, [], { withRoot: true });
  t.after(async () => { await endConsoles(box, [child]); });

  if (!await up(port)) assert.fail('the console did not come up');

  // Ask it to remember something: `/api/prefs` is the write every console makes
  // whether or not `--allow-writes` was passed, so it is the honest probe.
  const wrote = await post(port, '/api/prefs', JSON.stringify({ theme: 'dark' }));
  assert.equal(wrote, 200);

  const configFile = join(box.configHome, 'phase-console', 'config.json');
  assert.ok(existsSync(configFile), `the console wrote its config somewhere else — expected ${configFile}`);
  assert.match(readFileSync(configFile, 'utf8'), /"theme"\s*:\s*"dark"/);

  // And it is reading the sandbox library, not one it remembered from elsewhere.
  const state = JSON.parse(await get(port, '/api/state')) as { root?: { path?: string } };
  assert.equal(state.root?.path, box.root);
});

/* ------------------------------------------------------------------ *
 * Plumbing
 * ------------------------------------------------------------------ */

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function call(port: number, path: string, init: { method?: string; body?: string } = {}): Promise<{
  status: number; body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path, method: init.method ?? 'GET',
      headers: init.body ? { 'content-type': 'application/json', 'x-phase-console': '1' } : {},
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

async function up(port: number, tries = 1200): Promise<boolean> { // ~60 s: a console boot outran a 10 s window at load 60 (control-tower phase 116)
  for (let i = 0; i < tries; i++) {
    try { if ((await call(port, '/api/state')).status === 200) return true; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

async function get(port: number, path: string): Promise<string> {
  return (await call(port, path)).body;
}

async function post(port: number, path: string, body: string): Promise<number> {
  return (await call(port, path, { method: 'POST', body })).status;
}

test('the belt itself: a test that resolves the real state or config dir THROWS', async () => {
  const { stateHome, configHome } = await import('../shared/instances.mjs');
  const { homedir } = await import('node:os');
  const { join: joinPath } = await import('node:path');
  // This process runs under node --test, so the guard is armed; passing the
  // real home explicitly must throw with the fix in the message.
  assert.throws(
    () => stateHome({ XDG_STATE_HOME: joinPath(homedir(), '.local', 'state') }),
    /state-sandbox\.ts|XDG_STATE_HOME/,
  );
  assert.throws(
    () => configHome({ XDG_CONFIG_HOME: joinPath(homedir(), '.config') }),
    /XDG_CONFIG_HOME/,
  );
  // The sandboxed resolution this very suite runs under passes.
  assert.ok(stateHome().includes('phase-console'));
  // And the escape hatch covers deliberate real reads.
  process.env.PHASE_CONSOLE_ALLOW_REAL_STATE = '1';
  try {
    assert.ok(stateHome({ XDG_STATE_HOME: joinPath(homedir(), '.local', 'state') }));
  } finally { delete process.env.PHASE_CONSOLE_ALLOW_REAL_STATE; }
});

/* ------------------------------------------------------------------ *
 * The fixture roots, and the bats suites (zero-touch-console phase 2)
 * ------------------------------------------------------------------ */

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else out.push(full);
  }
  return out;
}

const REPO = join(VIEWER_DIR, '..');

/**
 * The bash half of the suite. `tests/unit/*.bats` boots scripts, not the
 * console — but a bats file that DID start one (`server/index.ts`, `viewer/run`,
 * `phase-console.mjs start`) would do it with the operator's real
 * `XDG_STATE_HOME`, since `state-sandbox.ts` is a node module. The rule for
 * such a file is the rule the node suites live by, spelled the bash way: it
 * exports `XDG_STATE_HOME` into `$BATS_TEST_TMPDIR` before anything runs.
 */
test('a bats suite that boots the console does it under a sandboxed XDG_STATE_HOME', () => {
  const offenders: string[] = [];
  for (const file of filesUnder(join(REPO, 'tests'))) {
    if (!/\.(bats|bash|sh)$/.test(file)) continue;
    const source = readFileSync(file, 'utf8');
    const boots = /server\/index\.ts|viewer\/run\b|phase-console\.mjs\s+(?:start|serve)/.test(source);
    if (!boots) continue;
    // Into a directory of its own — `$BATS_TEST_TMPDIR`, a `mktemp` root — and
    // never one resolved from `$HOME`.
    if (!/export XDG_STATE_HOME=["']?\$\{?(?!HOME\b)\w+/.test(source)) offenders.push(file.slice(REPO.length + 1));
  }
  assert.deepEqual(offenders, [],
    `these bats files start a console without exporting XDG_STATE_HOME into a temp root first:\n  ${offenders.join('\n  ')}`);
});

/**
 * Fixtures are read by tests and copied by hand; a fixture that points at a
 * real machine is a fixture a test can follow home. The journal fixture under
 * `viewer/test/fixtures/journals/` is a slice of the hub console's own runs,
 * scrubbed by its builder — this is the check that the scrub held, and that
 * the plan fixtures the bats suites use (`tests/fixtures/plans/`) never grew
 * a real path either.
 */
test('the fixture roots hold nothing that points at a real machine', () => {
  const FORBIDDEN: [RegExp, string][] = [
    [/\/Users\//, 'a macOS home path'],
    // A state directory under a REAL home — `~`, `$HOME`, a macOS account. The
    // journal fixture's argv name `/home/operator/.local/state/…`, which is the
    // builder's placeholder home and points at nobody's machine.
    [/(?:~|\$HOME|\/Users\/[^/\s]+)\/\.local\/state/, "the console's real state directory"],
    [/XDG_STATE_HOME=\$HOME|XDG_STATE_HOME=~/, 'a state home resolved from $HOME'],
    [/[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|invalid)\b|x\.com\b)[A-Za-z0-9-]+\.[A-Za-z]{2,}/, 'an email address that is not a placeholder'],
  ];
  const offenders: string[] = [];
  for (const dir of [join(REPO, 'tests', 'fixtures'), join(VIEWER_DIR, 'test', 'fixtures')]) {
    for (const file of filesUnder(dir)) {
      const source = readFileSync(file, 'utf8');
      for (const [re, what] of FORBIDDEN) {
        const m = re.exec(source);
        if (m) offenders.push(`${file.slice(REPO.length + 1)}: ${what} (${m[0].slice(0, 40)})`);
      }
    }
  }
  assert.deepEqual(offenders, [], `scrub these before they are committed:\n  ${offenders.join('\n  ')}`);
});

/**
 * A test reads a quiet machine (control-tower phase 34). The scheduler holds
 * every NEW admission while the 5-minute load is above the guard's factor ×
 * the cores (phase 100, `loadHolder`), and a `Service` reads the real
 * `os.loadavg()` — so on a busy machine every `admit()` a test awaited queued
 * for ever. Two free-tree tests sat out their whole 600 s in the 6.0.0 gate,
 * and a console `zero-touch-e2e` spawns never boarded its phase. The sandbox
 * holds the load still the way the e2e fixture always has
 * (`e2e/fixture/steady-load.mjs`): in this process, and in every console a
 * test spawns.
 */
test('a test reads a quiet machine: the load guard never holds an admission a test awaits', () => {
  assert.deepEqual(loadavg(), [1, 1, 1]);
  const reading = loadReading({ avg5: loadavg()[1] ?? 0, cores: availableParallelism(), factor: DEFAULT_LOAD_FACTOR });
  assert.equal(reading.holding, false, loadReason(reading));
});

/**
 * …and so does every file that reaches the server without the sandbox. A file
 * that redirects inline reaches `../server/` by `await import(…)` after its own
 * redirect, so it never ran `state-sandbox.ts`, and two of them were the two
 * that hung: it imports the shim itself.
 */
test('every test file that reaches the server reads a quiet machine', () => {
  const reaches = /from '\.\.\/server\/|import\('\.\.\/server\//;
  const holds = /'\.\/state-sandbox\.ts'|'\.\.\/e2e\/fixture\/steady-load\.mjs'/;
  const offenders = readdirSync(TEST_DIR)
    .filter((file) => file.endsWith('.test.ts'))
    .filter((file) => {
      const source = readFileSync(join(TEST_DIR, file), 'utf8');
      return reaches.test(source) && !holds.test(source);
    });
  assert.deepEqual(offenders, [],
    `these files read the machine's real load, which holds every admission on a busy machine — import '../e2e/fixture/steady-load.mjs' first:\n  ${offenders.join('\n  ')}`);
});

test('a console a test spawns reads the same quiet machine', () => {
  const box = sandbox('steady-load');
  try {
    assert.match(box.env.NODE_OPTIONS ?? '', /--import=file:\S*\/e2e\/fixture\/steady-load\.mjs(?:\s|$)/);
  } finally {
    box.cleanup();
  }
});

/* ------------------------------------------------------------------ *
 * The login keychain (control-tower phase 116, #200)
 * ------------------------------------------------------------------ */

/**
 * No test reaches the operator's login keychain. `auto-recovery.test.ts`
 * RCV-10/ACC-3.2 registered a spare token account on a real `Service`, whose
 * `Accounts` runs the real `security`: every suite run wrote a token into the
 * keychain and deleted it again, went red whenever the keychain was locked, and
 * would have overwritten — then deleted — the token of an account the operator
 * had named "Spare". The belt is `realExec`'s: in a test process every
 * `security` subcommand but a lookup is refused before any child starts, with
 * the fix in the sentence. A lookup still runs — a real `Service` judges the
 * machine login by its item, and the run-start door refuses a signed-out one.
 */
const KEYCHAIN_REFUSED = /a test reached for the macOS login keychain/;

test('the keychain belt: a test that would write the real login keychain FAILS, naming the fix', async () => {
  const credentials = await import('../server/accounts/credentials.ts');
  // Asked first: without the belt this fails HERE, before anything below can
  // reach the real `security`.
  assert.equal(credentials.keychainRefused?.(), true, 'this test process may still reach the login keychain');
  const { Accounts } = await import('../server/accounts/index.ts');

  // The one writer, on the real exec — refused with ITS sentence, not hidden
  // behind the fixed "the keychain refused to store the secret".
  await assert.rejects(credentials.keychainStore(credentials.realExec, 'phase-console-account-belt', 'not-a-secret'), KEYCHAIN_REFUSED);
  // A token account's secret, on a Mac's backend…
  await assert.rejects(new credentials.Credentials(undefined, 'darwin').storeToken('belt', 'not-a-secret'), KEYCHAIN_REFUSED);
  // …and through the facade exactly as a `Service` builds it: no exec of its
  // own, which is how RCV-10's spare token reached the keychain.
  const accounts = new Accounts({ platform: 'darwin' });
  try {
    await assert.rejects(accounts.addToken('Spare', 'token-belt-aaaaaaaaaaaaaaaaaaaa'), KEYCHAIN_REFUSED);
  } finally {
    accounts.stop();
  }
  // A delete is refused too, by any spelling of the binary, and so is every
  // subcommand that is not a lookup — `dump-keychain` lists the whole keychain.
  await assert.rejects(credentials.realExec('/usr/bin/security', ['delete-generic-password', '-s', 'phase-console-account-belt']), KEYCHAIN_REFUSED);
  await assert.rejects(credentials.realExec('security', ['dump-keychain']), KEYCHAIN_REFUSED);
  await assert.rejects(credentials.realExec('security', []), KEYCHAIN_REFUSED);
  // What still runs is a lookup, and only a lookup.
  assert.deepEqual([...credentials.KEYCHAIN_READS].sort(), ['find-generic-password', 'find-internet-password']);
});

test('the keychain belt is armed by a test process or the sandbox, and by nothing a console carries in production', async () => {
  const { keychainRefused } = await import('../server/accounts/credentials.ts');
  const console_ = ['/usr/local/bin/node', '/opt/phase-console/viewer/server/index.ts', '--port', '4130', '--allow-run'];
  assert.equal(keychainRefused({}, console_), false, 'a console in production must reach its own keychain');
  assert.equal(keychainRefused({ PHASE_CONSOLE_KEYCHAIN: '1' }, console_), false);
  // A console a node test spawns inherits the runner's marker.
  assert.equal(keychainRefused({ NODE_TEST_CONTEXT: 'child-v8' }, console_), true);
  assert.equal(keychainRefused({ VITEST: 'true' }, console_), true);
  assert.equal(keychainRefused({}, ['node', '--test', 'test/accounts.test.ts']), true);
  assert.equal(keychainRefused({}, ['node', '--test-concurrency=1', 'test/accounts.test.ts']), true);
  // A test file run with plain `node`, which carries no marker, is armed by the
  // sandbox it imports — and so is every console a test spawns, which inherits
  // this environment.
  assert.equal(keychainRefused({ PHASE_CONSOLE_KEYCHAIN: '0' }, ['node', 'test/accounts.test.ts']), true);
  assert.equal(process.env.PHASE_CONSOLE_KEYCHAIN, '0', 'state-sandbox.ts no longer arms the keychain belt');
});

test('a console the sandbox hands over is armed by the sandbox itself — the browser tour\'s included', async () => {
  // Control-tower phase 123, phase 116's deferral. The e2e fixture
  // (`e2e/fixture/console.ts`) runs under plain `node`, imports no state
  // sandbox and carries no test marker, so a console it spawned inherited
  // nothing that armed the belt. Asked here with every marker taken away, as
  // the fixture's own process has none: the sandbox's, and the test runner's.
  const { keychainRefused } = await import('../server/accounts/credentials.ts');
  const saved = process.env.PHASE_CONSOLE_KEYCHAIN;
  delete process.env.PHASE_CONSOLE_KEYCHAIN;
  const box = sandbox('keychain-belt');
  try {
    const { NODE_TEST_CONTEXT: _runner, VITEST: _vitest, ...handed } = box.env;
    const console_ = ['node', join(VIEWER_DIR, 'server', 'index.ts'), '--port', '4999'];
    assert.equal(keychainRefused(handed, console_), true, 'a console the e2e fixture spawns may reach the login keychain');
  } finally {
    box.cleanup();
    process.env.PHASE_CONSOLE_KEYCHAIN = saved;
  }
});

/**
 * The usage belt (one-pool phase 30, #241). Every real `Service` a test builds
 * makes a usage poller with no `fetchFn` and no `base`, so it polled the
 * machine login's live meters: scope-fence SF-5 met the operator's weekly
 * meter at 100 % as a `usage-climbing` announcement. In a test process, or
 * under the sandbox's marker, such a poller asks no endpoint at all — and a
 * test that wants an answer injects one, which unseals it.
 */
test('the usage belt: a poller built as a Service builds it asks no endpoint in a test process', async () => {
  const { UsagePoller, usageSealed, USAGE_SEALED_DETAIL } = await import('../server/accounts/usage.ts');
  const savedFetch = globalThis.fetch;
  const savedBase = process.env.PHASE_CONSOLE_USAGE_BASE;
  delete process.env.PHASE_CONSOLE_USAGE_BASE;
  const reached: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    reached.push(String(url));
    throw new Error('a test reached the network');
  }) as typeof fetch;
  try {
    const poller = new UsagePoller({ resolveToken: async () => ({ token: 'tok' }), exec: async () => ({ stdout: '2.1.0' }) });
    try {
      const usage = await poller.refresh('default');
      assert.deepEqual(reached, [], 'a test process asked a usage endpoint');
      assert.equal(usage?.error, USAGE_SEALED_DETAIL, 'the sealed read says why it holds no meters');
      assert.equal(usage?.fetchedAt, undefined, 'a sealed read is not a reading');
    } finally {
      poller.stop();
    }
  } finally {
    globalThis.fetch = savedFetch;
    if (savedBase === undefined) delete process.env.PHASE_CONSOLE_USAGE_BASE;
    else process.env.PHASE_CONSOLE_USAGE_BASE = savedBase;
  }
  const console_ = ['/usr/local/bin/node', '/opt/phase-console/viewer/server/index.ts', '--port', '4130'];
  assert.equal(usageSealed({}, {}, console_), false, 'a console in production must read its own meters');
  assert.equal(usageSealed({}, { NODE_TEST_CONTEXT: 'child-v8' }, console_), true);
  assert.equal(usageSealed({}, { PHASE_CONSOLE_KEYCHAIN: '0' }, ['node', 'test/accounts.test.ts']), true);
  // What a test injects unseals it: a fetch, a base, or the environment's endpoint.
  const marked = { NODE_TEST_CONTEXT: 'child-v8' };
  assert.equal(usageSealed({ fetchFn: savedFetch }, marked, console_), false);
  assert.equal(usageSealed({ base: 'http://usage.test' }, marked, console_), false);
  assert.equal(usageSealed({}, { ...marked, PHASE_CONSOLE_USAGE_BASE: 'http://127.0.0.1:9' }, console_), false);
});
