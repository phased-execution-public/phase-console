/**
 * Staleness is a git fact (steady-console phase 11, N-44; N-43's `bootRev`).
 *
 * `serverStale` used to mean "a `.ts` under `viewer/server` got newer than this
 * process": a pull that changed only `viewer/shared`, `scripts` or `bin` — all of
 * which the process loads — read fresh, and a checkout that rewrote every
 * file's mtime read stale whatever it changed. Now the process records the
 * commit it booted (`bootRev`) and asks git whether what it loads moved since:
 * `git -C <copy> diff --quiet <bootRev> HEAD -- viewer/server viewer/shared
 * scripts bin`. Only where git cannot answer — no `bootRev`, a commit the copy
 * cannot place, a copy with no git — does the old mtime walk decide.
 *
 *   SS-1 a commit touching viewer/server, viewer/shared, scripts or bin is stale
 *   SS-2 one touching only viewer/client or docs is fresh — however new the files' mtimes
 *   SS-3 where git cannot answer, the mtime walk over viewer/server decides
 *   SS-4 bootRev: the copy's HEAD, else a packaged copy's `.build-rev`, else null;
 *        importing config.ts reads nothing until primeBootRev() is called
 *   SS-5 serverIsStale() is a cached read; refreshServerStale() renews it off the request path
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  SERVER_LOADS, bootRev, primeBootRev, readCopyRev, refreshServerStale, serverIsStale, serverStaleOf,
} from '../server/config.ts';

const GIT_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();

const temps: string[] = [];
process.on('exit', () => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

/** A console copy in a box: every directory the process loads and two it does not, one commit. */
function copy(): { dir: string; boot: string; commit: (rel: string, text?: string) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'pc-server-stale-'));
  temps.push(dir);
  for (const rel of ['viewer/server/index.ts', 'viewer/shared/vocab.js', 'scripts/phase-graph.sh', 'bin/phase-console.mjs',
    'viewer/client/src/app.tsx', 'docs/guide.md']) {
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    writeFileSync(join(dir, rel), `${rel}\n`);
  }
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'boot');
  const commit = (rel: string, text = `${rel} changed\n`) => {
    writeFileSync(join(dir, rel), text);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', `change ${rel}`);
    return git(dir, 'rev-parse', 'HEAD');
  };
  return { dir, boot: git(dir, 'rev-parse', 'HEAD'), commit };
}

/** Set a file's mtime `offsetMs` from `at`. */
function touch(file: string, at: number, offsetMs: number): void {
  const when = new Date(at + offsetMs);
  utimesSync(file, when, when);
}

test('SS-1: a commit touching what the process loads — viewer/server, viewer/shared, scripts or bin — is stale', async () => {
  assert.deepEqual([...SERVER_LOADS], ['viewer/server', 'viewer/shared', 'scripts', 'bin']);
  for (const rel of ['viewer/shared/vocab.js', 'scripts/phase-graph.sh', 'bin/phase-console.mjs', 'viewer/server/index.ts']) {
    const c = copy();
    c.commit(rel);
    // Every file older than the boot: the mtime walk would call this fresh — git does not.
    touch(join(c.dir, 'viewer/server/index.ts'), Date.now(), -3_600_000);
    assert.equal(await serverStaleOf({ copy: c.dir, bootRev: c.boot, bootedAt: Date.now() }), true, `${rel} moved since the boot`);
  }
});

test('SS-2: a commit touching only viewer/client or docs is fresh — however new the files under viewer/server look', async () => {
  for (const rel of ['viewer/client/src/app.tsx', 'docs/guide.md']) {
    const c = copy();
    const bootedAt = Date.now();
    c.commit(rel);
    // A checkout rewrites mtimes; the old rule read that as stale code.
    touch(join(c.dir, 'viewer/server/index.ts'), bootedAt, 60_000);
    assert.equal(await serverStaleOf({ copy: c.dir, bootRev: c.boot, bootedAt }), false, `${rel} is not code this process loaded`);
  }
  const c = copy();
  assert.equal(await serverStaleOf({ copy: c.dir, bootRev: c.boot, bootedAt: Date.now() }), false, 'no commit since the boot');
});

test('SS-3: where git cannot answer — no bootRev, a commit the copy cannot place, a copy with no git — the mtime walk decides', async () => {
  const c = copy();
  const bootedAt = Date.now();
  const file = join(c.dir, 'viewer/server/index.ts');
  const unplaceable = 'f'.repeat(40);
  for (const rev of [null, unplaceable]) {
    touch(file, bootedAt, -60_000);
    assert.equal(await serverStaleOf({ copy: c.dir, bootRev: rev, bootedAt }), false, `${rev ?? 'no bootRev'}: nothing newer than the boot`);
    touch(file, bootedAt, 60_000);
    assert.equal(await serverStaleOf({ copy: c.dir, bootRev: rev, bootedAt }), true, `${rev ?? 'no bootRev'}: a .ts newer than the boot`);
  }
  // A packaged copy: no .git at all.
  const packaged = mkdtempSync(join(tmpdir(), 'pc-server-stale-pkg-'));
  temps.push(packaged);
  mkdirSync(join(packaged, 'viewer', 'server'), { recursive: true });
  writeFileSync(join(packaged, 'viewer', 'server', 'index.ts'), 'x\n');
  touch(join(packaged, 'viewer', 'server', 'index.ts'), bootedAt, -60_000);
  assert.equal(await serverStaleOf({ copy: packaged, bootRev: c.boot, bootedAt }), false);
  touch(join(packaged, 'viewer', 'server', 'index.ts'), bootedAt, 60_000);
  assert.equal(await serverStaleOf({ copy: packaged, bootRev: c.boot, bootedAt }), true);
});

test('SS-4: bootRev is the copy’s HEAD, else a packaged copy’s .build-rev, else null — and nothing is read until primeBootRev()', () => {
  const c = copy();
  assert.equal(readCopyRev(c.dir), c.boot);
  const packaged = mkdtempSync(join(tmpdir(), 'pc-server-stale-rev-'));
  temps.push(packaged);
  assert.equal(readCopyRev(packaged), null, 'no git and no stamp: no commit to report');
  writeFileSync(join(packaged, '.build-rev'), `${c.boot}\n`);
  assert.equal(readCopyRev(packaged), c.boot, 'a packaged copy names its commit in .build-rev');
  writeFileSync(join(packaged, '.build-rev'), 'unknown\n');
  assert.equal(readCopyRev(packaged), null, 'a stamp that is not a commit is no commit');

  assert.equal(bootRev(), null, 'importing config.ts spawned nothing: no bootRev before primeBootRev()');
  const primed = primeBootRev();
  assert.match(primed ?? '', /^[0-9a-f]{40}$/, 'this checkout’s HEAD');
  assert.equal(bootRev(), primed);
  assert.equal(primeBootRev(), primed, 'read once');
});

test('SS-5: serverIsStale() answers from the cached verdict refreshServerStale() renews — never a walk or a spawn of its own', async () => {
  const verdict = await refreshServerStale();
  assert.equal(typeof verdict, 'boolean');
  assert.equal(serverIsStale(), verdict);
  assert.equal(await refreshServerStale(), verdict, 'inside the 30 s window the verdict is reused');
});
