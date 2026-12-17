/**
 * A Repos token that is a path inside the ROOT reaches the root repository
 * alone for a branch hold, in both engines (steady-console phase 8, #573).
 *
 * Measured on hub 4123 (2026-12-06): a docs-only phase whose Repos cell read
 * `docs` queued behind another run's run-long hold on ten submodules —
 * `phase-lock.sh … conflicts 7 --scope docs` listed ten `CONFLICT … holds
 * <submodule>` lines, while the same command with the hub's own name read
 * `no scope conflicts`. control-tower phase 90 (#150) had narrowed only the
 * root's NAME; `docs` still resolved to the root repository, and a superproject
 * scope considers every submodule under it.
 *
 *  - HR-1 one table of tokens × repositories over a superproject fixture —
 *    `all`, the root's name, `docs`, `docs/plans`, `docs/plans/x.md`, a
 *    submodule, a path in one, a nested submodule — answered by `holdReach`
 *    (what admission asks) and by `hold_in_scope` in `scripts/scope.sh` (what
 *    `phase-lock.sh conflicts` asks) through the vetted bash, as RS-1 does:
 *    both give the table's answer, row for row.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { holdReach } from '../server/runner/tree-state.ts';
import { vettedBash } from '../server/vetted-bash.ts';
import { git, repoAt, superRoot } from './lane-harness.ts';

const SCRIPTS = fileURLToPath(new URL('../../scripts/', import.meta.url));

/** A child env with no session channel in it — the console's own PE_* must not leak into the script. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('PE_') || key === 'DOCS_ROOT' || key === 'TRACEPARENT') continue;
    env[key] = value;
  }
  return env;
}

/** The repositories of the fixture, root first: the root, two submodules, and a submodule nested in one. */
const REPOS = ['.', 'web', 'api', 'web/vendor'] as const;

/** `superRoot()` plus `web/vendor`, a submodule of `web`, and a plan file at `docs/plans/x.md`. */
function fixture(): string {
  const { base, root } = superRoot();
  const vendor = repoAt(join(base, 'vendor-src'), { 'lib.txt': 'vendor\n' });
  git(join(root, 'web'), 'submodule', 'add', '-q', vendor, 'vendor');
  git(join(root, 'web'), 'commit', '-q', '-m', 'vendor');
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'x.md'), '# x\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'docs and the nested submodule');
  return root;
}

test('HR-1 — holdReach and hold_in_scope answer one table: a path inside the root reaches the root alone', () => {
  const root = fixture();
  const own = basename(realpathSync(root));
  // Each row: a scope (the normalized tokens a claim carries) and the
  // repositories it reaches, as `REPOS` orders them.
  const table: Array<{ scope: string[]; reaches: string }> = [
    { scope: ['all'], reaches: '. web api web/vendor' },
    { scope: [own], reaches: '.' },
    { scope: ['docs'], reaches: '.' },
    { scope: ['docs/plans'], reaches: '.' },
    { scope: ['docs/plans/x.md'], reaches: '.' },
    { scope: ['web'], reaches: 'web web/vendor' },
    { scope: ['web/index.html'], reaches: 'web web/vendor' },
    { scope: ['web/vendor'], reaches: 'web/vendor' },
    { scope: ['api'], reaches: 'api' },
    { scope: ['docs', 'web'], reaches: '. web web/vendor' },
    { scope: [own, 'api'], reaches: '. api' },
    { scope: ['nowhere'], reaches: '' },
  ];
  const dirOf = (rel: string): string => realpathSync(rel === '.' ? root : join(root, rel));
  const expected = table.map((row) => `${row.scope.join(',')} → ${row.reaches}`);

  const tsSays = table.map((row) => {
    const reach = holdReach(root, row.scope);
    return `${row.scope.join(',')} → ${REPOS.filter((rel) => reach(dirOf(rel))).join(' ')}`;
  });
  assert.deepEqual(tsSays, expected, 'holdReach — what admission asks of a branch hold');

  const script = `. "${join(SCRIPTS, 'scope.sh')}"
root="$1"; shift
while [ "$#" -gt 1 ]; do
  if hold_in_scope "$root" "$1" "$2"; then printf 'yes\\n'; else printf 'no\\n'; fi
  shift 2
done`;
  const args = table.flatMap((row) => REPOS.flatMap((rel) => [row.scope.join(','), dirOf(rel)]));
  const run = spawnSync(vettedBash(), ['-c', script, 'bash', root, ...args], { env: cleanEnv(), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const answers = run.stdout.split('\n').filter(Boolean);
  assert.equal(answers.length, table.length * REPOS.length, run.stdout);
  const bashSays = table.map((row, i) => {
    const reached = REPOS.filter((_rel, j) => answers[i * REPOS.length + j] === 'yes');
    return `${row.scope.join(',')} → ${reached.join(' ')}`;
  });
  assert.deepEqual(bashSays, expected, 'hold_in_scope — what `phase-lock.sh conflicts` asks of a branch hold');
});
