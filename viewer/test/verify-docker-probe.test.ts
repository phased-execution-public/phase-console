/**
 * The Docker engine, probed in seconds (steady-console phase 17, #470).
 *
 * ai-builder-v7's `task verify:local` and its `docker compose up -d` Setup ran
 * into a Docker socket nobody was answering for their whole clocks — and the
 * line again for its retry's: hours of a heavy seat for a line that could
 * never run, then a `verify-timeout` that blamed the clock.
 *
 * DP-1  `dockerPing` asks the engine's socket `GET /_ping` from node, no shell:
 *       a live engine answers OK; a missing socket, or one that never
 *       answers, is no answer — within its five seconds
 * DP-2  a Docker-led line, or a Docker-led `Setup:` command, is never started
 *       while the probe fails: `DOCKER_DOWN`, the probe asked once a pass and
 *       journalled `phase.verify-probe`, the pass done in under ten seconds;
 *       a line the ledgers once found waiting on a dead engine is Docker-backed
 *       whatever its words
 * DP-3  a line that HIDES its Docker call is ended `DOCKER_DOWN` within two
 *       samples of a `docker` client appearing among its descendants — never
 *       retried, never `verify-timeout`
 * DP-4  a hung line with no docker client below it is still cut at its clock,
 *       retried, and `verify-timeout` — never judged by the engine's state alone
 * DP-5  what a baseline could not run reaches the session: in its note beside
 *       the session, and in its boot prompt when measured before boarding
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DOCKER_DOWN, dockerPing, dockerSocket, foldCommand, verificationVerdict, verifyPhase, type DockerProbe, type VerifyOptions,
} from '../server/runner/verify.ts';
import { appendLedger, baselineBootBlock, dockerBackedLines, verificationsFile, type LedgerRow } from '../server/runner/verify-ledger.ts';
import { frameBaselineNote } from '../server/runner/runner-attempt.ts';
import { Runner } from '../server/runner/runner.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import type { RunState, VerifySummary } from '../server/runner/state.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

/** A short directory: a unix socket's path must fit in about a hundred bytes. */
function shortDir(): string {
  const dir = realpathSync(mkdtempSync('/tmp/pc-dp-'));
  TRASH.push(dir);
  return dir;
}

const DOWN: DockerProbe = { ok: false, ms: 2, socket: '/tmp/pc-dp-none/docker.sock', detail: 'connect ENOENT /tmp/pc-dp-none/docker.sock' };

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve) => { server.listen(path, () => resolve()); });
}

/* ------------------------------------------------------------------ *
 * DP-1 — the probe
 * ------------------------------------------------------------------ */

test('DP-1: GET /_ping on the engine\'s socket — OK from a live engine, no answer from a missing or silent one, in seconds', async () => {
  const dir = shortDir();
  const live = join(dir, 'live.sock');
  const engine = createServer((req, res) => { res.end(req.url === '/_ping' ? 'OK' : 'no'); });
  await listen(engine, live);
  const silent = join(dir, 'silent.sock');
  const hung = createServer(() => { /* never answers */ });
  await listen(hung, silent);
  try {
    const ok = await dockerPing({ env: { DOCKER_HOST: `unix://${live}` } });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(ok.socket, live);

    const started = Date.now();
    const missing = await dockerPing({ env: { DOCKER_HOST: `unix://${join(dir, 'none.sock')}` } });
    assert.equal(missing.ok, false);
    assert.ok(Date.now() - started < 5_000, 'a missing socket answers at once');

    const quiet = await dockerPing({ env: { DOCKER_HOST: `unix://${silent}` }, timeoutMs: 300 });
    assert.equal(quiet.ok, false, 'a socket that never answers is no answer');
    assert.ok(quiet.ms < 5_000);
  } finally {
    engine.close();
    hung.close();
  }
  // DOCKER_HOST first; a remote engine is not the machine's to probe.
  assert.equal(dockerSocket({ DOCKER_HOST: 'unix:///srv/engine/docker.sock' }), '/srv/engine/docker.sock');
  assert.equal(dockerSocket({ DOCKER_HOST: 'tcp://10.0.0.7:2376' }), 'remote');
});

/* ------------------------------------------------------------------ *
 * DP-2 — a Docker-backed line is never started into a dead engine
 * ------------------------------------------------------------------ */

