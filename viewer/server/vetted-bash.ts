/**
 * One vetted bash, and a named locale (steady-console phase 2 — #509, N-53).
 *
 * Every child the console starts used to find `bash` through `PATH`, and a
 * launch unit's environment names no locale. On a Mac whose `PATH` has
 * Homebrew's directory first that is bash 5.3.20, linked to gettext's
 * `libintl`: when a temporary `LC_*=` assignment ends in a forked child — the
 * engine's text wrappers do it dozens of times a call — bash restores the
 * default locale, libintl asks CoreFoundation for the user's preferred
 * languages, and about one bash process in fifteen dies there on SIGSEGV with
 * no output (#509: 38 crash reports in fifteen hours on the hub, every one an
 * engine call that some caller then read as an answer).
 *
 * Two rules, each closing a door the other leaves open:
 *
 * - **`vettedBash()`** — the bash the console runs ITS OWN scripts with, by
 *   absolute path: `/bin/bash` on darwin (3.2, the engine's reference shell,
 *   linked to no libintl), elsewhere the first `bash` on the console's own
 *   `PATH`, resolved once per process, else `/bin/bash`.
 * - **`withVettedShell(env)`** — the environment handed to ANY child: the same
 *   variables with `LANG=C` added when it names neither `LANG` nor `LC_ALL`, and
 *   its `PATH` handed on byte-identical. With a locale named, the libintl bash
 *   does not crash either (#509: 0 of 300 calls died), and `C` is what a unit
 *   with no locale already runs awk, grep, sed and sort under.
 *
 * The console never reorders a `PATH` it hands on: a session's and a
 * verification line's own `bash` is whatever their `PATH` finds, because a
 * repository's scripts may need bash 4 or later. Only the shell the console
 * itself chooses — the engine, a write verb, the `bash -c` a §Verification line
 * runs in — is the vetted one. `invariants.test.ts` holds every spawner to it.
 */

import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/** darwin's own bash — and the fallback anywhere no `bash` is on `PATH`. */
export const SYSTEM_BASH = '/bin/bash';

/** The locale a child is given when its environment names none. */
export const VETTED_LANG = 'C';

/**
 * Which bash a platform's console runs its own scripts with. Pure, so a test can
 * ask about another platform: `vettedBash()` is this, answered once.
 */
export function resolveVettedBash(platform: NodeJS.Platform = process.platform, path: string | undefined = process.env.PATH): string {
  if (platform === 'darwin') return SYSTEM_BASH;
  for (const dir of (path ?? '').split(delimiter)) {
    // A relative entry names a different binary in every cwd — never the vetted one.
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, 'bash');
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* not here — the next directory */ }
  }
  return SYSTEM_BASH;
}

let resolved: string | null = null;

/** The one bash the console starts, by absolute path — resolved once per process. */
export function vettedBash(): string {
  resolved ??= resolveVettedBash();
  return resolved;
}

/**
 * `env` as a child of the console receives it: `LANG=C` added only when neither
 * `LANG` nor `LC_ALL` holds a value (an empty one names no locale either), and
 * every other variable — `PATH` first among them — handed on as it was. Always a
 * copy; the argument is never written to.
 */
export function withVettedShell<E extends Record<string, string | undefined>>(env: E): E {
  if (env.LANG || env.LC_ALL) return { ...env };
  return { ...env, LANG: VETTED_LANG } as E;
}
