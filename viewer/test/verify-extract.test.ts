/**
 * Reading a plan's verification block well enough to run it.
 *
 * The failure this file exists for, as a real plan wrote it:
 *
 *   ```bash
 *   cd …/viewer && PHASE_CONSOLE_TEST_ROOT=~/repo node --test "test/*.test.ts"
 *   cd … && git ls-files \
 *     | grep -v '^viewer/web/vendor\|^viewer/web/fonts' \
 *     | xargs grep -nliE 'secret-host|private-repo' ; echo "scrub exit: $?"
 *   ```
 *
 * Two read-only commands. The reader split the fence on newlines, so the second
 * became three, two of them beginning with `|`; the classifier then looked at
 * the first whitespace token of each and refused all four — `cd` included. The
 * console asked a person to hand-confirm "4 checks only you can make", they
 * confirmed, and the run recorded `ran: 0, ok: true`. Zero commands executed and
 * a human's name on the result.
 *
 * Two rules come out of that, and both are tested here:
 *
 *   1. Anything the machine can run, the machine runs. A person is asked only
 *      for what no machine could settle — their attention is the one resource
 *      that does not scale, and spending it on `cd` teaches them to click yes.
 *   2. Anything the reader cannot take apart with confidence is refused, never
 *      guessed at. Every segment of a command must pass, because judging the
 *      first token let `node --test x && curl -X POST …` through on the strength
 *      of `node`.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them — the
// console's state directory holds the operator's real push subscriptions.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { VERIFY_LEADS, extractCommands } from '../server/runner/verify.ts';

const only = (text: string) => extractCommands(text);
const runs = (command: string) => only(`\`${command}\``).commands;
const held = (command: string) => only(`\`${command}\``).notRun;

/* ------------------------------------------------------------------ *
 * The regression, exactly as it was written
 * ------------------------------------------------------------------ */

/**
 * The block that broke it, structurally identical — the same `cd &&` head, the
 * same env-assignment prefix, the same two backslash continuations feeding two
 * pipes, the same trailing `; echo`. Only the private repo names are changed,
 * because this repository is public and a fixture is still a string in it.
 */
const PHASE_6 = [
  '- **Verification:**',
  '  ```bash',
  '  cd ~/.local/skills/console/viewer && PHASE_CONSOLE_TEST_ROOT=~/repo node --test "test/*.test.ts"',
  '  cd ~/.local/skills/console && git ls-files \\',
  "    | grep -v '^viewer/web/vendor\\|^viewer/web/fonts' \\",
  "    | xargs grep -nliE 'secret-host|private-repo|internal\\.example' ; echo \"scrub exit: $?\"",
  '  ```',
  '  Then open each tab at 390px and follow the Mobile setup steps against a real phone.',
].join('\n');

test('the block that produced "4 checks only you can make" is two commands', () => {
  const { commands, notRun } = only(PHASE_6);
  assert.equal(commands.length, 2, `expected 2 commands, got ${commands.length}: ${JSON.stringify(notRun)}`);
  assert.match(commands[0], /^cd \S+ && PHASE_CONSOLE_TEST_ROOT=\S+ node --test/);
  // The continuation is rejoined into one command, not three fragments.
  assert.match(commands[1], /git ls-files \| grep -v .* \| xargs grep -nliE .* ; echo/);
  assert.equal(notRun.length, 0, 'nothing here needs a person');
});

/**
 * The OTHER real shape: every command a 2-space sub-bullet under the label,
 * `**Verify in:**` nested among them. This is the body `labelledBullets` now
 * hands over for such plans (it used to hand over '' and park the run). The
 * un-backticked Verify-in line is prose to the extractor; only the commands
 * are candidates.
 */
test('a bullet-list verification body extracts its commands and nothing else', () => {
  const body = [
    '- **Verify in:** services/billing-api',
    '- `task audit:schema`',
    '- `.venv/bin/python -m pytest tests/unit -q`',
  ].join('\n');
  const { commands, notRun } = only(body);
  assert.deepEqual(commands, ['task audit:schema', '.venv/bin/python -m pytest tests/unit -q']);
  assert.equal(notRun.length, 0, 'the nested Verify-in line is not a person-check');
});

test('a line continued with a backslash is one command, not two', () => {
  const { commands } = only('```bash\nnpm test \\\n  --silent\n```');
  assert.deepEqual(commands, ['npm test --silent']);
});

