/**
 * A line red on a port somebody else holds is the machine's (steady-console
 * phase 18, N-33).
 *
 * Measured across the machine's consoles: a §Verification line that starts a
 * dev server met `EADDRINUSE` on a port another console's run — or a cut line
 * of this one — had left a server listening on, and read red, charged to a
 * phase whose work was fine. Now the red is `environment` when its output
 * names a port in use AND a live listener on that port started before the
 * line did, and the sentence names the port, the holder's pid and command,
 * and whose it is. A listener the line itself started, or none at all, leaves
 * the red standing.
 *
 *  - PH-1 the four owners: a survivor a cut line of this console left, a
 *    session's descendant the reaper recorded, another registered console's
 *    run (plan and run id off its tree), and a process nobody here knows —
 *    each `environment`, each not retried;
 *  - PH-2 the red stands: no listener on the port, or one that started after
 *    the line did;
 *  - PH-3 `portsInUse` reads the words node, vite, Playwright and Next print.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { realProcessTable, setCwdReader, setListenersReader, setProcessTableReader, type ProcessRow } from '../server/pid.ts';
import { forgetSurvivors, noteSurvivor, portsInUse } from '../server/runner/ports.ts';
import { sessionReaper } from '../server/runner/reap.ts';
import { verifyPhase } from '../server/runner/verify.ts';
import { registerInstance } from '../shared/instances.mjs';

const HOLDER = 999_992;
const LINE = '- `bash ./serve-red.sh`';

type Seams = { startedMs: number; cwd: string | null; listening?: boolean; pid?: number };

/** The machine as the seams tell it: a listener on 3101, held by HOLDER, started at `startedMs`, in `cwd`. */
function install(seams: Seams): () => void {
  const holder = seams.pid ?? HOLDER;
  const row: ProcessRow = { pid: holder, ppid: 1, pgid: holder, startedMs: seams.startedMs, command: 'node ./node_modules/.bin/next dev -p 3101' };
  setProcessTableReader(async () => [...((await realProcessTable()) ?? []), row]);
  setListenersReader(() => (seams.listening === false ? [] : [{ port: 3101, pid: holder, command: 'node' }]));
  setCwdReader((pid) => (pid === holder ? seams.cwd : null));
  return () => {
    setProcessTableReader(null);
    setListenersReader(null);
    setCwdReader(null);
    forgetSurvivors();
  };
}

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pc-port-holder-'));
  writeFileSync(join(dir, 'serve-red.sh'), [
    '#!/usr/bin/env bash',
    "echo 'Error: listen EADDRINUSE: address already in use 127.0.0.1:3101' >&2",
    'exit 1',
    '',
  ].join('\n'));
  return dir;
}

async function verifyOnce(dir: string): Promise<{ environment?: string; retried: number; ok: boolean; code: number }> {
  let retried = 0;
  const summary = await verifyPhase(LINE, { cwd: dir, timeoutMs: 20_000, onRetry: () => { retried += 1; } });
  const row = summary.ran[0]!;
  return { ...(row.environment ? { environment: row.environment } : {}), retried, ok: row.ok, code: row.code };
}

const EARLIER = Date.now() - 10 * 60_000;

test('PH-1 (N-33): a red EADDRINUSE on 3101 whose listener predates the line is environment — naming port, pid, command and owner — and is not retried, for each of the four owners', async () => {
  const dir = scratch();
  const consoleRoot = mkdtempSync(join(tmpdir(), 'pc-port-holder-console-'));
  const owners: [string, () => void | Promise<void>, Seams, RegExp][] = [
    ['a survivor this console recorded', () => { noteSurvivor(HOLDER, EARLIER, 'bash ./e2e.sh'); }, { startedMs: EARLIER, cwd: '/tmp/somewhere' },
      /left alive by a cut §Verification line of this console \(`bash \.\/e2e\.sh`\)/],
    ['a session descendant the reaper recorded', async () => {
      sessionReaper.begin(4_242_001, { slug: 'other-plan', phase: 7 });
      await sessionReaper.observe([
        { pid: 4_242_001, ppid: 1, pgid: 4_242_001, startedMs: EARLIER, command: 'claude' },
        { pid: HOLDER, ppid: 4_242_001, pgid: HOLDER, startedMs: EARLIER, command: 'node ./node_modules/.bin/next dev -p 3101' },
      ]);
    }, { startedMs: EARLIER, cwd: '/tmp/somewhere' }, /started by the session of other-plan phase 7 on this console/],
    ['another registered console\'s run', () => {
      registerInstance(consoleRoot, { name: 'zarekar.com', port: 4189 });
    }, { startedMs: EARLIER, pid: HOLDER + 1, cwd: join(consoleRoot, '.worktrees', 'runs', 'deal-stage', 'abc123def456', 'integration', 'web') },
      /console zarekar\.com's run abc123def456 of deal-stage/],
    ['a process nobody here knows', () => {}, { startedMs: EARLIER, pid: HOLDER + 2, cwd: '/var/tmp/elsewhere' },
      /no console or session this console knows/],
  ];
  try {
    for (const [name, arrange, seams, owner] of owners) {
      const restore = install(seams);
      try {
        await arrange();
        const read = await verifyOnce(dir);
        assert.equal(read.ok, false, name);
        assert.ok(read.environment, `${name}: environment, not a red — ${JSON.stringify(read)}`);
        assert.ok(read.environment!.startsWith(`port 3101 is held by pid ${seams.pid ?? HOLDER} (\`node ./node_modules/.bin/next dev -p 3101\``),
          `${name}: port, pid, command — ${read.environment}`);
        assert.match(read.environment!, owner, `${name}: the owner`);
        assert.match(read.environment!, /the machine, not the work$/);
        assert.equal(read.retried, 0, `${name}: not retried`);
      } finally {
        restore();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(consoleRoot, { recursive: true, force: true });
  }
});

test('PH-2 (N-33): the same red with no listener on the port, or with a listener that started after the line did, stays red', async () => {
  const dir = scratch();
  try {
    for (const [name, seams] of [
      ['no listener', { startedMs: EARLIER, cwd: '/tmp/x', listening: false }],
      ['the line\'s own listener', { startedMs: Date.now() + 5_000, cwd: '/tmp/x' }],
    ] as [string, Seams][]) {
      const restore = install(seams);
      try {
        const read = await verifyOnce(dir);
        assert.equal(read.ok, false, name);
        assert.equal(read.environment, undefined, `${name}: the red stands`);
        assert.equal(read.code, 1, name);
      } finally {
        restore();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PH-3 (N-33): portsInUse reads the ports beside the words a taken port prints, and nothing else', () => {
  assert.deepEqual(portsInUse('Error: listen EADDRINUSE: address already in use 127.0.0.1:3101'), [3101]);
  assert.deepEqual(portsInUse('Error: listen EADDRINUSE: address already in use :::3101'), [3101]);
  assert.deepEqual(portsInUse('Error: Port 5173 is already in use'), [5173]);
  assert.deepEqual(portsInUse('Error: http://localhost:3000 is already used, make sure that nothing is running on the port/url'), [3000]);
  assert.deepEqual(portsInUse('⚠ Port 3000 is in use, trying 3001 instead.'), [3000], 'the port in use, not the one tried next');
  assert.deepEqual(portsInUse('connect ECONNREFUSED 127.0.0.1:3101\nserver listening on :3101'), [], 'a refusal or a listen line is not a port in use');
});
