/**
 * No second run of a red the baseline already had (console hotfix 2, #657).
 *
 * The verdict's one recorded retry exists to rescue a flaky red. A red that
 * the phase's baseline already had the same way cannot be rescued into a
 * different verdict: a second red is inherited, a second green passes, and
 * either way the phase passes. Measured over a week: 68 of 76 retries gave
 * the same red (41.9 h of heavy seats); on one repository's gate, 27 of 27.
 *
 *   RI-1  a red the baseline had the same way runs ONCE
 *   RI-2  a red the baseline did not have is retried once, as before
 *   RI-3  a red with a failure of the phase's own beside the inherited one is retried
 *   RI-4  a line the clock cut is retried at twice its limit and never asked
 *   RI-5  through the runner: the inherited red passes on one run, unjournalled;
 *         a red of the phase's own is retried, `phase.verify-retry` journalled
 *
 * And a retry the clock cut never clears the red before it (#688): pe-hub's
 * steady-console P14 failed six tests in 75 minutes, its retry was cut at 90,
 * and the verdict read "timed out after 1h 30m, twice — its clock cut it, not
 * a red" — one red, one cut — and parked instead of re-opening the phase.
 *
 *   RI-6  red, then a cut retry: the red stands — `broke`, its failures named,
 *         the ledger's row; through the runner the phase re-opens, no `phase.verify-timeout`
 *   RI-7  cut, then a cut retry: unchanged — `timedOut`, "twice", the `verify-timeout` park
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { unattributedActor } from '../server/actor.ts';
import { Runner } from '../server/runner/runner.ts';
import { verdictRows, verificationVerdict, verifyPhase, type VerifyOptions } from '../server/runner/verify.ts';
import type { RunState, VerifyBaseline, VerifySummary } from '../server/runner/state.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { splitReds } from '../server/runner/verify-ledger.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  TRASH.push(dir);
  return dir;
}

/**
 * A line that counts its runs and fails the named tests — `fails` per run,
 * the last entry repeating — as TAP `not ok` lines the verifier reads. A
 * `'cut'` run outlives any clock a test gives it.
 */
function countingLine(dir: string, fails: (string[] | 'cut')[]): string {
  const body = (ids: string[] | 'cut'): string => (ids === 'cut'
    ? 'exec node -e "setTimeout(() => {}, 5000)"'
    : ids.length ? `${ids.map((id, n) => `echo "not ok ${n + 1} - ${id}"`).join('; ')}; exit 1` : 'exit 0');
  const cases = fails.map((ids, index) => `  ${index + 1}) ${body(ids)} ;;`).join('\n');
  writeFileSync(join(dir, 'line.sh'), `here="$(dirname "$0")"\necho ran >> "$here/runs.txt"\nn=$(wc -l < "$here/runs.txt" | tr -d ' ')\ncase "$n" in\n${cases}\n  *) ${body(fails[fails.length - 1]!)} ;;\nesac\n`);
  return 'bash line.sh';
}
type BaselineLine = VerifyBaseline['commands'][number];

const runsOf = (dir: string): number =>
  (existsSync(join(dir, 'runs.txt')) ? readFileSync(join(dir, 'runs.txt'), 'utf8').split('\n').filter(Boolean).length : 0);

/** A baseline line for `command`: red on `failures`, or green with none. */
const baseline = (command: string, failures: string[]): BaselineLine[] => [failures.length
  ? { command, ok: false, code: 1, failures, from: 'measured' }
  : { command, ok: true, code: 0, from: 'measured' }];

/** The verdict's own rule, as the runner passes it. */
const retryRedOver = (lines: BaselineLine[], asked: string[]): VerifyOptions['retryRed'] => (row) => {
  asked.push(row.command);
  return splitReds([row], lines).own.length > 0;
};

test('RI-1: a red the baseline had the same way runs ONCE — the retry could not change the verdict', async () => {
  const dir = scratch('pc-ri1-');
  const command = countingLine(dir, [['suite › a']]);
  const asked: string[] = [];
  const retries: number[] = [];
  const summary = await verifyPhase(`\`${command}\``, {
    cwd: dir, timeoutMs: 60_000, retryRed: retryRedOver(baseline(command, ['suite › a']), asked),
    onRetry: (_line, attempt) => retries.push(attempt),
  });
  assert.equal(runsOf(dir), 1, 'run once');
  assert.deepEqual(summary.ran.map((row) => Boolean(row.retry)), [false], 'no retry row');
  assert.deepEqual(summary.ran[0]!.failures, ['suite › a'], 'the verifier read the failing test by name');
  assert.deepEqual(asked, [command], 'the caller was asked once');
  assert.deepEqual(retries, [], 'and no retry was announced');
  assert.equal(splitReds([summary.ran[0]!], baseline(command, ['suite › a'])).own.length, 0, 'the verdict reads it inherited');
});