test('an escaped backslash at end of line does not continue', () => {
  // `printf 'a\\'` ends in a literal backslash; the next line is its own command.
  const { commands } = only("```bash\nprintf 'a\\\\'\necho done\n```");
  assert.deepEqual(commands, ["printf 'a\\\\'", 'echo done']);
});

test('a line ending in a bare pipe or && continues too', () => {
  assert.deepEqual(only('```bash\ngit ls-files |\n  wc -l\n```').commands, ['git ls-files | wc -l']);
  assert.deepEqual(only('```bash\nnpm test &&\n  npm run lint\n```').commands, ['npm test && npm run lint']);
});

test('a blank line inside a continued command does not end it', () => {
  const { commands } = only('```bash\n\n# a comment\nnpm test\n\ntask lint\n```');
  assert.deepEqual(commands, ['npm test', 'task lint']);
});

test('tilde fences and CRLF are read like any other fence', () => {
  assert.deepEqual(only('~~~bash\nnpm test\n~~~').commands, ['npm test']);
  assert.deepEqual(only('```bash\r\nnpm test\r\n```').commands, ['npm test']);
  // A lang tag carrying attributes used to fall through to the inline scanner,
  // which then paired the block's backticks arbitrarily.
  assert.deepEqual(only('```bash title="check"\nnpm test\n```').commands, ['npm test']);
});

/* ------------------------------------------------------------------ *
 * The second regression: a bullet nobody could run, written by a
 * plan that had spelled its command out perfectly
 * ------------------------------------------------------------------ */

/**
 * Verbatim shape of `console-operability` §Phase 1, which produced "2 checks
 * only you can make" on run `dc3d6d25` — a wrapped command and a notification
 * category being named in a sentence. A person confirmed both; `ran: 0`.
 */
const WRAPPED = [
  '`cd ~/.local/skills/console/viewer && npm test && npm run test:client &&',
  'npm run typecheck:client && npm run build && npm run check:dist`. Manual: run the console against a',
  'scratch root, touch a plan file → no inbox row; enable `changed`, touch again → row appears.',
].join('\n');

test('a command wrapped by the markdown is one command, not a fragment', () => {
  const { commands, notRun } = only(WRAPPED);
  assert.equal(commands.length, 1, `expected 1 command, got: ${JSON.stringify(notRun)}`);
  assert.equal(
    commands[0],
    'cd ~/.local/skills/console/viewer && npm test && npm run test:client && '
    + 'npm run typecheck:client && npm run build && npm run check:dist',
  );
  // …and `changed` is the prose naming a thing, not a check anybody owes.
  assert.deepEqual(notRun, []);
});

test('a backticked name beside real commands is a citation, not a check', () => {
  const bullet = '`npm test` covers the new `test/terminal*.test.ts` suite and `POST /api/prefs`, '
    + 'per `server/terminal.ts`.';
  const { commands, notRun } = only(bullet);
  assert.deepEqual(commands, ['npm test']);
  assert.deepEqual(notRun, [], 'names are not unmet verification steps');
});

test('a bullet that is ONLY names still says nothing was proven', () => {
  // The same spans with no command beside them: phase 2 of that plan. Dropping
  // these silently would report an unverified phase as cleanly verified.
  const { commands, notRun } = only('plus new node tests (`test/terminal*.test.ts`, route test).');
  assert.deepEqual(commands, []);
  assert.equal(notRun.length, 1);
  assert.match(notRun[0].reason, /not a recognised command/);
});

test('a file being named is never handed to bash', () => {
  // `bash -c 'test/agent.test.ts'` is exit 126 — a phase halted for a plan that
  // was only being descriptive. The instruction forms still run.
  assert.deepEqual(runs('test/agent.test.ts'), []);
  assert.match(held('test/agent.test.ts')[0].reason, /names a file rather than a command/);
  assert.deepEqual(runs('node --test test/agent.test.ts'), ['node --test test/agent.test.ts']);
  assert.deepEqual(runs('scripts/check.sh'), ['scripts/check.sh']);
  // One word, but unmistakably an instruction — and one only a person should run.
  assert.match(held('./deploy.sh')[0].reason, /changes state/);
});

/* ------------------------------------------------------------------ *
 * Every segment must pass
 * ------------------------------------------------------------------ */

test('`cd` is navigation, and the command after it is still judged', () => {
  assert.deepEqual(runs('cd viewer && npm test'), ['cd viewer && npm test']);
  assert.deepEqual(runs('(cd api && pytest -q)'), ['(cd api && pytest -q)']);
  // The `cd` no longer hides what follows it.
  assert.match(held('cd api && rm -rf build')[0].reason, /rm|mutates/);
});

