/**
 * A port-bound baseline line never runs beside a live session (steady-console
 * phase 20, #428).
 *
 * Measured on the hub (plan `tf-zod-4-6-6`, phase 1): the session's `pnpm
 * verify:local` failed its e2e lane in 0 s on `:3101 is in use` — held by
 * `next dev -p 3102`, started by the console's BASELINE of the same line in a
 * clean export beside the session. A worktree keeps two checkouts apart; it
 * keeps nothing off a port.
 *
 * PB-1  `portBoundOf`: `marker` (`# port-bound`, with its ports), `history`
 *       (a recent ledger row's `ports`, or a tail naming a port in use),
 *       `e2e-lead` (Playwright, Cypress, an `e2e` script), null otherwise.
 * PB-2  a console run of a line whose child listens on a port records that
 *       port on its ledger row (`LedgerRow.ports`).
 * PB-3  a port-bound line whose last run took a second is measured BEFORE the
 *       boarding (`phase.verify-port-bound {when: 'before-boarding'}`); an
 *       ordinary slow line still runs beside the session; the session's bind
 *       of the port never fails.
 * PB-4  one whose last run took 20 minutes, or that was never measured, never
 *       starts while the session lives: it is deferred, and runs first in the
 *       verdict's pass (`phase.verify-baseline-deferred`), before the verdict's
 *       own lines, which are compared against it.
 * PB-5  a port-bound line waits while another lane of the run with a live
 *       session holds a scope that meets its repository
 *       (`phase.verify-port-wait`), and runs once that lane's session ends.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import { EPHEMERAL_PORT_FLOOR, foldCommand, verifyPhase, type VerifyOptions } from '../server/runner/verify.ts';
import type { RunState, VerifySummary } from '../server/runner/state.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { appendLedger, readLedger, verificationsFile, type LedgerRow } from '../server/runner/verify-ledger.ts';
import { PORT_BOUND_BEFORE_MAX_MS, portBoundOf } from '../server/runner/port-bound.ts';

process.env.PHASE_CONSOLE_LOG = '';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

const A = 'suite › test A';
const sleep = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

/** A ledger row of `command`, an hour old, naming no tree — history, never a reusable run. */
const row = (command: string, fields: Partial<LedgerRow> = {}): LedgerRow => ({
  type: 'verification', slug: 'demo', phase: 9, run: 'r-old', at: new Date(Date.now() - 3_600_000).toISOString(),
  kind: 'verify', command: foldCommand(command), code: 0, ms: 1_000, ok: true, ...fields,
});

test('PB-1: portBoundOf — the marker, the line\'s history, an e2e lead; null for everything else', () => {
  assert.deepEqual(portBoundOf('pnpm verify:local # port-bound', []), { by: 'marker' });
  assert.deepEqual(portBoundOf('pnpm verify:local # port-bound 3100-3106', []),
    { by: 'marker', ports: [3100, 3101, 3102, 3103, 3104, 3105, 3106] });
  assert.deepEqual(portBoundOf('npm run serve:check # heavy # port-bound 8080,8081', []), { by: 'marker', ports: [8080, 8081] });
  assert.equal(portBoundOf('echo "# port-bound"', []), null, 'a quoted marker is no comment');

  const line = 'pnpm verify:local';
  assert.deepEqual(portBoundOf(line, [row(line, { ports: [3102] })]), { by: 'history', ports: [3102] }, 'a run that listened');
  assert.deepEqual(portBoundOf(line, [row(line, { ok: false, code: 1, tail: 'e2e-hermetic: :3101 is in use - the e2e lanes boot their own dev servers' })]),
    { by: 'history', ports: [3101] }, 'a red naming a port in use');
  assert.deepEqual(portBoundOf(line, [row(line, { ok: false, code: 1, tail: 'Error: listen EADDRINUSE' })]), { by: 'history' },
    'EADDRINUSE with no port named');
  assert.deepEqual(portBoundOf(line, [row(line, { ok: false, code: 1, environment: 'port 5173 is already in use by 4242 vite' })]),
    { by: 'history', ports: [5173] }, 'an environment naming one');
  const old = Array.from({ length: 10 }, () => row(line));
  assert.equal(portBoundOf(line, [row(line, { ports: [3102] }), ...old]), null, 'only its last ten runs count');
  assert.equal(portBoundOf(line, [row('pnpm other', { ports: [3102] })]), null, 'only its own runs');

  for (const lead of ['npx playwright test', 'cypress run', 'pnpm e2e', 'npm --prefix viewer run test:e2e:dist', 'pnpm exec playwright test --project=chromium', 'cd web && yarn run e2e:ci']) {
    assert.deepEqual(portBoundOf(lead, []), { by: 'e2e-lead' }, lead);
  }
  for (const plain of ['npm test', 'bash tests/run-tests.sh', 'npm --prefix viewer run typecheck:server', 'node --test test/e2e-words.test.ts']) {
    assert.equal(portBoundOf(plain, []), null, plain);
  }
  assert.equal(PORT_BOUND_BEFORE_MAX_MS, 5 * 60_000);
});