test('RI-2: a red the baseline did not have is retried once, as before — and the retry is announced', async () => {
  const dir = scratch('pc-ri2-');
  const command = countingLine(dir, [['suite › a']]);
  const retries: [number, number][] = [];
  const summary = await verifyPhase(`\`${command}\``, {
    cwd: dir, timeoutMs: 60_000, retryRed: retryRedOver(baseline(command, []), []),
    onRetry: (_line, attempt, limitMs) => retries.push([attempt, limitMs]),
  });
  assert.equal(runsOf(dir), 2, 'a baseline that was green: the red is the phase\'s, retried once');
  assert.deepEqual(summary.ran.map((row) => Boolean(row.retry)), [false, true]);
  assert.deepEqual(retries, [[2, 60_000]], 'the retry runs under the line\'s own limit');
});

test('RI-3: a red with a failure of the phase\'s own beside the inherited one is retried', async () => {
  const dir = scratch('pc-ri3-');
  const command = countingLine(dir, [['suite › a', 'suite › b']]);
  const summary = await verifyPhase(`\`${command}\``, {
    cwd: dir, timeoutMs: 60_000, retryRed: retryRedOver(baseline(command, ['suite › a']), []),
  });
  assert.equal(runsOf(dir), 2, '`suite › b` is the phase\'s own: the retry may rescue it');
  assert.deepEqual(summary.ran.map((row) => Boolean(row.retry)), [false, true]);
});

test('RI-4: a line the clock cut is retried at twice its limit — never asked, whatever the baseline had', async () => {
  const dir = scratch('pc-ri4-');
  writeFileSync(join(dir, 'slow.sh'), 'echo ran >> "$(dirname "$0")/runs.txt"\nexec node -e "setTimeout(() => {}, 5000)"\n');
  const command = 'bash slow.sh';
  const asked: string[] = [];
  const retries: [number, number][] = [];
  const summary = await verifyPhase(`\`${command}\``, {
    cwd: dir, timeoutFor: () => 400, retryRed: retryRedOver(baseline(command, ['*']), asked),
    onRetry: (_line, attempt, limitMs) => retries.push([attempt, limitMs]),
  });
  assert.equal(runsOf(dir), 2, 'a cut line is run again');
  assert.equal(summary.ran[0]!.timedOut, true);
  assert.deepEqual(retries, [[2, 800]], 'at twice its limit');
  assert.deepEqual(asked, [], 'a cut proves only "longer than the limit": the baseline is not asked');
});

/* ------------------------------------------------------------------ *
 * Through the runner: the verdict's rule, the record and the journal
 * ------------------------------------------------------------------ */

function harness(fails: (string[] | 'cut')[]): { root: string; scriptsDir: string; command: string } {
  const root = scratch('pc-ri5-');
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done-*\nruns.txt\n');
  const command = countingLine(root, fails);
  writeFileSync(join(scriptsDir, 'phase-graph.sh'), `#!/bin/bash
S="${root}"
case "$2" in
  --memory-block)
    if [ -f "$S/.done-1" ]; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { root, scriptsDir, command };
}

function journal(root: string, state: RunState): { event: string; phase?: number; data: Record<string, unknown> }[] {
  const file = journalFile(root, state.slug, state.id);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function runOnce(fails: (string[] | 'cut')[], baselineFails: string[], clockMs?: number) {
  const h = harness(fails);
  let spawns = 0;
  // The Runs page's lane for phase 1, read as each line starts and as its retry starts.
  const lanes: { at: 'start' | 'retry'; attempt?: number; commandStartedAt: string }[] = [];
  const lane = (at: 'start' | 'retry') => {
    const entry = (runner as unknown as { state: RunState | null }).state?.verifying?.['1'];
    if (entry && entry.purpose === 'verify') lanes.push({ at, attempt: entry.attempt, commandStartedAt: entry.commandStartedAt });
  };
  const runner: Runner = new Runner({
    scriptsDir: h.scriptsDir,
    verifyBaseline: () => true,
    spawn: async () => {
      spawns += 1;
      writeFileSync(join(h.root, '.done-1'), '');
      return {
        signal: { subtype: 'success' as const, code: 0, text: 'done' },
        sessionId: `sid-${spawns}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
      };
    },
    verify: async (text: string, opts: VerifyOptions): Promise<VerifySummary> => {
      if (opts.purpose === 'baseline') {
        return baselineFails.length
          ? {
            ok: false, reason: `\`${h.command}\` exited 1`, notRun: [],
            ran: [{
              command: h.command, ok: false, code: 1, ms: 5, failures: baselineFails,
              output: baselineFails.map((id, n) => `not ok ${n + 1} - ${id}`).join('\n'),
            }],
          }
          : { ok: true, reason: '1 command green', notRun: [], ran: [{ command: h.command, ok: true, code: 0, ms: 5, output: '' }] };
      }
      return verifyPhase(text, {
        ...opts,
        // A short clock, so a test can cut a line the way the console's own does.
        ...(clockMs ? { timeoutFor: () => clockMs } : {}),
        onStart: (command, index, total) => { opts.onStart?.(command, index, total); lane('start'); },
        onRetry: (command, attempt, limitMs) => { opts.onRetry?.(command, attempt, limitMs); lane('retry'); },
      });
    },
    verificationText: () => `\`${h.command}\``,
  } as never);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going', actor: unattributedActor('test') });
  await runner.wait();
  return { state, runs: runsOf(h.root), events: journal(h.root, state), lanes, spawns };
}

