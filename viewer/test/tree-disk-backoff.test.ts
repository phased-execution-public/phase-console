/**
 * A tree too large to measure is not asked about again after a restart
 * (steady-console phase 7, N-61, #639).
 *
 * `treeDisk` remembered "this tree hit the 30 s ceiling" in a Map, so every
 * console restart forgot it and paid the 30 s `du` again for the same tree —
 * the 6-hour back-off only held while the process lived. The memory is now
 * written to `<instance state>/tree-disk.json` on every change and read at the
 * first use.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { INSTANCE_STATE_DIR } from '../server/config.ts';
import { forgetTreeDiskMemory, treeDisk, TREE_DISK_RETRY_MS } from '../server/runner/worktree.ts';
import type { ShellRun } from '../server/shell.ts';

const load = () => ({ one: 1, cpus: 8 });
const run = (over: Partial<ShellRun>): ShellRun => ({
  ok: true, code: 0, signal: null, stdout: '', stderr: '', ms: 1, truncatedBytes: 0, timedOut: false, ...over,
});

test('TD-1 — a timed-out tree is not re-measured after a restart inside six hours, and is after them', async () => {
  const base = mkdtempSync(join(tmpdir(), 'n61-td-'));
  const file = join(INSTANCE_STATE_DIR, 'tree-disk.json');
  try {
    mkdirSync(INSTANCE_STATE_DIR, { recursive: true });
    rmSync(file, { force: true });
    forgetTreeDiskMemory();
    const dir = join(base, 'big');
    mkdirSync(dir);
    const t0 = Date.now();
    let spawned = 0;
    const slow = (): Promise<ShellRun> => { spawned++; return Promise.resolve(run({ ok: false, timedOut: true })); };
    assert.equal(await treeDisk(dir, { exec: slow, load, now: () => t0 }), undefined);
    assert.equal(spawned, 1);
    assert.ok(existsSync(file), 'the back-off is written on the change');
    assert.ok(readFileSync(file, 'utf8').includes(dir), 'the file names the tree');

    forgetTreeDiskMemory(); // the restart: nothing in memory, the file is all that is left
    assert.equal(await treeDisk(dir, { exec: slow, load, now: () => t0 + 60_000 }), undefined);
    assert.equal(spawned, 1, 'one minute after a restart the tree is still too large to measure');

    const fine = (): Promise<ShellRun> => { spawned++; return Promise.resolve(run({ stdout: '8\t/x\n' })); };
    assert.equal(await treeDisk(dir, { exec: fine, load, now: () => t0 + TREE_DISK_RETRY_MS + 1 }), 8 * 1024);
    assert.equal(spawned, 2, 'past six hours it is asked again');
    assert.ok(!readFileSync(file, 'utf8').includes(dir), 'a measured tree leaves the file');
  } finally {
    rmSync(file, { force: true });
    forgetTreeDiskMemory();
    rmSync(base, { recursive: true, force: true });
  }
});
