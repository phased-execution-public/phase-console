/**
 * One vetted bash, and a named locale (steady-console phase 2 — #509, N-53).
 *
 * The crash this file exists for: Homebrew's bash 5.3.20 is linked to gettext's
 * `libintl`, and when a temporary `LC_*=` assignment ends in a forked child —
 * `x="$(LC_ALL=C command true)"`, the shape of every text wrapper the engine
 * has — bash restores the default locale (`sv_locale` → `reset_locale_vars` →
 * `libintl_setlocale`), libintl asks CoreFoundation for the user's preferred
 * languages, and about one bash process in fifteen dies there on SIGSEGV. It
 * reaches CoreFoundation only when the environment names no locale, which is a
 * launch unit's environment exactly; `/bin/bash` 3.2 is linked to no libintl and
 * cannot reach it at all (#509, the 2026-12-03 and 2026-12-04 comments).
 *
 * VB-1 is the reproduction: the console's own environment with the libintl
 * bash first on `PATH` and no `LANG` or `LC_ALL`, 200 engine calls of a stub
 * that takes the dying path three times. On the base commit some die (exit 139,
 * no output); at the head none does. It is SKIPPED, saying why, on a machine
 * with no libintl-linked bash — there is nothing to reproduce there.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { type Entry, configureLog, revertLevel } from '../server/log.ts';
import { run as engineRun, type EngineResult } from '../server/engine.ts';
import { childEnv } from '../server/runner/errors.ts';
import { verifyPhase } from '../server/runner/verify.ts';
import { SYSTEM_BASH, VETTED_LANG, resolveVettedBash, vettedBash, withVettedShell } from '../server/vetted-bash.ts';
import { runWrite } from '../server/writes.ts';

const dir = mkdtempSync(join(tmpdir(), 'pc-vetted-bash-'));

test.after(() => {
  revertLevel();
  configureLog(null);
  rmSync(dir, { recursive: true, force: true });
});

/** Point the log at a fresh file; read back what was written to it. */
function capture(): () => Entry[] {
  revertLevel();
  const file = join(dir, `log-${Math.random().toString(36).slice(2)}.ndjson`);
  configureLog(file);
  return () => {
    let raw: string;
    try { raw = readFileSync(file, 'utf8'); } catch { return []; }
    return raw.trimEnd().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Entry);
  };
}

/**
 * The libintl-linked bash this machine has, if any — the binary #509 dies in.
 * The crash runs through macOS's CoreFoundation, so only darwin's `otool` is
 * asked; anywhere else there is nothing to reproduce.
 */
function libintlBash(): { path: string } | { skip: string } {
  if (process.platform !== 'darwin') return { skip: 'the #509 crash runs through macOS CoreFoundation; this is not darwin' };
  for (const candidate of ['/opt/homebrew/bin/bash', '/usr/local/bin/bash']) {
    if (!existsSync(candidate)) continue;
    try {
      if (/libintl/.test(execFileSync('/usr/bin/otool', ['-L', candidate], { encoding: 'utf8' }))) return { path: candidate };
    } catch { /* no otool, or not a Mach-O: not this candidate */ }
  }
  return { skip: 'no libintl-linked bash on this machine (looked at /opt/homebrew/bin/bash and /usr/local/bin/bash)' };
}