/** A free FIXED port — below the kernel's `listen(0)` range, which a line's sample leaves out (`EPHEMERAL_PORT_FLOOR`). */
async function fixedPort(): Promise<number> {
  for (let tries = 0; tries < 50; tries += 1) {
    const port = 20_000 + Math.floor(Math.random() * (EPHEMERAL_PORT_FLOOR - 20_000));
    const server = createServer();
    const bound = await new Promise<boolean>((done) => {
      server.once('error', () => done(false));
      server.listen(port, '127.0.0.1', () => done(true));
    });
    if (bound) {
      await new Promise((done) => { server.close(done); });
      return port;
    }
  }
  throw new Error('no free fixed port');
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => { server.close(done); });
  return port;
}

/** `node listen.js <port> <holdMs> [red]` — binds the port, holds it, then exits (1 and a failure, when red). */
const LISTEN_JS = `const [port, hold, mode] = process.argv.slice(2);
const server = require('net').createServer();
server.on('error', function (error) { console.log('listen failed: ' + error.code + ' :' + port); process.exit(3); });
server.listen(Number(port), '127.0.0.1', function () {
  setTimeout(function () {
    server.close();
    if (mode === 'red') { console.log('not ok 1 - ${A}'); process.exit(1); }
    process.exit(0);
  }, Number(hold));
});
`;

