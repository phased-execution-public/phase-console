/**
 * The sandbox a spawned console left (steady-console phase 33, #550).
 *
 * ONE teardown ends every spawned console: `endConsoles` kills the console and
 * everything its process group holds, awaits its exit, sweeps the pty brokers,
 * then removes the sandbox. And a console under test builds no plugin tree
 * (`PHASE_CONSOLE_PLUGIN_TREE=0` in the sandbox's environment), so the late
 * writer that recreated finished sandboxes after a removal never runs. The
 * proof is the directory itself: gone when the teardown returns, and still
 * gone two seconds later — the builder's window, on the code as it was.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname } from 'node:path';

import { VIEWER_DIR } from '../server/config.ts';
import { endConsoles, freePort, sandbox, spawnConsole } from './spawn-console.ts';

/** Whether 127.0.0.1:<port> answers — a poll, never a fixed window. */
function up(port: number, tries = 100): Promise<boolean> {
  return new Promise((resolve) => {
    const ask = (left: number): void => {
      const socket = createConnection({ host: '127.0.0.1', port });
      socket.setTimeout(500);
      const again = (): void => { if (left <= 0) resolve(false); else setTimeout(() => ask(left - 1), 50); };
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', again);
      socket.once('timeout', () => { socket.destroy(); again(); });
    };
    ask(tries);
  });
}

test('a console spawned in a sandbox and ended through endConsoles leaves no directory behind two seconds later', async () => {
  const box = sandbox('teardown');
  const dir = dirname(box.root);
  const port = await freePort();
  const { child } = spawnConsole(VIEWER_DIR, port, [], { sandbox: box, withRoot: true });
  assert.equal(await up(port), true, 'the console came up');
  await endConsoles(box, [child]);
  assert.equal(existsSync(dir), false, 'the one teardown removed the sandbox');
  // Two seconds later — the plugin-tree builder's window, on the code as it
  // was — nothing has come back.
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal(existsSync(dir), false, 'no late writer recreated the sandbox');
});
