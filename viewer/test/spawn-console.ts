/**
 * Spawning a real console, without spending the operator's own machine to do it.
 *
 * Four test files boot `server/index.ts` for real, because a console is the only
 * honest way to test static serving, access rules, the terminal socket and
 * shutdown. Each of them used to spawn it bare — inheriting the environment,
 * which means:
 *
 *   - the console read and wrote `~/.config/phase-console/config.json`, the
 *     operator's actual preferences, remembered roots and notification switches;
 *   - with no `--root`, it opened whatever plan library that config remembered —
 *     on a working machine, the operator's real one — and started a file watcher,
 *     a scheduler and a runner against it.
 *
 * A test suite that boots live machinery against real work is one accident away
 * from writing to it, and a stray phase lock in a real handoff folder blocks
 * real sessions on plans that have nothing to do with the test. (One did: a
 * `test…/test` claim, found in a real `.locks/` directory and blamed
 * on "a test run".)
 *
 * So every spawned console gets its own `XDG_CONFIG_HOME` — the whole of what a
 * console persists — and, when it needs a plan library at all, a throwaway one.
 * `--root` stays opt-in on purpose: a console started without it opens nothing,
 * which is the state several of these tests are specifically about, and handing
 * one a library by default would quietly delete that case.
 * `test/state-isolation.test.ts` keeps both rules honest.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sweepBrokers } from './broker-sweep.ts';

/**
 * The machine load a console under test reads: held still, as the e2e fixture
 * holds its own (`steady-load.mjs`, loaded first through NODE_OPTIONS). On a
 * busy machine the load guard holds every new admission (control-tower phase
 * 100), so a spawned console asked to run a phase never boarded it.
 */
const STEADY_LOAD = `--import=${new URL('../e2e/fixture/steady-load.mjs', import.meta.url).href}`;

export type ConsoleSandbox = {
  /** `XDG_CONFIG_HOME` — preferences, remembered roots, notification switches. */
  configHome: string;
  /**
   * `XDG_STATE_HOME` — and the one that actually reaches people. The console's
   * state directory holds `push/subscriptions.json`, the operator's real
   * subscribed browsers and phones, so a spawned console that inherits it can
   * and does deliver push notifications to them. A shutdown test's console
   * announcing its own shutdown is not a test artefact once it lands on
   * someone's phone. It also holds the notification inbox, approvals and every
   * run journal.
   */
  stateHome: string;
  /** A throwaway plan library, so the console never opens a real one. */
  root: string;
  env: NodeJS.ProcessEnv;
  cleanup(): void;
};

/**
 * A temporary home and a one-plan library for a console under test.
 *
 * The plan is minimal but real: a console pointed at an empty directory reports
 * "not a plan library" and half its routes answer 404, which is not the console
 * any of these tests mean to be testing.
 */
export function sandbox(label = 'console'): ConsoleSandbox {
  const dir = mkdtempSync(join(tmpdir(), `phase-console-${label}-`));
  const configHome = join(dir, 'config');
  const stateHome = join(dir, 'state');
  const root = join(dir, 'root');
  mkdirSync(configHome, { recursive: true });
  mkdirSync(stateHome, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), DEMO_PLAN);

  return {
    configHome,
    stateHome,
    root,
    // A console a test starts never updates the repository it runs from, and
    // reads a quiet machine (see state-sandbox.ts) — restated here, where the
    // environment is handed over.
    env: {
      ...process.env,
      XDG_CONFIG_HOME: configHome,
      XDG_STATE_HOME: stateHome,
      PHASE_CONSOLE_SELF_UPDATE: '0',
      // …and never writes the login keychain (#200's belt). A node test's
      // console would inherit the marker from state-sandbox.ts; the browser
      // tour's fixture imports no sandbox, so the marker is handed over here.
      PHASE_CONSOLE_KEYCHAIN: '0',
      // …and builds no plugin tree (#550): the builder's child outlives the
      // test's kill and recreates the sandbox after its removal won. No
      // spawned-console test is about the tree — plugin-tree.test.ts calls
      // `ensurePluginTree` itself.
      PHASE_CONSOLE_PLUGIN_TREE: '0',
      NODE_OPTIONS: [process.env.NODE_OPTIONS, STEADY_LOAD].filter(Boolean).join(' '),
      // …and never a launching session's account config, whose installed
      // plugins the Skills page would list (measured-console phase 35).
      CLAUDE_CONFIG_DIR: undefined,
      CLAUDE_CODE_PLUGIN_SEED_DIR: undefined,
    },
    cleanup: () => {
      // A console under test is KILLED, not shut down, and since Phase 7 its
      // ptys belong to a broker that survives exactly that. Right in
      // production, a leaked login shell here — the broker never retires while
      // it holds one, so nothing would ever end it. Swept before the directory
      // goes, because the pid file is inside it.
      try { sweepBrokers(dir); } catch { /* a leftover broker is not a test failure */ }
      // A straggling write — a grandchild the console started, finishing as
      // the walk passes it — is waited out rather than failing a green test
      // with ENOTEMPTY (#318). `endConsoles` below is what keeps the consoles
      // themselves from being that writer.
      removeSandbox(dir);
    },
  };
}