test('a local verb no longer hides a remote write behind it', () => {
  // The hole: `REACHES_OUT` was keyed on the first token of the whole line, so
  // anything starting with an allowlisted local verb skipped the gate entirely.
  const reason = held('node --test x && curl -X POST https://example.com/deploy')[0].reason;
  assert.match(reason, /non-GET/);
  assert.match(reason, /person should run this/);

  assert.match(held("pytest -q; ssh box 'systemctl restart api'")[0].reason, /another machine/);
  assert.match(held("npm test && psql -c 'DELETE FROM orders'")[0].reason, /not demonstrably a read/);
});

test('an environment prefix no longer stands in for the command', () => {
  // `/^[A-Z_]+=/` marked this "known", then looked up its gate under the name
  // `FOO=1` — so nothing gated it, and it ran.
  assert.deepEqual(runs('FOO=1 npm test'), ['FOO=1 npm test']);
  assert.match(held('FOO=1 ./deploy.sh')[0].reason, /changes state/);
  assert.match(held('DEPLOY=1 ./scripts/ship-it.sh')[0].reason, /changes state/);
  // A script whose name promises nothing is still allowed.
  assert.deepEqual(runs('./run.sh'), ['./run.sh']);
  assert.deepEqual(runs('./scripts/check-parity.sh'), ['./scripts/check-parity.sh']);
});

test('an `export` line is a preamble, not a check and not a chore for a person', () => {
  // Observed live: a plan whose §Session budget says every node command is
  // prefixed `export PATH="$HOME/.nvm/.../bin:$PATH"` wrote that line above the
  // commands in every phase's §Verification. `export` is not in VERBS and
  // `headOf` only walks past a bare `FOO=bar cmd`, so each phase reported "a
  // person will be asked: export PATH=… — `export` is not a recognised
  // command" — three phases at a time, about a line that runs nothing.
  assert.deepEqual(runs('export PATH="$HOME/.nvm/versions/node/v24.13.1/bin:$PATH"'), []);
  assert.deepEqual(held('export PATH="$HOME/bin:$PATH"'), [], 'and nobody is asked about it');
  assert.deepEqual(runs('set -euo pipefail'), []);
  assert.deepEqual(held('set -euo pipefail'), []);

  // It must not swallow the command it was written to support.
  assert.deepEqual(
    runs('export PATH="/x/bin:$PATH" && npm test'),
    ['export PATH="/x/bin:$PATH" && npm test'],
  );

  // And the carve-out is narrow. A bare `export` runs nothing and says nothing,
  // and a verb that merely starts with the word is a different command.
  assert.match(held('export')[0].reason, /not a recognised command/);
  assert.match(held('exportfoo bar')[0].reason, /not a recognised command/);
  // `source` deliberately keeps refusing: it executes a file this cannot see.
  assert.ok(held('source ./env.sh').length, 'sourcing a file is not a preamble');
});

test('wrappers are seen through to the command they run', () => {
  assert.deepEqual(runs('timeout 30 npm test'), ['timeout 30 npm test']);
  assert.deepEqual(runs('timeout -k 5 30 npm test'), ['timeout -k 5 30 npm test']);
  assert.deepEqual(runs('nice -n 10 pytest -q'), ['nice -n 10 pytest -q']);
  assert.deepEqual(runs('env FOO=1 npm test'), ['env FOO=1 npm test']);
  assert.match(held('timeout 30 rm -rf build')[0].reason, /rm|mutates/);
});

test('xargs and bash -c are judged by what they run, not by their own names', () => {
  assert.deepEqual(runs("git ls-files | xargs grep -n 'TODO'"), ["git ls-files | xargs grep -n 'TODO'"]);
  assert.match(held('git ls-files | xargs rm -f')[0].reason, /rm|mutates/);
  assert.deepEqual(runs('bash -c "npm test"'), ['bash -c "npm test"']);
  assert.match(held('bash -c "rm -rf build"')[0].reason, /rm|mutates/);
});

test('docker compose run is a test suite, and docker compose up is not', () => {
  // The file's own header example. `REACHES_OUT.docker` only matched the
  // hyphenated spelling, so the modern one was always refused — which sends
  // every containerised plan's verification to a human.
  assert.deepEqual(
    runs('docker compose run --rm api pytest tests/unit -q'),
    ['docker compose run --rm api pytest tests/unit -q'],
  );
  assert.deepEqual(runs('docker-compose run --rm api pytest -q'), ['docker-compose run --rm api pytest -q']);
  assert.match(held('docker compose up -d')[0].reason, /read-only docker/);
  // The container is ephemeral; what runs inside it is still judged.
  assert.match(held('docker compose run --rm api rm -rf /data')[0].reason, /rm|mutates/);
});

