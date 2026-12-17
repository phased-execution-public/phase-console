/**
 * An export's `node_modules` is REAL where the bundler needs it (steady-console
 * phase 19, #491).
 *
 * A clean export borrows the working tree's dependencies as links — one link
 * per entry of `node_modules` — so a verification line needs no install. Next's
 * Turbopack refuses that: it resolves `next` through the link to a path OUTSIDE
 * the project root and stops ("Symlink … points out of the filesystem root"),
 * so `next build` in every export was red by construction while the session's
 * own run in the working tree was green.
 *
 * VX-1  a repository that declares `next` gets a copy-on-write clone of its
 *       `node_modules`: `next` resolves INSIDE the export, a write there never
 *       reaches the working tree, and `remove` leaves the working tree's
 *       dependencies whole;
 * VX-2  every other repository keeps today's per-entry links;
 * VX-3  a clone that fails falls back to the links, and says so;
 * VX-4  the clone command per platform — `cp -cR` (APFS clonefile) on macOS,
 *       `cp -R --reflink=auto` on Linux, a plain `cp -R` elsewhere.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import { cloneArgv, exportCheckout, REAL_DEPS_FOR } from '../server/runner/worktree.ts';
import { git, put, repo } from './fixtures/repo.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

/** A repository whose `package.json` declares `deps`, with an installed (gitignored) `node_modules`. */
function app(deps: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pc-vxdeps-')));
  TRASH.push(dir);
  repo({
    dir,
    files: {
      'package.json': `${JSON.stringify({ name: 'app', private: true, dependencies: deps }, null, 2)}\n`,
      '.gitignore': 'node_modules/\n',
      'index.js': 'module.exports = 1;\n',
    },
  });
  for (const name of Object.keys(deps)) {
    put(join(dir, 'node_modules', name, 'package.json'), `${JSON.stringify({ name, version: '1.0.0', main: 'index.js' })}\n`);
    put(join(dir, 'node_modules', name, 'index.js'), `module.exports = ${JSON.stringify(name)};\n`);
  }
  return dir;
}

test('VX-1 (#491): a repository that declares next gets a real node_modules — next resolves inside the export', async () => {
  assert.ok(REAL_DEPS_FOR.has('next'));
  const dir = app({ next: '15.0.0', react: '19.0.0' });
  const made = await exportCheckout(dir, git(dir, 'rev-parse', 'HEAD'));
  assert.ok(!('refused' in made), `exported: ${'refused' in made ? made.refused : ''}`);
  if ('refused' in made) return;
  try {
    assert.deepEqual(made.cloned, ['node_modules']);
    assert.deepEqual(made.borrowed, ['node_modules']);
    const modules = join(made.dir, 'node_modules');
    assert.equal(lstatSync(modules).isSymbolicLink(), false);
    assert.equal(lstatSync(join(modules, 'next')).isSymbolicLink(), false, 'a real directory, never a link that leaves the root');
    const resolved = realpathSync(createRequire(join(made.dir, 'index.js')).resolve('next'));
    assert.ok(resolved.startsWith(realpathSync(made.dir) + sep), `next resolves inside the export: ${resolved}`);
    // A build writing in the export never reaches the working tree's files.
    writeFileSync(join(modules, 'next', 'index.js'), 'module.exports = "changed";\n');
    assert.equal(readFileSync(join(dir, 'node_modules', 'next', 'index.js'), 'utf8'), 'module.exports = "next";\n');
  } finally {
    await made.remove();
  }
  assert.equal(existsSync(made.dir), false);
  assert.equal(readFileSync(join(dir, 'node_modules', 'next', 'package.json'), 'utf8').includes('"next"'), true, 'the working tree\'s dependencies whole');
});

test('VX-2 (#491): any other repository keeps the per-entry links', async () => {
  const dir = app({ react: '19.0.0' });
  const made = await exportCheckout(dir, git(dir, 'rev-parse', 'HEAD'));
  assert.ok(!('refused' in made));
  if ('refused' in made) return;
  try {
    assert.equal(made.cloned, undefined);
    assert.deepEqual(made.borrowed, ['node_modules']);
    assert.equal(lstatSync(join(made.dir, 'node_modules')).isSymbolicLink(), false);
    assert.equal(lstatSync(join(made.dir, 'node_modules', 'react')).isSymbolicLink(), true, 'linked, as before');
  } finally {
    await made.remove();
  }
  assert.equal(existsSync(join(dir, 'node_modules', 'react', 'index.js')), true);
});

test('VX-3 (#491): a clone that fails falls back to the links — the export still stands', async () => {
  const dir = app({ next: '15.0.0' });
  // A `cp` that always fails, first on the PATH the clone is spawned with.
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'pc-vxdeps-bin-')));
  TRASH.push(bin);
  put(join(bin, 'cp'), '#!/bin/sh\necho "cp: clonefile failed: Operation not supported" >&2\nexit 1\n', 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path ?? ''}`;
  let made: Awaited<ReturnType<typeof exportCheckout>>;
  try {
    made = await exportCheckout(dir, git(dir, 'rev-parse', 'HEAD'));
  } finally {
    process.env.PATH = path;
  }
  assert.ok(!('refused' in made), `exported: ${'refused' in made ? made.refused : ''}`);
  if ('refused' in made) return;
  try {
    assert.equal(made.cloned, undefined, 'nothing was cloned');
    assert.deepEqual(made.borrowed, ['node_modules']);
    assert.equal(lstatSync(join(made.dir, 'node_modules', 'next')).isSymbolicLink(), true, 'linked, as everywhere else');
  } finally {
    await made.remove();
  }
});

test('VX-4 (#491): the clone command per platform', () => {
  assert.deepEqual(cloneArgv('/a/node_modules', '/b/node_modules', 'darwin'), ['-cR', '/a/node_modules', '/b/node_modules']);
  assert.deepEqual(cloneArgv('/a/node_modules', '/b/node_modules', 'linux'), ['-R', '--reflink=auto', '/a/node_modules', '/b/node_modules']);
  assert.deepEqual(cloneArgv('/a/node_modules', '/b/node_modules', 'freebsd'), ['-R', '/a/node_modules', '/b/node_modules']);
});