/** How long a sandbox's removal waits for a straggling writer to finish. */
const REMOVAL_PATIENCE_MS = 10_000;
/** The pause between two tries. */
const REMOVAL_PAUSE_MS = 50;
/** What a writer that is still at it makes of a removal — and nothing else is retried. */
const STILL_WRITTEN = new Set(['ENOTEMPTY', 'EBUSY', 'EPERM']);

/**
 * Remove a sandbox directory, waiting out whatever is still writing into it.
 *
 * The straggler that matters is the plugin tree every console builds at boot,
 * in a child process the test's kill does not reach (`server/plugin-tree.ts`):
 * a test that ends inside that burst removes directories the child recreates
 * as fast as they go. `rmSync`'s own `maxRetries`/`retryDelay` were the wait
 * until they turned out not to be one — on the node this suite runs under the
 * pause is counted in whole seconds, so `retryDelay: 50` was six tries back to
 * back, 40 ms in all, and the suite's shortest console test failed its
 * teardown in two release gates running. The pause here is this function's
 * own, on a clock (`Atomics.wait`: teardown is synchronous by design, like
 * `sweepBrokers`).
 *
 * Bounded: a writer that never stops is a leak a test should hear about, so
 * past `patienceMs` the removal's own error is thrown, unchanged.
 * `test/sandbox-removal-straggler.test.ts` holds both halves.
 */
export function removeSandbox(dir: string, patienceMs = REMOVAL_PATIENCE_MS): void {
  const nap = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + patienceMs;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!STILL_WRITTEN.has(code) || Date.now() >= deadline) throw error;
      Atomics.wait(nap, 0, 0, REMOVAL_PAUSE_MS);
    }
  }
}

/**
 * A port for a console under test: one the OS hands out (`listen(0)`), never a
 * port in the range a console derives from its root — the range every console
 * on the operator's machine is running in. A test that let its console derive
 * one could be handed a port a live console holds, and read that console
 * (#648: a scratch console's `/api/state` answered with `~/work/pe-hub`).
 */