function harness(phases: number[] = [1]): { root: string; scriptsDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'pc-pb-'));
  TRASH.push(root);
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, 'listen.js'), LISTEN_JS);
  writeFileSync(join(root, 'slow.js'), 'setTimeout(function () { process.exit(0); }, Number(process.argv[2]));\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done-*\n');
  const list = phases.join(' ');
  writeFileSync(join(scriptsDir, 'phase-graph.sh'), `#!/bin/bash
S="${root}"
case "$2" in
  --memory-block)
    done=""; ready=""
    for p in ${list}; do if [ -f "$S/.done-$p" ]; then done="$done,$p"; else ready="$ready,$p"; fi; done
    echo "done: \${done#,}"; echo "ready: \${ready#,}"; echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { root, scriptsDir };
}

type Row = { event: string; phase?: number; data: Record<string, unknown> };
function journal(root: string, state: RunState): Row[] {
  const file = journalFile(root, state.slug, state.id);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Row);
}

const success = (sessionId: string) => ({
  signal: { subtype: 'success' as const, code: 0, text: 'done' },
  sessionId, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
});

type Step = { at: number; what: 'start' | 'spawn' | 'end'; purpose: string; command: string; ok?: boolean };

/** The real `verifyPhase`, its every line's announcement, spawn (past its gate) and end written down. */
function timedVerify(steps: Step[]) {
  return (text: string, opts: VerifyOptions): Promise<VerifySummary> => verifyPhase(text, {
    ...opts,
    onStart: (command, index, total) => {
      steps.push({ at: Date.now(), what: 'start', purpose: opts.purpose ?? 'verify', command: foldCommand(command) });
      opts.onStart?.(command, index, total);
    },
    onChild: (pid, command, stage) => {
      if (stage === 'verify') steps.push({ at: Date.now(), what: 'spawn', purpose: opts.purpose ?? 'verify', command: foldCommand(command) });
      opts.onChild?.(pid, command, stage);
    },
    onDone: (result, index, total) => {
      steps.push({ at: Date.now(), what: 'end', purpose: opts.purpose ?? 'verify', command: foldCommand(result.command), ok: result.ok });
      opts.onDone?.(result, index, total);
    },
  });
}

/** A session that binds `port` for its whole life, and says whether the bind held. */
function portSession(root: string, port: number, holdMs: number, seen: { bound?: boolean; error?: string; start?: number; end?: number; notes: string[] }) {
  return async (req: { onHandle?: (handle: unknown) => void }) => {
    seen.start = Date.now();
    req.onHandle?.({ pid: undefined, open: () => true, send: (text: string) => { seen.notes.push(text); return true; }, setFrozen: () => {} });
    const server: Server = createServer();
    try {
      // A beat after it spawns, as a dev server boots: a baseline line started beside it binds first (#428).
      await sleep(150);
      await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
      seen.bound = true;
      await sleep(holdMs);
    } catch (error) {
      seen.bound = false;
      seen.error = String(error);
    } finally {
      await new Promise((done) => { server.close(done); });
    }
    seen.end = Date.now();
    writeFileSync(join(root, '.done-1'), '');
    return success('sid-pb');
  };
}

test('PB-2: a console run of a line whose child listens on a port records that port on its ledger row', async () => {
  const h = harness();
  const port = await fixedPort();
  const line = `node listen.js ${port} 2500`;
  const runner = new Runner({
    scriptsDir: h.scriptsDir,
    spawn: async () => { writeFileSync(join(h.root, '.done-1'), ''); return success('sid-pb2'); },
    verificationText: () => `- \`${line}\``,
  } as never);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  assert.equal(state.phases['1']!.status, 'done', state.phases['1']!.note ?? '');
  const rows = readLedger(verificationsFile(h.root, 'demo'), 'demo').filter((entry) => entry.command === foldCommand(line));
  assert.equal(rows.length, 1, 'the verdict ledgered its run');
  assert.deepEqual(rows[0]!.ports, [port], 'the port its child listened on');
  assert.deepEqual(portBoundOf(line, rows), { by: 'history', ports: [port] }, 'and the next baseline reads it port-bound');
  // A port the kernel picked (a test server's `listen(0)`) is no history: it collides with nothing.
  const ephemeral = await freePort();
  assert.ok(ephemeral >= EPHEMERAL_PORT_FLOOR, `the kernel's pick is ${ephemeral}`);
  const other = `node listen.js ${ephemeral} 2500`;
  const sampled = await verifyPhase(`- \`${other}\``, { cwd: h.root });
  assert.equal(sampled.ran[0]?.ok, true);
  assert.equal(sampled.ran[0]?.ports, undefined, 'a line that listened only on a kernel-picked port records none');
});

