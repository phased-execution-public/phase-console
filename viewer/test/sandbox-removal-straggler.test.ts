/**
 * A console's sandbox is removed even while something that console started is
 * still writing into it.
 *
 * A console builds its plugin tree at boot in a child process, never awaited
 * (`server/plugin-tree.ts`): a burst of some hundred files into
 * `<state>/plugin/<rev>.tmp-<pid>/`, then a rename into place. A test that is
 * over within a second of the boot kills its console and removes the sandbox
 * while that child is in the middle of the burst — and the child, which the
 * kill does not reach, recreates every directory the removal has just emptied.
 *
 * The removal was `rmSync(dir, { maxRetries: 5, retryDelay: 50 })`, written as
 * 750 ms of patience (#318). On the node this suite runs under the pause
 * between two tries is counted in whole seconds, so 50 ms is none: six tries
 * back to back, 40 ms in all, and `ENOTEMPTY` on a test whose every assertion
 * had passed. `zero-touch-e2e.test.ts`'s first test, the shortest in the
 * suite, lost that race in two release gates running.
 *
 * So the sandbox waits for real, on its own clock, and says so here: a writer
 * of the builder's shape that is still at it when the removal starts is waited
 * out, and a writer that never stops is still an error, after a bound.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const { removeSandbox, sandbox } = await import('./spawn-console.ts');

/**
 * What the builder does: nested files under a staging directory, each write
 * recreating whatever is missing above it, and the rename at the end. One
 * process, no pause — a removal's whole walk fits between two of its writes
 * only by luck.
 *
 * It writes until it is told to stop — a `stop` file in its control
 * directory, beside the tree it writes and never inside it — or, for a
 * straggler that finishes by itself, for `forMs`; and every `CHECK_EVERY`
 * writes it says how far it has got (`progress`), so the test knows the
 * writer is writing rather than guessing it from a pause (#665: the writer ran
 * a fixed window from its own boot, and the removal began 30 ms after its
 * first directory — on a loaded machine a starved writer's first dozen files,
 * which one walk took whole, and the removal "won" against a writer that had
 * not stopped).
 *
 * One backstop, never a premise: `BACKSTOP_MS` after it sees the test's
 * `removing` file it stops anyway, so a removal that ignored its bound ends in
 * a red test instead of a suite that never ends.
 */
const WRITER = `
const { existsSync, mkdirSync, writeFileSync, renameSync } = require('node:fs');
const { dirname, join } = require('node:path');
const [base, control, forMs, checkEvery, backstopMs] = process.argv.slice(2);
const staging = join(base, 'plugin', 'tree.tmp-' + process.pid);
const until = forMs === 'until-stopped' ? Infinity : Date.now() + Number(forMs);
let removalSeen = 0;
let n = 0;
for (;;) {
  const at = join(staging, 'scripts', 'd' + (n % 7), 'f' + (n++ % 400));
  try { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, 'x'); } catch { /* the walk took it; write the next */ }
  if (n % Number(checkEvery) !== 0) continue;
  writeFileSync(join(control, 'progress'), String(n));
  if (Date.now() >= until || existsSync(join(control, 'stop'))) break;
  if (!removalSeen && existsSync(join(control, 'removing'))) removalSeen = Date.now();
  if (removalSeen && Date.now() - removalSeen > Number(backstopMs)) break;
}
try { renameSync(staging, join(base, 'plugin', 'tree')); } catch { /* removed under it */ }
`;

/** How often, in writes, the writer reads its signals and says its count. */
const CHECK_EVERY = 64;
/**
 * How far into its burst the writer is before a removal starts: some hundred
 * files, as the builder's tree is — so the first walk is a walk, not a dozen
 * files taken between two writes.
 */
const WELL_INTO = 1_000;
/** Past this, after the removal began, the writer stops on its own: the `< 2_500` assertion below, as a backstop. */
const BACKSTOP_MS = 2_500;

const until = async (ok: () => boolean, what: () => string, child?: ChildProcess) => {
  const giveUp = Date.now() + 10_000;
  while (!ok()) {
    if (Date.now() > giveUp) { child?.kill('SIGKILL'); assert.fail(what()); }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
};

/**
 * Start the writer under `base` and answer once it is well into its burst, as
 * the builder is when a short test ends — known from the writer's own count,
 * never from a pause — or, for one told to stop by itself, has stopped.
 */
async function writing(base: string, forMs: number | 'until-stopped') {
  const control = mkdtempSync(join(tmpdir(), 'phase-console-straggler-control-'));
  const script = join(control, 'writer.cjs');
  writeFileSync(script, WRITER);
  const child = spawn(process.execPath, [script, base, control, String(forMs), String(CHECK_EVERY), String(BACKSTOP_MS)], { stdio: 'ignore' });
  let exited = false;
  const ended = new Promise<void>((resolve) => { child.once('exit', () => { exited = true; resolve(); }); });
  const progress = (): number => {
    try { return Number(readFileSync(join(control, 'progress'), 'utf8')) || 0; } catch { return 0; }
  };
  await until(() => progress() >= WELL_INTO || (exited && forMs !== 'until-stopped'), () => `the writer never got into its burst (${progress()} files)`, child);
  return {
    progress,
    /** Said just before the removal starts — what the writer's backstop counts from. */
    removing: () => writeFileSync(join(control, 'removing'), ''),
    /** Answer once it has written past `before` — it outlasted whatever ran meanwhile. */
    stillWriting: (before: number) => until(
      () => progress() > before,
      () => `the writer stopped while the removal ran — it was to outlast it (${before} → ${progress()})`,
    ),
    stop: async () => {
      writeFileSync(join(control, 'stop'), '');
      const killed = setTimeout(() => child.kill('SIGKILL'), 10_000);
      await ended;
      clearTimeout(killed);
      rmSync(control, { recursive: true, force: true });
    },
  };
}

test('a sandbox is removed while a child its console started is still writing into it', async () => {
  const box = sandbox('straggler');
  const dir = dirname(box.stateHome);
  const writer = await writing(join(box.stateHome, 'phase-console'), 600);
  try {
    assert.doesNotThrow(() => box.cleanup(), 'a write that lands as the walk passes is waited out — never a red test');
  } finally {
    await writer.stop();
    // Whatever a write recreated after the removal's last pass.
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the wait is bounded: a writer that outlasts it is still the removal\'s own error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phase-console-straggler-'));
  const base = join(dir, 'state', 'phase-console');
  mkdirSync(base, { recursive: true });
  // Driven by a signal file, never a window from its boot: it is writing when
  // the removal starts, and it is still writing when the removal gives up.
  const writer = await writing(base, 'until-stopped');
  try {
    const before = writer.progress();
    writer.removing();
    const started = Date.now();
    assert.throws(() => removeSandbox(dir, 200), { code: 'ENOTEMPTY' });
    const waited = Date.now() - started;
    assert.ok(waited >= 200, `it waited its bound before giving up (${waited} ms)`);
    assert.ok(waited < 2_500, `and gave up at the bound, not when the writer stopped (${waited} ms)`);
    await writer.stillWriting(before);
  } finally {
    await writer.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