/* ------------------------------------------------------------------ *
 * What it will not guess at
 * ------------------------------------------------------------------ */

test('structure it cannot take apart goes to a person, never to bash', () => {
  for (const command of [
    'echo "unbalanced',
    "echo 'also unbalanced",
    'echo $(rm -rf /tmp/x)',
    'diff <(sort a) <(sort b)',
  ]) {
    const notRun = held(command);
    assert.equal(runs(command).length, 0, command);
    assert.match(notRun[0].reason, /could not be read with confidence/, command);
  }

  // A backtick cannot survive an inline code span, so this one is written the
  // only way a plan could write it — inside a fence.
  const backtick = only('```bash\necho `whoami`\n```');
  assert.deepEqual(backtick.commands, []);
  assert.match(backtick.notRun[0].reason, /could not be read with confidence/);
});

test('the old guards still hold', () => {
  assert.match(held('… -m "not slow" -q')[0].reason, /continuation fragment/);
  assert.match(held('docs/plans/demo.md')[0].reason, /not a recognised/);
  assert.match(held('**Verification:**')[0].reason, /not a recognised/);
  assert.equal(only('targeted pytest + safe set; both green.').notRun[0].reason.includes('no command'), true);
  assert.match(held('x'.repeat(2_100))[0].reason, /implausibly long/);
});

test('a refusal names the part of the line that caused it', () => {
  // `not a recognised command (starts with "|")` told an operator nothing about
  // which of four fragments was the problem, or why.
  const reason = held('npm test && curl -X POST https://example.com/x')[0].reason;
  assert.match(reason, /curl -X POST/, 'the offending segment is quoted back');
});

/* ------------------------------------------------------------------ *
 * The two copies of the same policy
 * ------------------------------------------------------------------ */

test('MUTATION_DENY and GATE_CMD_DENY still say the same thing', () => {
  // `verify.ts` claims to be "kept in step with GATE_CMD_DENY in
  // phase-graph.sh" and was not: the shell copy had drifted by four clauses.
  // A comment cannot enforce itself, so this does.
  const here = dirname(fileURLToPath(import.meta.url));
  const ts = readFileSync(join(here, '../server/runner/verify.ts'), 'utf8');
  const sh = readFileSync(join(here, '../../scripts/phase-graph.sh'), 'utf8');

  const tsBlock = /const MUTATION_DENY = new RegExp\(([\s\S]*?)\n\);/.exec(ts)?.[1] ?? '';
  const shBlock = /GATE_CMD_DENY='([^']*)'/.exec(sh)?.[1] ?? '';
  assert.ok(tsBlock, 'MUTATION_DENY not found');
  assert.ok(shBlock, 'GATE_CMD_DENY not found');

  // Compare the verbs each names, which is the policy — not the two dialects of
  // character class they are written in.
  const verbs = (text: string) => new Set(
    (text.match(/[a-z]{2,}(?:\\s\+[a-z]+)?/g) ?? [])
      .filter((word) => !['new', 'regexp', 'space', 'alpha', 'true', 'false'].includes(word)),
  );
  const missing = [...verbs(tsBlock)].filter((word) => !verbs(shBlock).has(word));
  assert.deepEqual(missing, [], `phase-graph.sh is missing: ${missing.join(', ')}`);
});

/* ------------------------------------------------------------------ *
 * G4: gh, docker compose flags, export names, exit-code tables
 * ------------------------------------------------------------------ */

test('read-only gh passes; everything that writes, waits or posts goes to a person', () => {
  for (const command of [
    'gh run list --repo o/r --limit 5',
    'gh run view 123 --log',
    'gh pr checks 42',
    'gh pr status',
    'gh pr diff 42',
    'gh issue list --state open',
    'gh release view v1.2.3',
    'gh workflow list',
    'gh api repos/o/r/actions/runs -q ".workflow_runs[0].status"',
    'gh auth status',
  ]) {
    assert.deepEqual(runs(command), [command], command);
  }
  for (const [command, why] of [
    ['gh pr merge 42', /read-only gh subcommands/],
    ['gh release create v1.0.0', /read-only gh subcommands/],
    ['gh run cancel 123', /read-only gh subcommands/],
    ['gh run watch 123', /external clock/],
    ['gh pr checks 42 --watch', /external clock/],
    ['gh api repos/o/r/dispatches -X POST', /non-GET GitHub API request/],
    ['gh api graphql -f query=mutation', /non-GET GitHub API request/],
  ] as const) {
    assert.equal(runs(command).length, 0, command);
    assert.match(held(command)[0]?.reason ?? '', why, command);
  }
});