/** One phase, a port-bound red line binding `port` and an ordinary slow line; its session binds `port` for its life. */
async function boardBeside(history: 'cheap' | 'long' | 'never') {
  const h = harness();
  const port = await freePort();
  const PORT_LINE = `node listen.js ${port} 300 red # port-bound ${port}`;
  const SLOW_LINE = 'node slow.js 1500';
  if (history !== 'never') {
    appendLedger(verificationsFile(h.root, 'demo'), [row(PORT_LINE, { ms: history === 'cheap' ? 1_000 : 20 * 60_000 })]);
  }
  const steps: Step[] = [];
  const seen: { bound?: boolean; error?: string; start?: number; end?: number; notes: string[] } = { notes: [] };
  const runner = new Runner({
    scriptsDir: h.scriptsDir,
    verifyBaseline: () => true,
    // The session outlives the ordinary slow line, so the baseline's note reaches it.
    spawn: portSession(h.root, port, 2_500, seen),
    verify: timedVerify(steps),
    verificationText: () => `- \`${PORT_LINE}\`\n- \`${SLOW_LINE}\``,
  } as never);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();
  const step = (purpose: string, command: string, what: Step['what']) =>
    steps.find((entry) => entry.purpose === purpose && entry.command === foldCommand(command) && entry.what === what);
  return { h, state, steps, seen, step, PORT_LINE: foldCommand(PORT_LINE), SLOW_LINE, port };
}

test('PB-3: a cheap port-bound line is measured BEFORE the boarding; an ordinary slow line still runs beside the session', async () => {
  const { h, state, seen, step, PORT_LINE, SLOW_LINE, port } = await boardBeside('cheap');
  assert.equal(seen.bound, true, `the session's bind of ${port} held: ${seen.error ?? ''}`);
  const ended = step('baseline', PORT_LINE, 'end');
  assert.ok(ended && ended.at <= seen.start!, 'the port-bound line ran and ended before the session spawned');
  const slowEnd = step('baseline', SLOW_LINE, 'end');
  assert.ok(slowEnd && slowEnd.at > seen.start!, 'the ordinary slow line ran beside the session, which spawned before it ended');
  const rows = journal(h.root, state);
  const bound = rows.find((entry) => entry.event === 'phase.verify-port-bound');
  assert.deepEqual({ when: bound?.data.when, by: bound?.data.by, ports: bound?.data.ports }, { when: 'before-boarding', by: 'marker', ports: [port] });
  const baseline = rows.find((entry) => entry.event === 'phase.verify-baseline');
  assert.deepEqual(baseline?.data.portBound, [{ command: PORT_LINE, by: 'marker', ports: [port], when: 'before-boarding' }], 'the baseline names it');
  assert.equal(baseline?.data.deferred, undefined);
  assert.equal(seen.notes.length, 1, 'the session was told');
  assert.match(seen.notes[0]!, /bind machine ports[\s\S]*measured BEFORE you boarded/, 'and the note names the port-bound line');
  const record = state.phases['1']!;
  assert.equal(record.status, 'done', `its red was there first: ${record.note ?? ''}`);
  assert.equal(record.verification?.inherited?.length, 1, 'the verdict compared against it');
});

