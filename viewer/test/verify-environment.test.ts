/**
 * The machine, not the work: an `environment` verification outcome
 * (control-tower phase 89, #41's 2026-09-25 06:11Z comment).
 *
 * 26 records across four plans were permanent `verification.ok: false` on
 * phases whose work was complete, every one environmental on audit: a
 * `PRECONDITION FAILED` naming another plan's Metro log (retried twice,
 * unchanged), a refused connection to the port the phase's own `next start`
 * had served on until its session ended, a command the shell could not find.
 *
 * EV-1  an exit 127, a named `PRECONDITION` line, and a refused connection to a
 *       port the phase's own session served on are `environment` — never
 *       retried, and the verdict reads them `unproven`, not red; a refusal on a
 *       port the session never served on stays red
 * EV-2  a phase whose only failing lines are environmental settles on its work:
 *       no streak charge, no re-open, the record saying UNPROVEN and why
 * EV-3  (steady-console phase 17, #479) a Docker engine that does not answer is
 *       the machine's — `DOCKER_DOWN`, by the client's own words while a probe
 *       confirms it — never retried, never red, never `verify-timeout`
 * EV-4  (#479) a baseline line that could not run inherits nothing: at the
 *       verdict it is measured again, once, on a clean export of the boarding
 *       head; with no export, or the machine again, the red is the phase's own
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import * as verifyModule from '../server/runner/verify.ts';
import * as liveness from '../server/runner/liveness.ts';
import { Runner } from '../server/runner/runner.ts';
import type { VerifyOptions } from '../server/runner/verify.ts';
import { streakPhases, type RunState, type VerifySummary } from '../server/runner/state.ts';
import { journalFile } from '../server/runner/run-paths.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

// Namespace reads, so this file loads on a tree that has none of it: each
// assertion then fails on its own rather than the whole file on an import.
const environmentOf = (row: { ok: boolean; code: number; output: string; timedOut?: boolean }, ports?: number[]): string | null =>
  (verifyModule as unknown as { environmentOf?: typeof environmentOf }).environmentOf?.(row, ports) ?? null;
const servedPorts = (summary: string): number[] =>
  (liveness as unknown as { servedPorts?: (s: string) => number[] }).servedPorts?.(summary) ?? [];

test('EV-1: an exit 127, a PRECONDITION line and a refusal on the session\'s own port are the machine\'s — a foreign port is not', () => {
  assert.match(environmentOf({ ok: false, code: 127, output: 'bash: sweep-all-roles.sh: command not found' }) ?? '', /exit 127/);
  assert.match(
    environmentOf({ ok: false, code: 1, output: 'booting\nPRECONDITION FAILED: Metro already serving on :8081 but METRO_LOG (/tmp/x/metro-ios.log) empty\n' }) ?? '',
    /precondition failed: PRECONDITION FAILED: Metro already serving/,
  );
  const refused = { ok: false, code: 1, output: 'page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:8151/vendor' };
  assert.match(environmentOf(refused, [8151]) ?? '', /connection refused on :8151, a port the phase's own session served on/);
  assert.equal(environmentOf(refused, [3000]), null, 'a server the session never ran is not its own');
  assert.equal(environmentOf(refused), null);
  assert.equal(environmentOf({ ok: false, code: 1, output: 'not ok 1 - a real assertion' }), null, 'an ordinary red stays red');
  assert.equal(environmentOf({ ok: false, code: 124, output: 'PRECONDITION', timedOut: true }), null, 'a cut is verify-timeout\'s');
  // Which ports a session serves on — never a port it merely probes.
  assert.deepEqual(servedPorts('pnpm --filter shop next start -p 8151 > /tmp/next.log 2>&1 &'), [8151]);
  assert.deepEqual(servedPorts('PORT=4000 node server.js &'), [4000]);
  assert.deepEqual(servedPorts('python3 -m http.server 8000 &'), [8000]);
  assert.deepEqual(servedPorts('curl -sf http://localhost:8151/health'), []);
});

test('EV-1: the verifier never retries an environmental failure, and its verdict is unproven, not red', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pc-ev-')));
  TRASH.push(dir);
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'pre.sh'), '#!/bin/bash\necho "PRECONDITION FAILED: the dev database is at p85"\nexit 1\n', { mode: 0o755 });
  const summary = await verifyModule.verifyPhase('- `bash pre.sh`', { cwd: dir, timeoutMs: 30_000 });
  assert.equal(summary.ok, false);
  assert.equal(summary.ran.length, 1, 'an unchanged precondition is not run again');
  assert.match(summary.ran[0]!.environment ?? '', /precondition failed/);
  assert.deepEqual(summary.unproven?.map((row) => row.command), ['bash pre.sh']);
  assert.match(summary.reason, /could not be judged here — .*unproven, not a red/);
  const verdict = verifyModule.verificationVerdict(summary.ran) as { broke: unknown[]; unproven?: unknown[] };
  assert.equal(verdict.broke.length, 0, 'not a red');
  assert.equal(verdict.unproven?.length, 1);

  writeFileSync(join(dir, 'miss.sh'), '#!/bin/bash\nno-such-command-p89\n', { mode: 0o755 });
  const missing = await verifyModule.verifyPhase('- `bash miss.sh`', { cwd: dir, timeoutMs: 30_000 });
  assert.equal(missing.ran.length, 1, 'a 127 is not retried either');
  assert.match(missing.ran[0]!.environment ?? '', /exit 127/);
});

test('EV-2: a phase whose only failing line is environmental settles on its work — unproven, never charged, never re-opened', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-ev-run-')));
  TRASH.push(root);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done\n');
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
  execFileSync('git', ['init', '-q'], { cwd: root });
  const LINE = 'pnpm e2e';
  const calls: string[] = [];
  const runner = new Runner({
    scriptsDir: scripts,
    spawn: async () => {
      writeFileSync(join(root, '.done'), '');
      return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    verify: async (_text: string, opts: VerifyOptions): Promise<VerifySummary> => {
      calls.push(opts.purpose ?? 'verify');
      const row = { command: LINE, ok: false, code: 1, ms: 5, output: 'net::ERR_CONNECTION_REFUSED at http://127.0.0.1:8151/', environment: 'connection refused on :8151, a port the phase\'s own session served on — it stopped with the session' };
      return {
        ok: false, reason: `\`${LINE}\` could not be judged here — ${row.environment} (unproven, not a red)`, notRun: [], ran: [row],
        unproven: [{ command: LINE, why: row.environment }],
      } as VerifySummary;
    },
    verificationText: () => `\`${LINE}\``,
  } as never);
  const state = await runner.start({ slug: 'demo', root, autonomy: 'keep-going', autoRecover: true });
  await runner.wait();

  const record = state.phases['1'];
  assert.equal(record.status, 'done', `settled on its work (${record.note ?? ''})`);
  assert.equal(record.reopened, undefined, 'never re-opened');
  assert.deepEqual(streakPhases(state), [], 'never charged');
  assert.equal(state.halt ?? null, null, 'no halt');
  assert.match(record.note ?? '', /UNPROVEN — connection refused on :8151/);
  assert.deepEqual(record.verification?.unproven?.map((row) => row.command), [LINE]);
  assert.deepEqual(calls, ['verify'], 'one pass, no fix rung');
});

/* ------------------------------------------------------------------ *
 * EV-3 — the Docker engine down (#479)
 * ------------------------------------------------------------------ */

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/verify-outputs/${name}`, import.meta.url), 'utf8');
const DOWN = { ok: false, ms: 3, socket: '/tmp/no-engine.sock', detail: 'connect ENOENT /tmp/no-engine.sock' };
const UP = { ok: true, ms: 2, socket: '/tmp/engine.sock' };

test('EV-3: the Docker client\'s own words — either CLI generation — are DOCKER_DOWN, even on a line its clock cut', () => {
  const { DOCKER_DOWN } = verifyModule;
  assert.equal(environmentOf({ ok: false, code: 201, output: fixture('docker-down-daemon.txt') }), DOCKER_DOWN);
  assert.equal(environmentOf({ ok: false, code: 1, output: fixture('docker-down-api.txt') }), DOCKER_DOWN);
  assert.equal(environmentOf({ ok: false, code: 124, timedOut: true, output: fixture('docker-down-daemon.txt') }), DOCKER_DOWN,
    'a line that waited on a dead engine until its clock is DOCKER_DOWN, not verify-timeout');
  assert.equal(environmentOf({ ok: false, code: 1, output: 'error during connect: Get "http://%2F%2F.%2Fpipe%2Fdocker_engine/v1.24/version"' }), DOCKER_DOWN);
  // A suite that NAMED failing tests ran: the words beside them are the work's report.
  assert.equal(verifyModule.environmentOf({
    command: 'pytest', ok: false, code: 1, ms: 9, output: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock',
    failures: ['tests/test_a.py::test_one'],
  }), null);
  assert.match(DOCKER_DOWN, /the Docker engine does not answer/);
});

test('EV-3: a line whose client says the engine is down is not retried and reads unproven — while a probe confirms it; a live engine leaves it red', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pc-ev3-')));
  TRASH.push(dir);
  writeFileSync(join(dir, 'local.sh'), `#!/bin/bash\ncat <<'OUT'\n${fixture('docker-down-daemon.txt')}OUT\nexit 201\n`, { mode: 0o755 });
  const probes: unknown[] = [];
  const down = await verifyModule.verifyPhase('- `bash local.sh`', {
    cwd: dir, timeoutMs: 30_000, dockerProbe: async () => DOWN, onProbe: (probe) => { probes.push(probe); },
  });
  assert.equal(down.ran.length, 1, 'never retried: the engine will not start between attempts');
  assert.equal(down.ran[0]!.environment, verifyModule.DOCKER_DOWN);
  assert.deepEqual(down.unproven?.map((row) => row.command), ['bash local.sh']);
  assert.equal(down.timedOut, undefined);
  assert.equal(verifyModule.verificationVerdict(down.ran).broke.length, 0, 'never a red');
  assert.ok(probes.length >= 1, 'the probe that confirmed it was told');

  const up = await verifyModule.verifyPhase('- `bash local.sh`', { cwd: dir, timeoutMs: 30_000, dockerProbe: async () => UP });
  assert.equal(up.ran.at(-1)!.environment, undefined, 'the engine answers: the words are the work\'s report, a red');
  assert.equal(up.ran.length, 2, 'and a red is retried once, as before');
});