test('a keychain lookup is a read; one that prints or writes the secret goes to a person (#201)', () => {
  for (const command of [
    'security find-generic-password -s phase-console-npm-token',
    'security find-internet-password -s github.com -a me',
  ]) {
    assert.deepEqual(runs(command), [command], command);
  }
  for (const [command, why] of [
    ['security find-generic-password -s token -w', /prints the secret/],
    ['security find-generic-password -gs token', /prints the secret/],
    ['security add-generic-password -s token -a me', /read-only keychain lookups/],
    ['security dump-keychain -d', /read-only keychain lookups/],
    ['security delete-generic-password -s token', /mutates/],
  ] as const) {
    assert.equal(runs(command).length, 0, command);
    assert.match(held(command)[0]?.reason ?? '', why, command);
  }
});

test('compose-level flags no longer hide the subcommand from the gate', () => {
  // The backtracking bug: `-f` after `compose` made the captured subcommand
  // "compose", which is not in DOCKER_READ_ONLY — refusing a pure read.
  assert.deepEqual(
    runs('docker compose -f infra/compose.yml config'),
    ['docker compose -f infra/compose.yml config'],
  );
  assert.deepEqual(
    runs('docker compose --project-directory infra ps'),
    ['docker compose --project-directory infra ps'],
  );
  // The payload of a flagged `run` is still judged — a mutating inner command
  // must not ride in behind the flags.
  assert.equal(runs('docker compose -f infra/compose.yml run --rm api pytest -q').length, 1);
  assert.equal(runs('docker compose -f infra/compose.yml run --rm api rm -rf /data').length, 0);
  // And `up` stays refused with or without flags.
  assert.equal(runs('docker compose -f infra/compose.yml up -d').length, 0);
});

test('export with bare names is bash exporting VARIABLES, not a command with a prefix', () => {
  // `export A=1 npm` marks `npm` for export as a NAME and runs nothing — a
  // preamble, reported to nobody.
  const extraction = only('`export NODE_ENV=test npm`');
  assert.equal(extraction.commands.length, 0);
  assert.equal(extraction.notRun.length, 0);
  // The command shapes still work.
  assert.equal(runs('export NODE_ENV=test && npm test').length, 1);
  assert.deepEqual(runs('NODE_ENV=test npm test'), ['NODE_ENV=test npm test']);
});

test('backticked exit-code tables are citations, never commands or chores', () => {
  // `1` and `128 112 3 12 124` produced real "a person will be asked: 1 …"
  // cards on a live plan.
  const extraction = only('exit codes seen: `1`, `128 112 3 12 124`; check `npm test` stays green');
  assert.deepEqual(extraction.commands, ['npm test']);
  assert.equal(extraction.notRun.length, 0);
});

test('sleep is pacing the runner executes, not a check for a person', () => {
  // "docker compose up …; sleep 8; task test" is the standard preamble of a
  // containerised plan — and `sleep` unrecognised put "a check only you can
  // make" card on EVERY phase of a real trusted run, one of which held ~6h
  // overnight for a person to vouch for a pause.
  assert.deepEqual(runs('sleep 8'), ['sleep 8']);
  assert.equal(held('sleep 8').length, 0);
  // Judged per segment: the pause runs, the payload behind it is still judged
  // on its own.
  const mixed = only('`sleep 5 && npm test`');
  assert.deepEqual(mixed.commands, ['sleep 5 && npm test']);
});

/* ------------------------------------------------------------------ *
 * G1: the skip machinery — a missing lead is a fact about the machine
 * ------------------------------------------------------------------ */

test('resolveLead walks env prefixes and refuses paths', async () => {
  const { resolveLead } = await import('../server/runner/verify.ts');
  assert.equal(resolveLead('FOO=1 BAR=2 rg -c pattern .'), 'rg');
  assert.equal(resolveLead('pnpm test'), 'pnpm');
  assert.equal(resolveLead('./scripts/check.sh'), null);
  assert.equal(resolveLead(''), null);
  // A quoted env value with spaces walks to the real lead, never a word from
  // inside the quotes (#735).
  assert.equal(resolveLead('VERIFY_ONLY="checks schema-contract" task verify:local'), 'task');
  assert.equal(resolveLead("VERIFY_ONLY='a b' task verify:local"), 'task');
  assert.equal(resolveLead('FOO=1 BAR="two words" rg -c pattern .'), 'rg');
});