export function freePort(): Promise<number> {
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

/** Whether anything accepts a connection on 127.0.0.1:<port> — asked from a child, so the answer is synchronous. */
const ANSWERS = `
const socket = require('node:net').connect({ host: '127.0.0.1', port: Number(process.argv[1]) });
socket.setTimeout(2000);
socket.once('connect', () => process.exit(0));
socket.once('timeout', () => process.exit(2));
socket.once('error', () => process.exit(1));
`;
export function portAnswers(port: number): boolean {
  return spawnSync(process.execPath, ['-e', ANSWERS, String(port)], { stdio: 'ignore', timeout: 10_000 }).status === 0;
}

/** How long a holder a test has just killed is given to let its port go. */
const HELD_PORT_GRACE_MS = 3_000;

/** Children spawned `detached: true` — the ones `endConsoles` kills by their process group. */
const detachedChildren = new WeakSet<ChildProcess>();

/**
 * Refuse a port something already answers on (#648). A console told to take it
 * loses the bind, and the test that then asks the port reads whoever holds it —
 * on the operator's machine, a live console. A holder the test itself has just
 * killed is given `HELD_PORT_GRACE_MS` to go; a port still answering after that
 * is the test's error, named, before anything is spawned.
 */
function refuseHeldPort(port: number): void {
  const nap = new Int32Array(new SharedArrayBuffer(4));
  const giveUp = Date.now() + HELD_PORT_GRACE_MS;
  while (portAnswers(port)) {
    if (Date.now() >= giveUp) {
      throw new Error(
        `spawnConsole: something already answers on 127.0.0.1:${port} — a console started there would lose the bind, ` +
        'and the test would read whoever holds the port (#648). Take one from freePort(), or pass portHeld: true when ' +
        'the collision is what the test is about.',
      );
    }
    Atomics.wait(nap, 0, 0, 100);
  }
}

/**
 * Spawn `server/index.ts` inside a sandbox. `args` is whatever the test is
 * actually about; pass `withRoot` when it needs a plan library open, and the
 * sandbox's throwaway one is used — never `--root` by hand. A port something
 * already answers on is refused before the spawn (`refuseHeldPort`).
 */
export function spawnConsole(
  viewerDir: string,
  port: number,
  args: string[] = [],
  opts: {
    env?: NodeJS.ProcessEnv;
    sandbox?: ConsoleSandbox;
    withRoot?: boolean;
    /**
     * `'pipe'` when the test is about what the console SAYS — the port-collision
     * message is the one whose whole content is the behaviour under test, and
     * `'ignore'` would throw it away. Everything else stays silent by default:
     * a suite that prints every console's startup banner is unreadable.
     */
    stdio?: 'ignore' | 'pipe';
    /**
     * The script node runs — this tree's `server/index.ts` unless a test is
     * about another build of it: the Pro package's bundled `server/index.js`, or
     * the `phase-console` bin an install put on PATH (control-tower phase 68).
     * Same sandbox, same arguments, whichever it is.
     */
    entry?: string;
    /**
     * Give the child its OWN process group (pgid = its own pid) rather than
     * inheriting this one's. Pass this when `entry` is a shim that may fork a
     * server of its own (the `phase-console` bin does, at the end of
     * `bin/phase-console.mjs`): a bare `child.kill('SIGKILL')` on a
     * non-detached shim only ever reaches the shim itself, and the server it
     * forked survives it as an orphan (#155) — `stopConsole` below is the
     * teardown that goes with this flag.
     */
    detached?: boolean;
    /**
     * The port is MEANT to be held — by a console this test started — because
     * the refused duplicate is what the test is about. Every other spawn is
     * refused a port that answers.
     */
    portHeld?: boolean;
  } = {},
): { child: ChildProcess; box: ConsoleSandbox } {
  if (!opts.portHeld) refuseHeldPort(port);
  const box = opts.sandbox ?? sandbox();
  const child = spawn(process.execPath, [
    opts.entry ?? join(viewerDir, 'server', 'index.ts'),
    '--port', String(port), '--no-open', '--no-log-file',
    ...(opts.withRoot ? ['--root', box.root] : []),
    ...args,
  ], { stdio: opts.stdio ?? 'ignore', env: { ...box.env, ...opts.env }, detached: opts.detached ?? false });
  if (opts.detached) detachedChildren.add(child);
  return { child, box };
}

/**
 * Stop a console spawned with `detached: true` — the process GROUP, TERM
 * then KILL, so a shim that forked a server of its own takes it down too
 * (#155: `child.kill('SIGKILL')` alone only ever reached the shim, whose
 * SIGCONT/SIGTERM/SIGHUP forwarding — the end of `bin/phase-console.mjs` —
 * never runs for a signal it cannot catch, and the server it forked lived on
 * as an orphan). Safe to call on a child that has already exited: signalling
 * a group nobody is left in is not an error here, it is the point.
 */
export async function stopConsole(child: ChildProcess, opts: { graceMs?: number } = {}): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  const alive = (): boolean => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  try { process.kill(-pid, 'SIGTERM'); } catch { /* already gone */ }
  const graceMs = opts.graceMs ?? 2000;
  const deadline = Date.now() + graceMs;
  while (alive() && Date.now() < deadline) {
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
  if (alive()) {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

/**
 * The teardown for consoles that share one sandbox (one-pool phase 30, #318):
 * every console SIGKILLed and its exit AWAITED, then the box removed — in that
 * order, from one hook. Two hooks, one killing the first console and removing
 * the box and a later one killing the second, let the second write into the
 * directory while `rmSync` walked it: ENOTEMPTY on a test that had passed.
 * A child that has already exited is fine; one that will not die is waited for
 * `graceMs` and then left to the cleanup's retries.
 *
 * A child spawned `detached` is killed BY ITS PROCESS GROUP, folding in
 * `stopConsole`'s group kill (#155): a bare SIGKILL on the shim only ever
 * reaches the shim, and the server it forked survives as an orphan. The one
 * teardown for every spawned console (steady-console phase 33, #550).
 */
export async function endConsoles(
  box: ConsoleSandbox, children: ChildProcess[], opts: { graceMs?: number } = {},
): Promise<void> {
  const graceMs = opts.graceMs ?? 5000;
  await Promise.all(children.map((child) => new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    const timer = setTimeout(resolve, graceMs);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try {
      if (detachedChildren.has(child) && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch { clearTimeout(timer); resolve(); }
  })));
  box.cleanup();
}

const DEMO_PLAN = `---
slug: demo
created: 2026-01-01
status: active
phases: 2
handoffs: docs/handoffs/demo/
memory: project_demo
---

# Demo

## Session budget

- **Target model:** \`claude-opus-5\` · **budget:** ~200K phase weight per session.

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|---|---|---|---|---|---|
| 1 | First | — | — | demo | it works |
| 2 | Second | 1 | — | demo | it still works |

## Phases

### Phase 1 — First

- **Size:** S

### Phase 2 — Second

- **Size:** S
`;