test('DP-2: a Docker-led line and a Docker-led Setup command are recorded DOCKER_DOWN without starting — one probe, under ten seconds', async () => {
  const dir = shortDir();
  const probes: unknown[] = [];
  const started = Date.now();
  const summary = await verifyPhase('- `docker compose ps`\n- `docker info`', {
    cwd: dir, timeoutMs: 600_000, setupText: '- `docker compose up -d`',
    // A real probe of a socket that is not there — the machine's own answer.
    env: { ...process.env, DOCKER_HOST: `unix://${join(dir, 'no-engine.sock')}` },
    onProbe: (probe) => { probes.push(probe); },
    // As the verdict goes on past a line the machine could not run (#422).
    continuePast: (row) => Boolean(row.environment),
  });
  assert.ok(Date.now() - started < 10_000, `done in ${Date.now() - started} ms`);
  assert.equal(summary.setup?.environment, DOCKER_DOWN, 'the Setup command was not started either');
  assert.match(summary.setup?.output ?? '', /^not run: the Docker engine did not answer its probe/);
  assert.equal(summary.ran.length, 2, 'each line once: never retried');
  for (const row of summary.ran) {
    assert.equal(row.environment, DOCKER_DOWN);
    assert.equal(row.ms, 0, 'never started');
    assert.match(row.output, /^not run: the Docker engine did not answer its probe/);
  }
  assert.equal(verificationVerdict(summary.ran).broke.length, 0, 'never a red');
  assert.equal(probes.length, 1, 'asked once a pass');
  assert.deepEqual(Object.keys(probes[0] as object).sort().filter((key) => ['service', 'ok', 'ms'].includes(key)), ['ms', 'ok', 'service']);
  assert.equal((probes[0] as { service: string; ok: boolean }).service, 'docker');
});

/* ------------------------------------------------------------------ *
 * DP-3 / DP-4 — in flight: a client waiting on a dead engine, and a hang
 * ------------------------------------------------------------------ */

/** A `docker` client that waits — `sleep` under the client's name, as `ps` lists it. */
function stubDocker(dir: string): string {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  copyFileSync('/bin/sleep', join(bin, 'docker'));
  execFileSync('chmod', ['755', join(bin, 'docker')]);
  // macOS kills a copied platform binary on sight: sign the copy ad hoc.
  if (process.platform === 'darwin') execFileSync('codesign', ['--force', '--sign', '-', join(bin, 'docker')], { stdio: 'ignore' });
  return bin;
}

test('DP-3: a line that hides its Docker call is ended DOCKER_DOWN within two samples of a docker client below it — not retried, not a timeout', async () => {
  const dir = shortDir();
  const bin = stubDocker(dir);
  writeFileSync(join(dir, 'local.sh'), `#!/bin/bash\necho "bringing up the stack"\n"${bin}/docker" 60\necho "never"\n`, { mode: 0o755 });
  const started = Date.now();
  const summary = await verifyPhase('- `bash local.sh`', {
    cwd: dir, timeoutMs: 120_000, dockerProbe: async () => DOWN, dockerSampleMs: 250,
  });
  const ms = Date.now() - started;
  assert.equal(summary.ran.length, 1, 'never retried');
  const row = summary.ran[0]!;
  assert.equal(row.environment, DOCKER_DOWN, row.output);
  assert.equal(row.timedOut, undefined, 'not a cut: never verify-timeout');
  assert.match(row.output, /a docker client waited on an engine that does not answer/);
  assert.ok(ms < 10_000, `ended in ${ms} ms, not at its clock`);
  assert.equal(summary.timedOut, undefined);
});

test('DP-3: the ledger remembers — a line once ended DOCKER_DOWN is Docker-backed on the next pass, probed before it starts', async () => {
  const dir = shortDir();
  const marker = join(dir, 'started');
  const row: LedgerRow = {
    type: 'verification', slug: 'demo', phase: 3, run: 'r1', at: '2026-12-12T09:00:00.000Z', kind: 'verify',
    command: foldCommand('bash local.sh'), code: 124, ms: 600, ok: false, environment: DOCKER_DOWN,
  } as LedgerRow;
  const backed = dockerBackedLines([row]);
  assert.deepEqual([...backed], [row.command]);
  writeFileSync(join(dir, 'local.sh'), `#!/bin/bash\ntouch "${marker}"\n`, { mode: 0o755 });
  const summary = await verifyPhase('- `bash local.sh`', { cwd: dir, timeoutMs: 60_000, dockerBacked: backed, dockerProbe: async () => DOWN });
  assert.equal(summary.ran[0]!.environment, DOCKER_DOWN);
  assert.equal(existsSync(marker), false, 'not started');
});

test('DP-4: a hung line with no docker client is still cut at its clock, retried, and verify-timeout — the engine\'s state alone ends nothing', async () => {
  const dir = shortDir();
  const summary = await verifyPhase('- `sleep 30`', { cwd: dir, timeoutMs: 400, dockerProbe: async () => DOWN, dockerSampleMs: 100 });
  assert.equal(summary.ran.length, 2, 'cut, then retried');
  assert.ok(summary.ran.every((row) => row.timedOut === true && !row.environment), JSON.stringify(summary.ran.map((row) => [row.timedOut, row.environment])));
  assert.deepEqual(summary.timedOut, ['sleep 30']);
});