test('unresolvableLeads names exactly the leads no PATH dir can execute', async () => {
  const { unresolvableLeads } = await import('../server/runner/verify.ts');
  const missing = unresolvableLeads(
    ['pe-absent-xyz --check', 'git status', 'FOO=1 pe-absent-abc'],
    process.env.PATH,
    new Set(['cd']),
  );
  assert.deepEqual([...missing.keys()].sort(), ['pe-absent-abc', 'pe-absent-xyz']);
});

// The observed incident's shape exactly: `rg` is ALLOWLISTED (it passes the
// classifier) and absent from the machine's PATH (a shell function elsewhere).
// The probe is injected so the tests hold on machines that DO have ripgrep.
const rgAbsent = (lead: string) => lead !== 'rg';

test('verifyPhase skips a missing-lead command, runs the rest, and says so', async () => {
  const { verifyPhase } = await import('../server/runner/verify.ts');
  const summary = await verifyPhase(
    '- `rg -c "pattern" src`\n- `true`',
    { cwd: process.cwd(), canExecute: rgAbsent },
  );
  assert.equal(summary.ok, true);
  assert.equal(summary.ran.length, 1);
  assert.equal(summary.skipped?.length, 1);
  assert.equal(summary.skipped?.[0].lead, 'rg');
  assert.match(summary.reason, /1 command green; 1 skipped — unrunnable here \(rg\)/);
});

test('verifyPhase with EVERY lead missing is an unanswered question, not a failure verdict', async () => {
  const { verifyPhase } = await import('../server/runner/verify.ts');
  const summary = await verifyPhase(
    '- `rg -c "pattern" src`',
    { cwd: process.cwd(), canExecute: rgAbsent },
  );
  assert.equal(summary.ok, false);
  assert.equal(summary.ran.length, 0, 'nothing ran, so nothing "failed"');
  assert.match(summary.reason, /unrunnable here — leads not on the verification PATH: rg/);
  // The skips ride notRun so the runner's person-park owns them.
  assert.ok(summary.notRun.some((entry) => /rg -c/.test(entry.text)));
});

test('PHASE_CONSOLE_VERIFY_NO_SKIP=1 restores the old run-to-127 behaviour', async () => {
  const { verifyPhase } = await import('../server/runner/verify.ts');
  process.env.PHASE_CONSOLE_VERIFY_NO_SKIP = '1';
  try {
    const summary = await verifyPhase(
      '- `rg --version-definitely-not-a-flag`',
      { cwd: process.cwd(), canExecute: rgAbsent },
    );
    assert.equal(summary.ok, false);
    assert.equal(summary.ran.length, 1);
    assert.equal(summary.skipped, undefined);
  } finally { delete process.env.PHASE_CONSOLE_VERIFY_NO_SKIP; }
});

/* ------------------------------------------------------------------ *
 * 2026-09-18: the commands real plans write, and the wall around them
 *
 * Run f0da619a (many-plans-one-repo) halted at phase 2 on
 * `bats tests/unit/landing.bats …` — "written as prose" under
 * `Person-check: halt` — and its phase 18 held a second stop,
 * `git merge-base --is-ancestor main HEAD`, read as a merge. A survey of every
 * plan on the machine found the same class in `2>&1` (split on its `&`),
 * `2>/dev/null` (read as a write to `/`) and `! grep …` (40 hub lines). The
 * independent review of the fix found two holes beside them: a `$(…)` inside
 * double quotes was never judged, and a backgrounded `&` reported green
 * without waiting for the command it backgrounded.
 * ------------------------------------------------------------------ */

import * as verifyModule from '../server/runner/verify.ts';

test('the commands real plans write are commands', () => {
  for (const command of [
    'bats tests/unit/landing.bats tests/unit/directives.bats tests/unit/gates.bats',
    'git merge-base --is-ancestor main HEAD',
    'git merge-tree --write-tree main HEAD',
    'npm run -ws test -- --run 2>&1 | tail -5',
    'grep -q x f 2>/dev/null',
    'grep -q x f > /dev/null',
    'npm test >/dev/null 2>&1',
    'npm test &>/dev/null',
    'npm test |& tail -3',
    '! grep -q "readonly" src/a.ts',
    "bash -c '! grep -rn \"from app\" statepath/'",
    "test \"$(ls viewer/test/fixtures/spikes/*.md | wc -l | tr -d ' ')\" -ge 8",
    "test \"$(grep -c '30 min' references/conventions.md)\" = 0",
  ]) {
    assert.deepEqual(runs(command), [command], `${command} → ${JSON.stringify(held(command))}`);
  }
});