test('RI-5: through the runner, a red the baseline had passes inherited on ONE run, with no retry journalled', async () => {
  const { state, runs, events } = await runOnce([['suite › a']], ['suite › a']);
  assert.equal(runs, 1, 'the verdict ran the line once');
  assert.equal(state.phases['1']!.status, 'done', 'and the phase passed: its only red was inherited');
  assert.equal(events.some((row) => row.event === 'phase.verify-retry'), false, 'no retry, so none journalled');
});

test('RI-5: through the runner, a red of the phase\'s own is retried — `phase.verify-retry` journalled — and a green retry passes it', async () => {
  const { state, runs, events, lanes } = await runOnce([['suite › a'], []], []);
  assert.equal(runs, 2, 'the red was the phase\'s own: run again');
  assert.deepEqual(lanes.map((row) => [row.at, row.attempt]), [['start', undefined], ['retry', 2]], 'the Runs page shows the retry as attempt 2');
  assert.ok(lanes[1]!.commandStartedAt >= lanes[0]!.commandStartedAt, 'with its own start: the line\'s clock starts again');
  assert.equal(state.phases['1']!.status, 'done', 'the retry was green');
  const retry = events.find((row) => row.event === 'phase.verify-retry');
  assert.ok(retry, 'the retry is journalled');
  assert.equal(retry!.phase, 1);
  assert.equal(retry!.data.attempt, 2);
  assert.equal(typeof retry!.data.limitMs, 'number');
  assert.equal(retry!.data.command, 'bash line.sh');
});

test('RI-6 (#688): a red whose retry the clock cuts stays a red — the cut neither confirms nor clears it', async () => {
  const dir = scratch('pc-ri6-');
  const command = countingLine(dir, [['suite › a', 'suite › b'], 'cut']);
  const summary = await verifyPhase(`\`${command}\``, { cwd: dir, timeoutFor: () => 400 });
  assert.equal(runsOf(dir), 2, 'run, then its one retry');
  assert.deepEqual(summary.ran.map((row) => [Boolean(row.retry), row.code, Boolean(row.timedOut)]), [[false, 1, false], [true, 124, true]],
    'both attempts stay on the record');
  assert.equal(summary.ok, false);
  assert.match(summary.reason, /^`bash line\.sh` exited 1; its retry was cut after .+ — a cut neither confirms nor clears a red, so the red stands$/);
  assert.doesNotMatch(summary.reason, /twice|not a red$/, 'one red and one cut are not "timed out, twice"');
  assert.equal(summary.timedOut, undefined, 'nothing reads as cut');
  const verdict = verificationVerdict(summary.ran);
  assert.deepEqual(verdict.broke.map((row) => row.failures), [['suite › a', 'suite › b']], 'the red is the verdict, its failures named');
  assert.deepEqual(verdict.timedOut, [], 'and the cut is not one');
  assert.deepEqual(verdictRows(summary.ran).map((row) => row.code), [1], 'the ledger and the gates read the red');
});

test('RI-6 (#688): through the runner, red then a cut retry is a red verdict — charged, never the `verify-timeout` park', async () => {
  const { state, events, spawns } = await runOnce([['suite › a'], 'cut'], [], 400);
  const verdicts = events.filter((row) => row.event === 'phase.verify');
  assert.equal(verdicts[0]?.data.ok, false, 'the verdict is red');
  assert.match(String(verdicts[0]?.data.reason), /exited 1; its retry was cut after .+ so the red stands$/);
  assert.ok(events.some((row) => row.event === 'phase.verification-failed'), 'the phase failed its verification');
  assert.ok(events.some((row) => row.event === 'run.failure-charged'), 'and the red is charged, as a red is');
  assert.equal(events.some((row) => row.event === 'phase.verify-timeout'), false, 'no `verify-timeout`: it was not "cut twice"');
  assert.equal(state.phases['1']!.status, 'failed', 'never parked "not a red" for a person to close done');
  assert.equal(spawns, 1);
});

test('RI-7: a cut, then a cut retry, is unchanged — `timedOut`, "twice", and the `verify-timeout` park', async () => {
  const dir = scratch('pc-ri7-');
  const command = countingLine(dir, ['cut']);
  const summary = await verifyPhase(`\`${command}\``, { cwd: dir, timeoutFor: () => 300 });
  assert.equal(runsOf(dir), 2);
  assert.match(summary.reason, /timed out after .+, twice — its clock cut it, not a red$/);
  const verdict = verificationVerdict(summary.ran);
  assert.equal(verdict.broke.length, 0);
  assert.deepEqual(verdict.timedOut.map((row) => Boolean(row.retry)), [true], 'the second cut is the verdict');

  const through = await runOnce(['cut'], [], 300);
  assert.ok(through.events.some((row) => row.event === 'phase.verify-timeout'), 'parked `verify-timeout`, as before');
  assert.equal(through.events.some((row) => row.event === 'run.failure-charged'), false, 'never charged: a cut is not a red');
  assert.equal(through.state.phases['1']!.status, 'parked');
});
