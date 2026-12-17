/**
 * The per-phase permission vocabulary, held to the runner's.
 *
 * `phaseOptions[N].permissionMode` is re-validated against `PERMISSION_MODES`
 * on the way in and any other word is DROPPED — silently, because a dropped
 * option is not an error, it is an absent one. So the per-phase select in the
 * wizard shipped offering two words the server discards (`guarded` and
 * `trusted`, which are run-PROFILE words that `permissionModeFor` exists to
 * translate) and not offering `manual`, which is a real mode. An operator
 * picked "Trusted — only the deny list stops it" on phase 7, the More button
 * said "set", the form's provenance said "changed here" — and the phase
 * boarded under the run's profile with no trace of the choice in the run
 * record.
 *
 * ── Updated by console-audit-hardening P23 ────────────────────────────────
 * This test used to PARSE `run-setup/modes.ts` for two literal arrays, because
 * that file imports `@/lib/…` — a Vite alias `node --test` does not resolve —
 * and because the two lists really were hand-copied and really did drift.
 *
 * They are no longer copies: `PHASE_PERMISSION_MODES` and `RUN_PERMISSIONS`
 * now take their MEMBERS from `shared/run-settings.js`, so the parity these
 * first three tests defended holds by construction. What is still worth
 * asserting — and is asserted below — is that it holds *that way*: that the
 * client derives rather than re-declaring, that the label record is total, and
 * that profile words and CLI modes stay disjoint vocabularies. The source is
 * still read, but only to prove the ABSENCE of a literal.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { execFileSync } from 'node:child_process';

import { PERMISSION_MODES } from '../server/runner/spawn.ts';
import {
  PERMISSION_MODES as OWNER_MODES,
  PERMISSION_PROFILES,
  DEFAULT_PERMISSION_MODE,
} from '../shared/run-settings.js';
import { vettedBash } from '../server/vetted-bash.ts';

const MODES_SRC = readFileSync(
  fileURLToPath(new URL('../client/src/screens/launch/model/modes.ts', import.meta.url)),
  'utf8',
);

/** The keys of a `export const NAME: … = Object.freeze({ … })` record. */
function recordKeys(name: string): string[] {
  const at = MODES_SRC.indexOf(`export const ${name}`);
  assert.notEqual(at, -1, `${name} is declared in launch/model/modes.ts`);
  const body = MODES_SRC.slice(at, MODES_SRC.indexOf('});', at));
  return [...body.matchAll(/^ {2}([A-Za-z][\w]*):/gm)].map(([, key]) => key);
}

test('the runner and the wizard share ONE mode vocabulary, by identity', () => {
  // `===`, not deepEqual: the server re-exports the owner's array. A copy that
  // matches today is what shipped `guarded` as a CLI mode and lost `manual`.
  assert.equal(PERMISSION_MODES, OWNER_MODES, 'spawn.ts re-exports the owner');
});

test('the per-phase select DERIVES its modes instead of re-declaring them', () => {
  // The literal is the defect. If this regex ever matches again, someone has
  // pasted the list back and the parity above is decorative.
  assert.doesNotMatch(
    MODES_SRC,
    /export const PHASE_PERMISSION_MODES\s*(?::[^=]*)?=\s*\[\s*'/,
    'PHASE_PERMISSION_MODES must derive from PERMISSION_MODES, not list words',
  );
  assert.match(MODES_SRC, /PHASE_PERMISSION_MODES[\s\S]{0,200}PERMISSION_MODES/);
  assert.doesNotMatch(
    MODES_SRC,
    /export const RUN_PERMISSIONS\s*(?::[^=]*)?=\s*\[\s*'/,
    'RUN_PERMISSIONS must derive from PERMISSION_PROFILES, not list words',
  );
});

test('every offered mode has a label, and no label is orphaned', () => {
  // Still a real, independent fact: the label record is hand-written, and a
  // mode added to the owner with no label renders as a blank option.
  assert.deepEqual(recordKeys('PERMISSION_MODE_LABELS').sort(), [...PERMISSION_MODES].sort());
});

test('the run PROFILE words are not CLI modes, which is why they must be translated', () => {
  // `guarded`/`trusted` stay the run and session vocabulary; the defect was
  // writing them RAW into a field validated against PERMISSION_MODES.
  for (const choice of ['guarded', 'trusted']) {
    assert.ok(
      !(PERMISSION_MODES as readonly string[]).includes(choice),
      `${choice} is a profile word and must not be mistaken for a CLI mode`,
    );
    assert.ok(
      (PERMISSION_PROFILES as readonly string[]).includes(choice),
      `${choice} must be a permission PROFILE`,
    );
  }
});

// ── control-tower phase 11 (#34): the plan file names a mode, so bash reads one ──

const PERMISSION_ENV = fileURLToPath(new URL('../../scripts/permission.env', import.meta.url));

/** One variable out of `scripts/permission.env`, exactly as `phase-graph.sh` would read it. */
function fromBash(name: string): string {
  return execFileSync(vettedBash(), ['-c', `. "${PERMISSION_ENV}"; printf '%s' "$${name}"`], { encoding: 'utf8' });
}

test('scripts/permission.env is PERMISSION_MODES, word for word — the drift test', () => {
  // `phase-graph.sh --permission-mode` and lint F31 accept exactly the words
  // this file lists; the console hands the resolved word to the CLI. A mode
  // added on one side only would be a plan the lint passes and the CLI refuses,
  // or one the CLI takes and the lint fails.
  const bash = fromBash('PERMISSION_MODES');
  assert.ok(bash.length > 0, 'PERMISSION_MODES: bash read an empty list — a typo in permission.env');
  assert.equal(bash, OWNER_MODES.join(' '), 'PERMISSION_MODES drifted between permission.env and run-settings.js');
  assert.equal(fromBash('DEFAULT_PERMISSION_MODE'), DEFAULT_PERMISSION_MODE);
  assert.ok((OWNER_MODES as readonly string[]).includes(DEFAULT_PERMISSION_MODE), 'the default is a mode');
});

test('bypass is a PROFILE, never a mode a plan may name', () => {
  // `bypassPermissions` is supplied by the `bypass` profile (`spawn.ts`), and
  // a plan line naming it would be a plan widening its own permissions.
  assert.ok(!(OWNER_MODES as readonly string[]).includes('bypassPermissions'));
  assert.doesNotMatch(fromBash('PERMISSION_MODES'), /bypass/i);
});