/* ------------------------------------------------------------------ *
 * EV-4 — a baseline line that could not run inherits nothing (#479)
 * ------------------------------------------------------------------ */

function gitRun(superproject = false): { root: string; scripts: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-ev4-')));
  TRASH.push(root);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, 'src.txt'), 'the work\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done\n');
  if (superproject) writeFileSync(join(root, '.gitmodules'), '');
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
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { root, scripts };
}

const LOCAL = 'task verify:local';
const RED_NOW: VerifySummary = {
  ok: false, reason: `\`${LOCAL}\` exited 1`, notRun: [],
  ran: [{
    command: LOCAL, ok: false, code: 1, ms: 9, output: 'FAILED tests/test_orders.py::test_totals_add_up - assert 3 == 4',
    failures: ['tests/test_orders.py::test_totals_add_up'],
  }],
};
const DOWN_AT_BASE: VerifySummary = {
  ok: false, reason: 'down', notRun: [],
  ran: [{ command: LOCAL, ok: false, code: 201, ms: 4, output: fixture('docker-down-daemon.txt'), environment: verifyModule.DOCKER_DOWN }],
  unproven: [{ command: LOCAL, why: verifyModule.DOCKER_DOWN }],
};

function remeasuring(h: { root: string; scripts: string }, again: VerifySummary) {
  const calls: string[] = [];
  const runner = new Runner({
    scriptsDir: h.scripts,
    verifyBaseline: () => true,
    spawn: async () => {
      writeFileSync(join(h.root, 'src.txt'), 'the work, changed by the session\n');
      writeFileSync(join(h.root, '.done'), '');
      return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    verify: async (_text: string, opts: VerifyOptions): Promise<VerifySummary> => {
      const purpose = opts.purpose ?? 'verify';
      calls.push(`${purpose}@${opts.cwd === h.root ? 'tree' : 'export'}`);
      if (purpose !== 'baseline') return RED_NOW;
      return calls.filter((call) => call.startsWith('baseline')).length === 1 ? DOWN_AT_BASE : again;
    },
    verificationText: () => `\`${LOCAL}\``,
  } as never);
  return { runner, calls };
}

function eventsOf(root: string, state: RunState): { event: string; data: Record<string, unknown> }[] {
  const file = journalFile(root, state.slug, state.id);
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
}

test('EV-4: the baseline line the engine stopped is re-measured once on a clean export of the boarding head — the same red there is inherited', async () => {
  const h = gitRun();
  const { runner, calls } = remeasuring(h, RED_NOW);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  assert.deepEqual(calls.filter((call) => call.startsWith('baseline')), ['baseline@export', 'baseline@export'],
    'measured at boarding, and once more at the verdict — on an export, never the session\'s tree');
  const line = state.phases['1'].baseline?.commands[0];
  assert.equal(line?.from, 'remeasured');
  assert.equal(line?.environment, undefined, 'what the base tree really reads now stands as its baseline');
  const remeasured = eventsOf(h.root, state).filter((entry) => entry.event === 'phase.verify-baseline-remeasured');
  assert.equal(remeasured.length, 1);
  assert.equal(remeasured[0]!.data.ok, false);
  assert.equal(state.phases['1'].status, 'done', state.phases['1'].note ?? '');
  assert.deepEqual(state.phases['1'].verification?.inherited?.map((red) => red.failures), [['tests/test_orders.py::test_totals_add_up']]);
});

test('EV-4: the machine again at the re-measure — the line stays one that could not run, and the red is the phase\'s own', async () => {
  const h = gitRun();
  const { runner } = remeasuring(h, DOWN_AT_BASE);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  const line = state.phases['1'].baseline?.commands[0];
  assert.equal(line?.from, 'remeasured');
  assert.equal(line?.environment, verifyModule.DOCKER_DOWN);
  assert.notEqual(state.phases['1'].status, 'done', 'a red over a line the base tree could not run is never inherited');
  assert.ok(!state.phases['1'].verification?.inherited?.length);
});

test('EV-4: a superproject is re-measured on a clean export of its boarding tree too (steady-console phase 19, #524) — the same red there is inherited', async () => {
  const h = gitRun(true);
  const { runner, calls } = remeasuring(h, RED_NOW);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  assert.deepEqual(calls.filter((call) => call.startsWith('baseline')), ['baseline@export', 'baseline@export'],
    'exported at boarding and at the re-measure, where phase 17 measured it in place and refused the re-measure');
  assert.deepEqual(state.phases['1'].baseline?.heads, { '': state.phases['1'].baseline?.head }, 'the heads it was measured on');
  const remeasured = eventsOf(h.root, state).filter((entry) => entry.event === 'phase.verify-baseline-remeasured');
  assert.equal(remeasured.length, 1);
  assert.equal(remeasured[0]!.data.refused, undefined, JSON.stringify(remeasured[0]!.data));
  assert.equal(state.phases['1'].status, 'done', state.phases['1'].note ?? '');
  assert.deepEqual(state.phases['1'].verification?.inherited?.map((red) => red.failures), [['tests/test_orders.py::test_totals_add_up']]);
});

test('EV-4: a superproject baseline measured in place records no heads, so no export stands for it — the red over a line that could not run is the phase\'s own', async () => {
  const h = gitRun(true);
  // A submodule its line enters (a program at the root names none, so it
  // enters every one) that git cannot check out: the boarding export is
  // refused and the baseline is measured in place.
  writeFileSync(join(h.root, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n');
  mkdirSync(join(h.root, 'sub'));
  writeFileSync(join(h.root, 'sub', '.git'), `gitdir: ${join(h.root, 'no-such-git-dir')}\n`);
  const { runner } = remeasuring(h, RED_NOW);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  assert.equal(state.phases['1'].baseline?.heads, undefined);
  const remeasured = eventsOf(h.root, state).filter((entry) => entry.event === 'phase.verify-baseline-remeasured');
  assert.equal(remeasured.length, 1);
  assert.match(String(remeasured[0]!.data.refused), /measured in place/, 'the refusal is named');
  assert.notEqual(state.phases['1'].status, 'done');
  assert.ok(!state.phases['1'].verification?.inherited?.length);
});

/* ------------------------------------------------------------------ *
 * EV-5 — a gitignored file the shared checkout holds (#515)
 * ------------------------------------------------------------------ */

test('EV-5 (#515): a red naming a gitignored file the run\'s checkout lacks and the shared checkout holds is `environment`, with both remedies', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pc-ev5-')));
  TRASH.push(base);
  const shared = join(base, 'hub');
  const mirror = join(base, 'runs', 'integration');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, stdio: 'ignore' });
  // The repository, in the shared checkout: credentials gitignored, and present.
  const backend = join(shared, 'apps', 'backend');
  mkdirSync(join(backend, 'deploy'), { recursive: true });
  writeFileSync(join(backend, '.gitignore'), 'deploy/credentials.yaml\n');
  writeFileSync(join(backend, 'drift.sh'), 'test -f deploy/credentials.yaml || { echo "missing $PWD/deploy/credentials.yaml"; exit 201; }\n');
  git(backend, 'init', '-q');
  git(backend, 'add', '-A');
  git(backend, 'commit', '-q', '-m', 'base');
  writeFileSync(join(backend, 'deploy', 'credentials.yaml'), 'token: x\n');
  // The run's mirror mounts it: a worktree, which holds no ignored file.
  mkdirSync(join(mirror, 'apps'), { recursive: true });
  git(backend, 'worktree', 'add', '-q', '--detach', join(mirror, 'apps', 'backend'));
  const mount = join(mirror, 'apps', 'backend');
  const opts = { cwd: mount, docsRoot: shared, mirrorRoot: mirror, timeoutMs: 60_000 } as VerifyOptions;

  const summary = await verifyModule.verifyPhase('- `bash drift.sh`', opts);
  const row = summary.ran.at(-1)!;
  assert.equal(row.code, 201);
  assert.match(row.environment ?? '', /`[^`]*deploy\/credentials\.yaml` is gitignored in its repository/, `got: ${row.environment ?? 'a red'}`);
  assert.ok((row.environment ?? '').includes(join(backend, 'deploy', 'credentials.yaml')), 'the shared copy, by its path');
  assert.match(row.environment ?? '', /\.worktreeinclude/);
  assert.match(row.environment ?? '', /worktreeCopyEnv/);
  assert.match(row.environment ?? '', /# shared-root/);
  assert.equal(summary.ran.length, 1, 'never retried');

  // A build's output is the work's to produce, whatever a stale shared copy holds.
  writeFileSync(join(backend, '.gitignore'), 'deploy/credentials.yaml\ndist/\n');
  writeFileSync(join(mount, '.gitignore'), 'deploy/credentials.yaml\ndist/\n');
  mkdirSync(join(backend, 'dist'));
  writeFileSync(join(backend, 'dist', 'app.js'), 'stale\n');
  const built = await verifyModule.verifyPhase('- `cat dist/app.js`', opts);
  assert.equal(built.ran.at(-1)!.environment, undefined, 'a missing build output stays the work\'s red');
    // Not ignored there: the work's red.
  writeFileSync(join(mount, '.gitignore'), '');
  const tracked = await verifyModule.verifyPhase('- `bash drift.sh`', opts);
  assert.equal(tracked.ran.at(-1)!.environment, undefined, 'a file the repository tracks is the work\'s to provide');
  writeFileSync(join(mount, '.gitignore'), 'deploy/credentials.yaml\n');
  // Absent from the shared checkout too: the work's red.
  rmSync(join(backend, 'deploy', 'credentials.yaml'));
  const nowhere = await verifyModule.verifyPhase('- `bash drift.sh`', opts);
  assert.equal(nowhere.ran.at(-1)!.environment, undefined, 'nobody has it: nothing to name');
  // Outside a mirror nothing is asked.
  writeFileSync(join(backend, 'deploy', 'credentials.yaml'), 'token: x\n');
  const bare = await verifyModule.verifyPhase('- `bash drift.sh`', { cwd: mount, timeoutMs: 60_000 } as VerifyOptions);
  assert.equal(bare.ran.at(-1)!.environment, undefined);
  // The output forms it reads.
  assert.deepEqual(verifyModule.missingNamed([
    'missing /a/b/deploy/credentials.yaml',
    'cat: deploy/c.yaml: No such file or directory',
    "FileNotFoundError: [Errno 2] No such file or directory: 'z.txt'",
    "Error: ENOENT: no such file or directory, open '/x/y.json'",
  ].join('\n')), ['/a/b/deploy/credentials.yaml', 'deploy/c.yaml', 'z.txt', '/x/y.json']);
  assert.deepEqual(verifyModule.missingNamed('error: missing dependency for the build'), [], 'a word in prose is no path');
});