test('the wall around them still stands — and closes two holes', () => {
  const refused: [string, RegExp][] = [
    ['git merge main', /mutates/],
    ['git merge-file a b c', /mutates/],
    ['git checkout-index -a', /mutates/],
    ['git commit -m x', /mutates/],
    ['bash -c "git push"', /mutates/],
    // Global options between `git` and its verb used to hide the verb.
    ['git -C ../other push origin main', /mutates/],
    ['git --no-pager commit -m y', /mutates/],
    // A substitution inside double quotes is judged like any other command.
    ['echo "$(rm -rf /tmp/x)"', /mutates/],
    ['test "$(curl -X POST https://example.com/x)" = ok', /non-GET/],
    // A backgrounded command's exit code is never read, so it proves nothing.
    ['npm test &', /background/],
    ['npm test & npm run lint', /background/],
    // A negation negates; it does not launder.
    ['! rm -rf build', /mutates/],
    ['npm test > /etc/passwd', /mutates/],
    ['npm test &> /etc/x', /mutates/],
    ['grep x f > /dev/nullx', /mutates/],
  ];
  for (const [command, reason] of refused) {
    assert.deepEqual(runs(command), [], command);
    assert.match(held(command)[0]?.reason ?? '(nothing held)', reason, command);
  }
});

test('a negated command resolves to the command it negates', () => {
  // Otherwise the missing-binary check calls `!` a missing lead and SKIPS the
  // line — and a phase whose every line starts with `!` parks.
  assert.equal(verifyModule.resolveLead('! grep -q x f'), 'grep');
  assert.equal(verifyModule.resolveLead('FOO=1 grep -q x f'), 'grep');
});

test('a refusal carries its code, its lead and a fingerprint of the whole command', () => {
  const [item] = held('frobnicate --check tests/');
  assert.equal(item.code, 'unknown-lead');
  assert.equal(item.lead, 'frobnicate');
  assert.equal(item.approvable, true);
  assert.match(String(item.fp), /^[0-9a-f]{64}$/);
  // The fingerprint is of the whole command — never the 240-character display text.
  const long = `frobnicate ${'a'.repeat(300)}`;
  assert.notEqual(held(long)[0].fp, held(`${long}b`)[0].fp);
  // Markdown wrapping is not a different command.
  assert.equal(only('`frobnicate   --check\n  tests/`').notRun[0].fp, item.fp);
  // No other wall is approvable: only "not a command I know" is a click away.
  for (const [command, code] of [
    ['npm test && rm -rf build', 'mutates'],
    ['curl -X POST https://example.com/deploy', 'reaches-out'],
    ['echo $(whoami)', 'unreadable'],
    ['npm test &', 'background'],
    ['docs/plans/demo.md', 'names-file'],
  ] as const) {
    const [refusal] = held(command);
    assert.equal(refusal.code, code, command);
    assert.equal(refusal.approvable, false, command);
  }
  assert.equal(only('run the suite by hand and eyeball it').notRun[0].code, 'prose');
});

test('an approval runs that exact command, relaxes nothing else, and a waiver sets one aside', () => {
  const { commandFingerprint } = verifyModule as unknown as { commandFingerprint: (text: string) => string };
  const fp = commandFingerprint('frobnicate --check tests/');
  const approve = new Set([fp]);
  assert.deepEqual(
    extractCommands('`frobnicate --check tests/`', 'verify', { approve }).commands,
    ['frobnicate --check tests/'],
  );
  // The approval is of THAT text: one more flag is another command.
  assert.deepEqual(extractCommands('`frobnicate --check tests/ --fix`', 'verify', { approve }).commands, []);
  // It relaxes "is this a command I know" and nothing else.
  const withRm = 'frobnicate --check tests/ && rm -rf build';
  assert.match(
    extractCommands(`\`${withRm}\``, 'verify', { approve: new Set([commandFingerprint(withRm)]) }).notRun[0].reason,
    /mutates/,
  );
  const post = 'curl -X POST https://example.com/deploy';
  assert.match(
    extractCommands(`\`${post}\``, 'verify', { approve: new Set([commandFingerprint(post)]) }).notRun[0].reason,
    /non-GET/,
  );
  // A waiver: not run, not asked about, and still on the record.
  const out = extractCommands('`frobnicate --check tests/` then `npm test`', 'verify', { waive: new Set([fp]) });
  assert.deepEqual(out.commands, ['npm test']);
  assert.deepEqual(out.notRun, []);
  assert.equal(out.waived?.[0]?.fp, fp);
});