/* ------------------------------------------------------------------ *
 * DP-5 — what a baseline could not run reaches the session
 * ------------------------------------------------------------------ */

test('DP-5: the baseline note and the boot block name a line that could not run, and say it is no baseline', () => {
  const baseline = {
    at: '2026-12-12T09:00:00.000Z', tree: 'a'.repeat(40), head: 'b'.repeat(40), concurrent: true,
    commands: [
      { command: 'task verify:local', ok: false, code: 201, from: 'measured' as const, environment: DOCKER_DOWN },
      { command: 'npm test', ok: true, code: 0, from: 'measured' as const },
    ],
  };
  const note = frameBaselineNote(baseline, '[[baseline:x]]');
  assert.match(note, /could not run there at all/);
  assert.match(note, /no baseline/);
  const block = baselineBootBlock(baseline) ?? '';
  assert.match(block, /`task verify:local`: the Docker engine does not answer/);
  assert.match(block, /no baseline/);
  assert.equal(baselineBootBlock({ commands: [baseline.commands[1]!] }), null, 'nothing to say when every line could run');
});

function superproject(): { root: string; scripts: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-dp5-')));
  TRASH.push(root);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done\nsub/\n');
  // A superproject whose export git refuses — since steady-console phase 19
  // (#524) a superproject IS exported, with each submodule its lines enter, so
  // this one's (every one, for a line at the root naming none) cannot be
  // checked out: its baseline is measured in place, before boarding.
  writeFileSync(join(root, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n');
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'sub', '.git'), `gitdir: ${join(root, 'no-such-git-dir')}\n`);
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

test('DP-5: a baseline measured before boarding puts the lines it could not run in the boot prompt', async () => {
  const h = superproject();
  const prompts: string[] = [];
  const LINE = 'task verify:local';
  const down: VerifySummary = {
    ok: false, reason: 'down', notRun: [], unproven: [{ command: LINE, why: DOCKER_DOWN }],
    ran: [{ command: LINE, ok: false, code: 1, ms: 0, output: 'not run: the Docker engine did not answer its probe', environment: DOCKER_DOWN }],
  };
  const runner = new Runner({
    scriptsDir: h.scripts,
    verifyBaseline: () => true,
    spawn: async (req: { prompt?: string }) => {
      prompts.push(req.prompt ?? '');
      writeFileSync(join(h.root, '.done'), '');
      return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
    },
    verify: async (_text: string, _opts: VerifyOptions) => down,
    verificationText: () => `\`${LINE}\``,
  } as never);
  const state: RunState = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  assert.equal(state.phases['1'].baseline?.concurrent ?? false, false, 'measured in place, before boarding');
  assert.match(prompts[0] ?? '', /could not run on the base tree/);
  assert.match(prompts[0] ?? '', /`task verify:local`: the Docker engine does not answer/);
});

test('DP-2: in a run, the probe is journalled `phase.verify-probe` and a ledgered Docker-backed line is never started', async () => {
  const h = superproject();
  const marker = join(h.root, 'started');
  const LINE = 'bash local.sh';
  writeFileSync(join(h.root, 'local.sh'), `#!/bin/bash\ntouch "${marker}"\n`, { mode: 0o755 });
  appendLedger(verificationsFile(h.root, 'demo'), [{
    type: 'verification', slug: 'demo', phase: 9, run: 'earlier', at: '2026-12-11T09:00:00.000Z', kind: 'verify',
    command: foldCommand(LINE), code: 124, ms: 600_000, ok: false, environment: DOCKER_DOWN,
  } as LedgerRow]);
  const host = process.env.DOCKER_HOST;
  process.env.DOCKER_HOST = `unix://${join(h.root, 'no-engine.sock')}`;
  try {
    const runner = new Runner({
      scriptsDir: h.scripts,
      spawn: async () => {
        writeFileSync(join(h.root, '.done'), '');
        return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
      },
      verificationText: () => `\`${LINE}\``,
    } as never);
    const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
    await runner.wait();
    const file = journalFile(h.root, state.slug, state.id);
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string; data: Record<string, unknown> });
    const probes = lines.filter((line) => line.event === 'phase.verify-probe');
    assert.equal(probes.length, 1, 'one probe a pass');
    assert.equal(probes[0]!.data.service, 'docker');
    assert.equal(probes[0]!.data.ok, false);
    assert.equal(typeof probes[0]!.data.ms, 'number');
    assert.equal(existsSync(marker), false, 'the Docker-backed line was never started');
    assert.deepEqual(state.phases['1'].verification?.unproven?.map((row) => row.why), [DOCKER_DOWN]);
    assert.equal(state.phases['1'].status, 'done', 'unproven, never red');
  } finally {
    if (host === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = host;
  }
});