for (const history of ['long', 'never'] as const) {
  test(`PB-4: a port-bound line that ${history === 'long' ? 'took 20 minutes' : 'was never measured'} never runs beside the session — it runs first in the verdict's pass`, async () => {
    const { h, state, steps, seen, step, PORT_LINE, SLOW_LINE, port } = await boardBeside(history);
    assert.equal(seen.bound, true, `the session's bind of ${port} held: ${seen.error ?? ''}`);
    const started = step('baseline', PORT_LINE, 'spawn');
    assert.ok(started, `the deferred line was measured: ${JSON.stringify(steps)}`);
    assert.ok(started!.at >= seen.end!, 'it never started while the session lived');
    const firstVerdict = steps.find((entry) => entry.purpose === 'verify' && entry.what === 'start');
    assert.ok(firstVerdict && step('baseline', PORT_LINE, 'end')!.at <= firstVerdict.at, 'it ran before the verdict\'s own lines');
    assert.ok(step('baseline', SLOW_LINE, 'end')!.at > seen.start!, 'the ordinary slow line still ran beside the session');
    const rows = journal(h.root, state);
    const bound = rows.find((entry) => entry.event === 'phase.verify-port-bound');
    assert.equal(bound?.data.when, 'deferred');
    const baseline = rows.find((entry) => entry.event === 'phase.verify-baseline');
    assert.deepEqual(baseline?.data.deferred, [{ command: PORT_LINE, why: 'port-bound' }], 'the baseline names the deferred line');
    assert.match(seen.notes[0] ?? '', /DEFERRED/, 'and so does the note');
    const deferred = rows.findIndex((entry) => entry.event === 'phase.verify-baseline-deferred');
    const verdict = rows.findIndex((entry) => entry.event === 'phase.verify');
    assert.ok(deferred >= 0 && deferred < verdict, 'phase.verify-baseline-deferred, then the verdict');
    assert.deepEqual(rows[deferred]!.data.red, [PORT_LINE]);
    const record = state.phases['1']!;
    const line = record.baseline?.commands.find((entry) => entry.command === PORT_LINE);
    assert.equal(line?.from, 'measured', 'written into the baseline');
    assert.equal(line?.portBound?.by, 'marker');
    assert.equal(record.status, 'done', `compared against it, the red is inherited: ${record.note ?? ''}`);
    assert.equal(record.verification?.inherited?.length, 1);
  });
}

test('PB-5: a port-bound line waits while another live lane of the run holds its repository, and runs once that session ends', async () => {
  const h = harness([1, 2]);
  const port = await freePort();
  const PORT_LINE = `node listen.js ${port} 200 # port-bound ${port}`;
  const steps: Step[] = [];
  let runner!: Runner;
  const ends: Record<number, number> = {};
  const waited = async () => {
    for (let i = 0; i < 500; i += 1) {
      const state = runner.current();
      if (state && journal(h.root, state).some((entry) => entry.event === 'phase.verify-port-wait')) return true;
      await sleep(20);
    }
    return false;
  };
  runner = new Runner({
    scriptsDir: h.scriptsDir,
    verifyBaseline: () => true,
    portWaitPollMs: 50,
    phaseScope: (_slug: string, phase: number) => [phase === 1 ? 'web' : 'api'],
    spawn: async (req: { prompt: string }) => {
      const phase = Number(/BOOT phase (\d+)/.exec(req.prompt)?.[1] ?? 0);
      if (phase === 2) {
        // A long session in the same repository: it lives until phase 1's line has waited for it.
        assert.ok(await waited(), 'phase 1\'s port-bound line waited behind this session');
        await sleep(200);
      }
      ends[phase] = Date.now();
      writeFileSync(join(h.root, `.done-${phase}`), '');
      return success(`sid-pb5-${phase}`);
    },
    verify: timedVerify(steps),
    // Phase 1's line binds a port and was never measured: deferred to its verdict.
    verificationText: (_slug: string, phase: number) => (phase === 1 ? `- \`${PORT_LINE}\`` : ''),
    allowUnverifiedPhases: () => true,
  } as never);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going', maxParallel: 2 } as never);
  await runner.wait();
  const rows = journal(h.root, state);
  const wait = rows.find((entry) => entry.event === 'phase.verify-port-wait');
  assert.ok(wait, `journalled: ${rows.map((entry) => entry.event).join(', ')}`);
  assert.equal(wait!.phase, 1);
  assert.deepEqual(wait!.data.behind, [2], 'behind phase 2, whose live session holds the repository');
  assert.equal(wait!.data.command, foldCommand(PORT_LINE));
  const ran = steps.find((entry) => entry.purpose === 'baseline' && entry.command === foldCommand(PORT_LINE) && entry.what === 'spawn');
  assert.ok(ran && ends[2] && ran.at >= ends[2], 'it ran once that session had ended');
  assert.equal(state.phases['1']!.status, 'done', state.phases['1']!.note ?? '');
  assert.equal(state.phases['2']!.status, 'done', state.phases['2']!.note ?? '');
});