test('an approval relaxes only a real program the runner does not know — never prose, a name or a file', () => {
  // Defense in depth: the service admits only approvable fingerprints, but the
  // extractor must not depend on it — an fp that reached it anyway (a stale
  // run file, a bug upstream) must not turn prose into something bash runs.
  for (const text of ['!grep x', '**Verification:**', 'docs/plans/demo.md', 'changed']) {
    const out = extractCommands(`\`${text}\``, 'verify', { approve: new Set([verifyModule.commandFingerprint(text)]) });
    assert.deepEqual(out.commands, [], text);
  }
});

/* ------------------------------------------------------------------ *
 * The leads a plan's author is told (one-pool phase 27, #310)
 * ------------------------------------------------------------------ */

test('VX-LEADS (#310): every lead the author\'s prompt names is one the runner recognises, and shasum/cmp are not', () => {
  assert.ok(VERIFY_LEADS.length > 40, 'the whole table, not a sample');
  assert.deepEqual([...VERIFY_LEADS], [...VERIFY_LEADS].sort(), 'sorted, as the prompt says them');
  for (const lead of VERIFY_LEADS) {
    const unknown = held(`${lead} x`).filter((one) => one.code === 'unknown-lead');
    assert.deepEqual(unknown, [], `${lead} is recognised as a lead`);
  }
  // The two the Solve author reached for (job 4145220a5d71): refused by lead, so never named.
  for (const lead of ['shasum', 'cmp']) {
    assert.ok(!VERIFY_LEADS.includes(lead), `${lead} is not offered`);
    assert.ok(held(`${lead} a b`).some((one) => one.code === 'unknown-lead'), `${lead} is refused as an unknown lead`);
  }
});

test('ANSI-C quoting is one word to the reader, as it is to bash (#392)', () => {
  // `$'a b'` is ONE word; the old reader split it at the space.
  const read = verifyModule.segments("echo $'a b'");
  assert.ok('parts' in read);
  assert.deepEqual(read.parts, ["echo $'a b'"]);
  assert.deepEqual(verifyModule.tokenize("echo $'a b'"), ['echo', 'a b']);
  // Inside `$'…'` a backslash escapes the quote: `\'` does not end the word,
  // so the `;` after it is data, not a second command.
  assert.deepEqual(verifyModule.tokenize("echo $'x\\' ; rm -rf y'"), ['echo', "x' ; rm -rf y"]);
  const quoted = verifyModule.segments("echo $'x\\' ; rm -rf y'");
  assert.ok('parts' in quoted);
  assert.equal(quoted.parts.length, 1);
  // The locale form `$"…"` reads as `"…"`.
  assert.deepEqual(verifyModule.tokenize('echo $"a b"'), ['echo', 'a b']);
  // And the hole the issue names closes: the `;` AFTER the closing quote is a
  // separator, so `rm -rf y` is judged — and refused — on its own.
  assert.deepEqual(runs("echo $'x\\' ;' ; rm -rf y"), []);
  assert.match(held("echo $'x\\' ;' ; rm -rf y")[0]?.reason ?? '(nothing held)', /mutates/);
  // An unclosed ANSI-C quote cannot be read, so it is refused.
  assert.deepEqual(runs("echo $'unclosed"), []);
});

test('the ANSI-C reader fails closed where it would read differently from bash (#392)', () => {
  // An escape the reader does not decode exactly is refused, never guessed at.
  for (const command of ["echo $'\\x27' ; rm -rf y", "echo $'\\047'", "echo $'\\u0027'", "echo $'\\cA'"]) {
    assert.ok('refusal' in verifyModule.segments(command), command);
    assert.deepEqual(runs(command), [], command);
  }
  // `$$` is the shell's pid: the quote after it is a plain single quote, so the
  // `\'` inside does not escape it and `; rm -rf y` is a second command.
  assert.deepEqual(verifyModule.tokenize("echo $$'a'"), ['echo', '$$a']);
  assert.deepEqual(runs("echo $$'x\\' ; rm -rf y'"), []);
});