/** Set (or, with `undefined`, delete) process env vars; the returned function puts them back. */
function setEnv(vars: Record<string, string | undefined>): () => void {
  const before = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(vars)) {
    before.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  return () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/* ------------------------------------------------------------------ *
 * VB-1 — the reproduction
 * ------------------------------------------------------------------ */

const REPRO_CALLS = 200;

/**
 * The dying shape, three times, then the answer. `set -e` makes a child's death
 * the script's: the assignment's status is the substitution's, 139 on SIGSEGV.
 */
const LOCALE_STUB = `set -e
x="$(LC_ALL=C command true)"
x="$(LC_ALL=C command true)"
x="$(LC_ALL=C command true)"
echo ok
`;

const reproBash = libintlBash();

test(`VB-1 (#509): ${REPRO_CALLS} engine calls with a libintl bash first on PATH and no LANG or LC_ALL all print ok — none dies, no engine.died`, {
  skip: 'skip' in reproBash ? reproBash.skip : false,
}, async (t) => {
  if (!('path' in reproBash)) return;
  const scripts = mkdtempSync(join(dir, 'scripts-'));
  const root = mkdtempSync(join(dir, 'root-'));
  writeFileSync(join(scripts, 'locale-stub.sh'), LOCALE_STUB);
  // The console's OWN environment, as a launch unit gives it: the libintl
  // bash's directory first, and no locale at all.
  const restore = setEnv({
    PATH: `${dirname(reproBash.path)}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    LANG: undefined,
    LC_ALL: undefined,
  });
  t.after(restore);
  const logged = capture();

  const results: EngineResult[] = await Promise.all(
    Array.from({ length: REPRO_CALLS }, () => engineRun({ scriptsDir: scripts, root }, 'locale-stub.sh', ['stub'])),
  );

  const died = results.filter((r) => r.code >= 128 || Boolean(r.signal) || r.stdout.trim() !== 'ok');
  t.diagnostic(`${died.length} of ${REPRO_CALLS} engine calls died under ${reproBash.path} first on PATH with no locale`);
  assert.equal(
    died.length, 0,
    `${died.length} of ${REPRO_CALLS} died — exits ${[...new Set(died.map((r) => r.code))].join(', ')}: `
      + 'the console started a libintl-linked bash with no locale named (#509)',
  );
  assert.deepEqual(logged().filter((e) => e.event === 'engine.died'), [], 'and no attempt was logged as a death');
});

/* ------------------------------------------------------------------ *
 * VB-2 — the resolver and the environment rule
 * ------------------------------------------------------------------ */

test('VB-2: vettedBash() is /bin/bash on darwin; elsewhere the first executable bash on the console\'s own PATH, else /bin/bash', () => {
  assert.equal(resolveVettedBash('darwin', '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'), SYSTEM_BASH,
    'darwin is /bin/bash whatever PATH says — Homebrew\'s libintl bash first on PATH is the crash');
  if (process.platform === 'darwin') assert.equal(vettedBash(), '/bin/bash');
  assert.equal(vettedBash(), resolveVettedBash(), 'the process\'s answer is the resolver\'s for this platform');
  assert.equal(vettedBash(), vettedBash(), 'resolved once per process');

  const plain = mkdtempSync(join(dir, 'path-a-'));
  const withBash = mkdtempSync(join(dir, 'path-b-'));
  writeFileSync(join(withBash, 'bash'), '#!/bin/sh\n');
  chmodSync(join(withBash, 'bash'), 0o755);
  assert.equal(resolveVettedBash('linux', `${plain}:${withBash}:/bin`), join(withBash, 'bash'), 'the FIRST bash on PATH');
  assert.equal(resolveVettedBash('linux', `relative/dir:${withBash}`), join(withBash, 'bash'), 'a relative entry is never the vetted bash');
  writeFileSync(join(plain, 'bash'), 'not executable\n');
  chmodSync(join(plain, 'bash'), 0o644);
  assert.equal(resolveVettedBash('linux', `${plain}:${withBash}`), join(withBash, 'bash'), 'a bash that cannot run is passed over');
  assert.equal(resolveVettedBash('linux', `${mkdtempSync(join(dir, 'path-c-'))}`), SYSTEM_BASH, 'no bash on PATH: /bin/bash');
  // No PATH at all — asked of an UNSET one. The parameter's default is
  // `process.env.PATH`, so passing `undefined` asks about the test process's
  // own PATH instead: with Homebrew's directory ahead of /bin that answered
  // /opt/homebrew/bin/bash, and the case failed on exactly such a machine.
  const restorePath = setEnv({ PATH: undefined });
  try {
    assert.equal(resolveVettedBash('linux'), SYSTEM_BASH, 'no PATH at all: /bin/bash');
  } finally {
    restorePath();
  }
});

test('VB-2: withVettedShell adds LANG=C only where neither LANG nor LC_ALL names a locale, and hands PATH on byte-identical', () => {
  const PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin::relative';
  assert.equal(VETTED_LANG, 'C');
  assert.deepEqual(withVettedShell({ PATH }), { PATH, LANG: 'C' });
  assert.deepEqual(withVettedShell({ PATH, LANG: 'en_US.UTF-8' }), { PATH, LANG: 'en_US.UTF-8' }, 'a named LANG is kept');
  assert.deepEqual(withVettedShell({ PATH, LC_ALL: 'C' }), { PATH, LC_ALL: 'C' }, 'LC_ALL names a locale too');
  assert.deepEqual(withVettedShell({ PATH, LANG: '' }), { PATH, LANG: 'C' }, 'an empty LANG names none');
  assert.deepEqual(withVettedShell({ PATH, LC_CTYPE: 'UTF-8' }), { PATH, LC_CTYPE: 'UTF-8', LANG: 'C' },
    'LC_CTYPE alone does not stop the restore reaching CoreFoundation — the rule is LANG or LC_ALL');
  const env = { PATH };
  assert.notEqual(withVettedShell(env), env, 'always a copy');
  assert.deepEqual(env, { PATH }, 'the argument is never written to');
});

/* ------------------------------------------------------------------ *
 * VB-3 — every spawner applies it
 * ------------------------------------------------------------------ */

/** What a probe script prints: the locale it was handed, the bash running it, and its PATH. */
const PROBE = 'printf \'%s|%s|%s\\n\' "${LANG-}" "${LC_ALL-}" "$BASH"; printf \'%s\\n\' "$PATH"\n';
const ORDERED_PATH = '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin';

function probeLines(text: string): { lang: string; lcAll: string; bash: string; path: string } {
  const [first = '', path = ''] = text.trim().split('\n');
  const [lang = '', lcAll = '', bash = ''] = first.split('|');
  return { lang, lcAll, bash, path };
}

test('VB-3: a session\'s environment (childEnv) is given LANG=C when it has none, keeps one it has, and keeps its PATH', () => {
  const PATH = '/opt/homebrew/bin:/usr/bin:/bin';
  const env = childEnv({ PATH, HOME: '/h' });
  assert.equal(env.LANG, 'C', 'and so every hook and bash the session starts restores C');
  assert.equal(env.PATH, PATH, 'byte-identical: the session\'s own bash is whatever its PATH finds');
  assert.equal(childEnv({ PATH, LANG: 'en_GB.UTF-8' }).LANG, 'en_GB.UTF-8');
  assert.equal(childEnv({ PATH, LC_ALL: 'C' }).LANG, undefined);
});

test('VB-3: a §Verification line runs in the vetted bash with LANG=C, and its PATH is the one it was given', async () => {
  const cwd = mkdtempSync(join(dir, 'verify-'));
  writeFileSync(join(cwd, 'probe.sh'), PROBE);
  // Every standard directory already present: `hardenedPath` appends none.
  const PATH = ORDERED_PATH;
  const summary = await verifyPhase('`sh probe.sh`', { cwd, env: { PATH, HOME: cwd } });
  assert.equal(summary.ok, true, summary.reason);
  const seen = probeLines(summary.ran[0]?.output ?? '');
  assert.equal(seen.lang, 'C');
  assert.equal(seen.path, PATH, 'PATH handed on byte-identical — never reordered');

  // The wrapper itself is the vetted bash: `$BASH` inside a `bash -c` line.
  const shellOf = await verifyPhase('`printf "%s\\n" "$BASH"`', { cwd, env: { PATH, HOME: cwd } });
  assert.equal(shellOf.ran[0]?.output.trim(), vettedBash());
});

test('VB-3: a write verb (runWrite) runs its script in the vetted bash, with LANG=C and the console\'s PATH', async (t) => {
  const scripts = mkdtempSync(join(dir, 'write-scripts-'));
  const root = mkdtempSync(join(dir, 'write-root-'));
  writeFileSync(join(scripts, 'probe.sh'), PROBE);
  t.after(setEnv({ LANG: undefined, LC_ALL: undefined }));
  const outcome = await runWrite({ script: 'probe.sh', args: [], description: 'probe' }, { scriptsDir: scripts, root });
  assert.equal(outcome.ok, true, outcome.stderr);
  const seen = probeLines(outcome.stdout);
  assert.deepEqual([seen.lang, seen.bash], ['C', vettedBash()]);
  assert.equal(seen.path, process.env.PATH);
});

