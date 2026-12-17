/**
 * A line already measured is not measured again (control-tower phase 105,
 * #190 ask 3).
 *
 * `lastRunOn` reused only the PLAN's own ledger rows. On the hub console every
 * tb phase of ai-builder-v7 re-measured tb `main`'s `task verify:local` — the
 * same tree, the same command, the same machine — because each plan keeps its
 * own ledger and a baseline read only one of them.
 *
 * BL-2  a line measured on the same repository tree hash, command and
 *       environment digest, in the same directory of that repository, by ANY
 *       phase or run of this console is reused for a baseline — named as reused
 *       with its source run and age; a stale measurement, one taken under
 *       another environment or in another directory, is not
 *
 * And it looks again when its turn comes (verify-slowness item 9, RC3: 17.7
 * hours a week of repeat runs). The ledgers were read once, before a line's
 * seat wait of an hour or more, so a run that landed meanwhile was run again —
 * and two baselines of one key at once ran it twice, side by side.
 *
 * BL-9  `verifyPhase`'s `skip`: a line answered without running is a `notRun`
 *       entry with the reason, never a row of `ran`; a run of the key that
 *       landed while the line waited is reused (`late: 'landed'`), never run;
 *       two baselines of one key at once share ONE run (`late: 'twin'`)
 *
 * And it keys on the Setup that can move a measurement, and nothing else
 * (steady-console phase 20, #697). The key hashed a phase's whole `Setup:`
 * text, so two tb phases whose Setup differed only in an install line measured
 * one tree's `task verify:local` twice — a suite that brings up its own
 * services, which no install line can change.
 *
 * BL-10 the reuse key leaves Setup out for the full-suite verbs that bring up
 *       their own services (`task verify:local`, `npm run verify:local`, `yarn
 *       verify:local`, `pnpm verify:local`) and otherwise hashes only the Setup
 *       lines that start a service; a verdict's green run of such a verb stands
 *       in for the next phase's baseline on the same tree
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
import { lineEnvDigest } from '../server/runner/runner-attempt.ts';
import { foldCommand, verifyEnvDigest, verifyPhase, type VerifyOptions } from '../server/runner/verify.ts';
import type { RunState, VerifySummary } from '../server/runner/state.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { workingTreeOf } from '../server/runner/worktree.ts';
import {
  appendLedger, BASELINE_REUSE_MAX_AGE_MS, baselineLineWords, readConsoleLedgers, reusableRun, verificationsFile,
  type LedgerRow,
} from '../server/runner/verify-ledger.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

const TEST = 'npm test';
const HOUR = 60 * 60_000;

function harness(): { root: string; scriptsDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'pc-bl2-'));
  TRASH.push(root);
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, 'src.txt'), 'the work\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done-*\n');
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
  return { root, scriptsDir };
}

function journal(root: string, state: RunState): { event: string; phase?: number; data: Record<string, unknown> }[] {
  const file = journalFile(root, state.slug, state.id);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

const green = (): VerifySummary => ({
  ok: true, reason: '1 command green', notRun: [], ran: [{ command: TEST, ok: true, code: 0, ms: 5, output: '' }],
});

/** A runner whose verifier records which purposes it was asked for. */
function runnerFor(h: { root: string; scriptsDir: string }) {
  const purposes: string[] = [];
  const runner = new Runner({
    scriptsDir: h.scriptsDir,
    verifyBaseline: () => true,
    spawn: async () => {
      writeFileSync(join(h.root, '.done-1'), '');
      return {
        signal: { subtype: 'success' as const, code: 0, text: 'done' },
        sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
      };
    },
    verify: async (_text: string, opts: VerifyOptions) => {
      purposes.push(opts.purpose ?? 'verify');
      return green();
    },
    verificationText: () => `\`${TEST}\``,
  } as never);
  return { runner, purposes };
}

/** A ledger row as this console writes one now: tree, command, environment digest and directory. */
const row = (fields: Partial<LedgerRow>): LedgerRow => ({
  type: 'verification', slug: 'other', phase: 4, run: 'run-other', at: new Date(Date.now() - HOUR).toISOString(),
  kind: 'verify', command: foldCommand(TEST), code: 0, ms: 5, ok: true, env: verifyEnvDigest({}), dir: '', ...fields,
});

/* ------------------------------------------------------------------ *
 * The rule, alone
 * ------------------------------------------------------------------ */

test('BL-2: the reusable run is the newest one on the same tree, command, environment and directory — never a stale one', () => {
  const now = Date.parse('2026-10-03T12:00:00.000Z');
  const env = verifyEnvDigest({});
  const at = (hoursAgo: number) => new Date(now - hoursAgo * HOUR).toISOString();
  const key = { command: TEST, tree: 't1', env, dir: '', now };
  const rows: LedgerRow[] = [
    row({ run: 'older', tree: 't1', at: at(5) }),
    row({ run: 'newer', tree: 't1', at: at(2) }),
    row({ run: 'other-tree', tree: 't2', at: at(1) }),
    row({ run: 'other-env', tree: 't1', at: at(1), env: 'f'.repeat(16) }),
    row({ run: 'other-dir', tree: 't1', at: at(1), dir: 'viewer' }),
    row({ run: 'cut', tree: 't1', at: at(1), timedOut: true, ok: false, code: 124 }),
  ];
  assert.equal(reusableRun(rows, key)?.run, 'newer');
  assert.equal(reusableRun([row({ run: 'stale', tree: 't1', at: at(BASELINE_REUSE_MAX_AGE_MS / HOUR + 1) })], key), undefined,
    'a measurement older than the freshness bound is not reused');
  const legacy = row({ run: 'legacy', tree: 't1', at: at(1) });
  delete legacy.env;
  assert.equal(reusableRun([legacy], key), undefined, 'a row that names no environment cannot vouch for this one');
});

test('BL-2: the environment digest moves with what the commands run under', () => {
  const base = verifyEnvDigest({});
  assert.equal(verifyEnvDigest({}), base, 'stable for the same environment');
  assert.notEqual(verifyEnvDigest({ setupText: '`npm ci`' }), base, 'a Setup preamble is part of the environment');
  assert.notEqual(verifyEnvDigest({ env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=64' } }), base);
  assert.equal(verifyEnvDigest({ env: { ...process.env, PE_SESSION_ID: 'whatever' } }), base, 'a variable no command reads does not move it');
});

/* ------------------------------------------------------------------ *
 * Through the runner
 * ------------------------------------------------------------------ */

test('BL-2: a line ANOTHER plan of this console measured on the same tree is reused — named with its source run and age', async () => {
  const h = harness();
  const base = await workingTreeOf(h.root);
  assert.ok(base, 'the harness is a repository');
  const measuredAt = new Date(Date.now() - 2 * HOUR).toISOString();
  appendLedger(verificationsFile(h.root, 'other'), [row({ tree: base!.tree, head: base!.head, at: measuredAt })]);
  assert.equal(readConsoleLedgers(h.root).length, 1, 'the console-wide read sees the other plan\'s ledger');

  const { runner, purposes } = runnerFor(h);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' });
  await runner.wait();

  assert.deepEqual(purposes, ['verify'], 'nothing was measured at boarding: the other plan\'s run stood in');
  const line = state.phases['1']!.baseline?.commands[0];
  assert.equal(line?.from, 'reused');
  assert.equal(line?.by?.slug, 'other');
  assert.equal(line?.by?.run, 'run-other');
  assert.equal(line?.by?.phase, 4);
  assert.ok((line?.by?.ageMs ?? 0) >= 2 * HOUR - 60_000, 'its age is named');
  assert.match(baselineLineWords(line!), /^reused from other run run-other \(phase 4, 2h ago\)/);
  const entry = journal(h.root, state).find((r) => r.event === 'phase.verify-baseline');
  const from = (entry?.data.reusedFrom as { command: string; slug: string; run: string }[] | undefined) ?? [];
  assert.deepEqual(from.map((r) => [r.command, r.slug, r.run]), [[TEST, 'other', 'run-other']]);
});

test('BL-2: a measurement under another environment digest is NOT reused — the line is measured', async () => {
  const h = harness();
  const base = await workingTreeOf(h.root);
  appendLedger(verificationsFile(h.root, 'other'), [row({ tree: base!.tree, head: base!.head, env: '0'.repeat(16) })]);
  const { runner, purposes } = runnerFor(h);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' });
  await runner.wait();
  assert.ok(purposes.includes('baseline'), 'measured, not reused');
  assert.equal(state.phases['1']!.baseline?.commands[0]?.from, 'measured');
});

test('BL-2: a stale measurement is NOT reused — the line is measured', async () => {
  const h = harness();
  const base = await workingTreeOf(h.root);
  const stale = new Date(Date.now() - BASELINE_REUSE_MAX_AGE_MS - HOUR).toISOString();
  appendLedger(verificationsFile(h.root, 'other'), [row({ tree: base!.tree, head: base!.head, at: stale })]);
  const { runner, purposes } = runnerFor(h);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' });
  await runner.wait();
  assert.ok(purposes.includes('baseline'), 'measured, not reused');
  assert.equal(state.phases['1']!.baseline?.commands[0]?.from, 'measured');
});

test('BL-2: what the baseline measured is ledgered under its environment digest and directory, for the next reader', async () => {
  const h = harness();
  const { runner } = runnerFor(h);
  await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' });
  await runner.wait();
  const rows = readConsoleLedgers(h.root).filter((r) => r.kind === 'baseline');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.env, verifyEnvDigest({}));
  assert.equal(rows[0]!.dir, '');
});

/* ------------------------------------------------------------------ *
 * When its turn comes (verify-slowness item 9)
 * ------------------------------------------------------------------ */

test('BL-9: `skip` answers a line without running it — a `notRun` entry with the reason, never a row of `ran`', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-bl9-skip-'));
  TRASH.push(dir);
  writeFileSync(join(dir, 'a.sh'), 'echo ran >> ran-a.txt\n');
  writeFileSync(join(dir, 'b.sh'), 'echo ran >> ran-b.txt\n');
  const asked: string[] = [];
  const summary = await verifyPhase('- `bash a.sh`\n- `bash b.sh`', {
    cwd: dir,
    skip: async (command) => {
      asked.push(command);
      return command === 'bash a.sh' ? 'answered while it waited' : null;
    },
  });
  assert.deepEqual(asked, ['bash a.sh', 'bash b.sh'], 'asked once per line, before it runs');
  assert.equal(existsSync(join(dir, 'ran-a.txt')), false, 'the answered line never ran');
  assert.equal(existsSync(join(dir, 'ran-b.txt')), true, 'the other one did');
  assert.deepEqual(summary.ran.map((r) => r.command), ['bash b.sh'], 'nothing can read the answered line as a run');
  assert.deepEqual(summary.notRun, [{ text: 'bash a.sh', reason: 'answered while it waited' }]);
});

/**
 * One repository, one line: `bash line.sh`, which counts its runs in a file
 * OUTSIDE the repository — each baseline runs in its own clean checkout of the
 * boarding head — and, `held`, runs until the test says go (20 s at most).
 * Phase 1 of each plan in `slugs`, done once its session wrote `.done-<slug>`.
 */
function lateHarness(slugs: string[], held: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'pc-bl9-'));
  const counter = mkdtempSync(join(tmpdir(), 'pc-bl9-count-'));
  TRASH.push(root, counter);
  const go = join(counter, 'go');
  if (!held) writeFileSync(go, '');
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  for (const slug of slugs) writeFileSync(join(root, 'docs', 'plans', `${slug}.md`), `# ${slug}\n`);
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done-*\n');
  writeFileSync(join(root, 'line.sh'), `echo ran >> "${join(counter, 'runs.txt')}"
exec node -e "const fs = require('fs'); const t0 = Date.now(); const t = setInterval(() => { if (fs.existsSync('${go}') || Date.now() - t0 > 20000) clearInterval(t); }, 20)"
`);
  writeFileSync(join(scriptsDir, 'phase-graph.sh'), `#!/bin/bash
S="${root}"
case "$2" in
  --memory-block)
    if [ -f "$S/.done-$1" ]; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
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
  const runs = (): number => {
    const file = join(counter, 'runs.txt');
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).length : 0;
  };
  return { root, scriptsDir, command: 'bash line.sh', runs, go: () => writeFileSync(go, '') };
}

/**
 * A plan's runner whose BASELINE is the real `verifyPhase` — its `skip` and
 * `onDone` are the code under test — and whose verdict is green, unrun.
 */
function lateRunner(h: ReturnType<typeof lateHarness>, slug: string, hooks: {
  onBaselineStart?: () => void; summaries?: VerifySummary[];
} = {}) {
  return new Runner({
    scriptsDir: h.scriptsDir,
    verifyBaseline: () => true,
    spawn: async () => {
      writeFileSync(join(h.root, `.done-${slug}`), '');
      return {
        signal: { subtype: 'success' as const, code: 0, text: 'done' },
        sessionId: `sid-${slug}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
      };
    },
    verify: async (text: string, opts: VerifyOptions): Promise<VerifySummary> => {
      if (opts.purpose !== 'baseline') {
        return { ok: true, reason: '1 command green', notRun: [], ran: [{ command: h.command, ok: true, code: 0, ms: 5, output: '' }] };
      }
      const summary = await verifyPhase(text, {
        ...opts,
        onStart: (command, index, total) => { opts.onStart?.(command, index, total); hooks.onBaselineStart?.(); },
      });
      hooks.summaries?.push(summary);
      return summary;
    },
    verificationText: () => `\`${h.command}\``,
  } as never);
}

const within = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([
  promise, new Promise<T>((_, fail) => setTimeout(() => fail(new Error(`${what}: not within ${ms} ms`)), ms).unref()),
]);

test('BL-9: a run of the key that LANDED while the line waited stands in — read again when its turn comes, never run', async () => {
  const h = lateHarness(['demo'], false);
  const base = await workingTreeOf(h.root);
  assert.ok(base, 'the harness is a repository');
  const summaries: VerifySummary[] = [];
  // Another plan's run lands after this baseline read the ledgers, before its line's turn.
  const runner = lateRunner(h, 'demo', {
    summaries,
    onBaselineStart: () => appendLedger(verificationsFile(h.root, 'other'), [
      row({ command: foldCommand(h.command), tree: base!.tree, head: base!.head, at: new Date().toISOString() }),
    ]),
  });
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going', actor: unattributedActor('test') });
  await runner.wait();

  assert.equal(h.runs(), 0, 'the line never ran: the run that landed stood in');
  const line = state.phases['1']!.baseline?.commands[0];
  assert.equal(line?.from, 'reused');
  assert.equal(line?.late, 'landed');
  assert.equal(line?.by?.slug, 'other');
  assert.match(baselineLineWords(line!), /^reused from other run run-other \(phase 4, \d+ s ago; it landed while this line waited\) — green$/);
  assert.deepEqual(summaries[0]?.ran, [], 'not a row of `ran`');
  assert.match(summaries[0]?.notRun[0]?.reason ?? '', /it landed while this line waited/, 'the reason is on its `notRun` row');
  const entry = journal(h.root, state).find((r) => r.event === 'phase.verify-baseline');
  assert.equal(entry?.data.reused, 1);
  assert.equal(entry?.data.measured, 0);
  assert.equal((entry?.data.reusedFrom as { late?: string }[] | undefined)?.[0]?.late, 'landed');
});

test('BL-9: two baselines of one key at once share ONE run — the second, planned while the first runs, waits for its twin', async () => {
  const h = lateHarness(['first', 'second'], true);
  let firstStarted!: () => void;
  let secondStarted!: () => void;
  const firstRunning = new Promise<void>((resolve) => { firstStarted = resolve; });
  const secondAsking = new Promise<void>((resolve) => { secondStarted = resolve; });
  const first = lateRunner(h, 'first', { onBaselineStart: () => firstStarted() });
  const secondSummaries: VerifySummary[] = [];
  const second = lateRunner(h, 'second', { onBaselineStart: () => secondStarted(), summaries: secondSummaries });
  try {
    const firstState = await first.start({ slug: 'first', root: h.root, autonomy: 'keep-going', actor: unattributedActor('test') });
    await within(firstRunning, 15_000, 'the first baseline\'s line');
    const secondState = await second.start({ slug: 'second', root: h.root, autonomy: 'keep-going', actor: unattributedActor('test') });
    await within(secondAsking, 15_000, 'the second baseline\'s line');
    // Its turn has come and it is waiting on its twin; now let the twin finish.
    await new Promise((resolve) => setTimeout(resolve, 300));
    h.go();
    await within(Promise.all([first.wait(), second.wait()]), 30_000, 'both runs');

    assert.equal(h.runs(), 1, 'the stub command ran ONCE, for both baselines');
    const mine = firstState.phases['1']!.baseline?.commands[0];
    const theirs = secondState.phases['1']!.baseline?.commands[0];
    assert.equal(mine?.from, 'measured', 'the first measured it');
    assert.equal(theirs?.from, 'reused', 'the second shared that run');
    assert.equal(theirs?.late, 'twin');
    assert.equal(theirs?.by?.slug, 'first');
    assert.equal(theirs?.by?.run, firstState.id);
    assert.equal(theirs?.ok, true);
    assert.deepEqual(secondSummaries[0]?.ran, []);
    const entry = journal(h.root, secondState).find((r) => r.event === 'phase.verify-baseline');
    assert.equal(entry?.data.reused, 1, 'the second baseline: reused 1');
    assert.equal(entry?.data.measured, 0, 'measured 0');
    const ledgered = readConsoleLedgers(h.root).filter((r) => r.kind === 'baseline');
    assert.deepEqual(ledgered.map((r) => r.slug), ['first'], 'one measurement in the ledgers, the first plan\'s');
  } finally {
    h.go();
  }
});

/* ------------------------------------------------------------------ *
 * The Setup that can move a measurement (steady-console phase 20, #697)
 * ------------------------------------------------------------------ */

test('BL-10: the reuse key leaves Setup out for a full-suite verb that brings up its own services, and otherwise hashes only the Setup lines that start one', () => {
  const services = '- `npm ci`\n- `docker compose up -d db`';
  for (const suite of ['task verify:local', 'npm run verify:local', 'yarn verify:local', 'pnpm verify:local', 'npm --prefix api run verify:local']) {
    assert.equal(lineEnvDigest(suite, services), lineEnvDigest(suite), `${suite}: Setup is no part of its key`);
    assert.equal(lineEnvDigest(suite, '- `pnpm install --frozen-lockfile`'), lineEnvDigest(suite, '- `npm ci`'), suite);
  }
  const plain = 'npm test';
  assert.equal(lineEnvDigest(plain, '- `npm ci`'), lineEnvDigest(plain, '- `pnpm install --frozen-lockfile`'), 'an install line says nothing about a run');
  assert.equal(lineEnvDigest(plain, '- `npm ci`'), lineEnvDigest(plain), 'no more than no Setup at all');
  assert.notEqual(lineEnvDigest(plain, services), lineEnvDigest(plain, '- `npm ci`'), 'a service the Setup starts does');
  assert.notEqual(lineEnvDigest(plain, '- `docker compose up -d db`'), lineEnvDigest(plain, '- `docker compose up -d cache`'), 'and which one');
  assert.notEqual(lineEnvDigest(plain, '- `task services:up`'), lineEnvDigest(plain));
  assert.equal(verifyEnvDigest({ setupText: '`npm ci`' }), verifyEnvDigest({ setupText: '`npm ci`', setup: 'all' }), 'the digest itself is unchanged');
  assert.notEqual(verifyEnvDigest({ setupText: '`npm ci`' }), verifyEnvDigest({}), 'and still sees the whole Setup when asked to');
});

const SUITE = 'task verify:local';

/** A plan's runner on `h`'s tree whose phase 1 states `setup` and checks `task verify:local`, every run green and stubbed. */
function suiteRunner(h: ReturnType<typeof lateHarness>, slug: string, setup: string, purposes: string[], baseline: boolean) {
  return new Runner({
    scriptsDir: h.scriptsDir,
    verifyBaseline: () => baseline,
    spawn: async () => {
      writeFileSync(join(h.root, `.done-${slug}`), '');
      return {
        signal: { subtype: 'success' as const, code: 0, text: 'done' },
        sessionId: `sid-${slug}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
      };
    },
    verify: async (_text: string, opts: VerifyOptions): Promise<VerifySummary> => {
      purposes.push(opts.purpose ?? 'verify');
      return { ok: true, reason: '1 command green', notRun: [], ran: [{ command: SUITE, ok: true, code: 0, ms: 5, output: '' }] };
    },
    verificationText: () => `\`${SUITE}\``,
    setupText: () => setup,
  } as never);
}

test('BL-10: a verdict\'s green `task verify:local` stands in for the next phase\'s baseline on the same tree, though their Setup installs differ', async () => {
  const h = lateHarness(['first', 'second'], false);
  const firstPurposes: string[] = [];
  const first = suiteRunner(h, 'first', '- `npm ci`', firstPurposes, false);
  const firstState = await first.start({ slug: 'first', root: h.root, autonomy: 'keep-going', actor: unattributedActor('test') });
  await first.wait();
  assert.equal(firstState.phases['1']!.status, 'done', firstState.phases['1']!.note ?? '');
  assert.deepEqual(firstPurposes, ['verify'], 'the first plan ran its verdict alone');
  const verdicts = readConsoleLedgers(h.root).filter((r) => r.kind === 'verify' && r.slug === 'first');
  assert.equal(verdicts.length, 1);
  assert.equal(verdicts[0]!.env, lineEnvDigest(SUITE), 'ledgered under a key no install line is part of');

  const purposes: string[] = [];
  const second = suiteRunner(h, 'second', '- `pnpm install --frozen-lockfile`\n- `cp .env.example .env`', purposes, true);
  const state = await second.start({ slug: 'second', root: h.root, autonomy: 'keep-going', actor: unattributedActor('test') });
  await second.wait();
  assert.deepEqual(purposes, ['verify'], 'nothing was measured at boarding: the verdict\'s run stood in');
  const line = state.phases['1']!.baseline?.commands[0];
  assert.equal(line?.from, 'reused');
  assert.equal(line?.by?.slug, 'first');
  assert.equal(line?.by?.run, firstState.id);
  assert.equal(state.phases['1']!.status, 'done', state.phases['1']!.note ?? '');
});

test('BL-10: a Setup that starts a service keys an ordinary line — a run under another service is measured again', async () => {
  const h = lateHarness(['first', 'second'], false);
  const base = await workingTreeOf(h.root);
  assert.ok(base, 'the harness is a repository');
  // A green run of `bash line.sh` taken with a database the Setup brought up.
  appendLedger(verificationsFile(h.root, 'first'), [row({
    slug: 'first', command: foldCommand(h.command), tree: base!.tree, head: base!.head,
    env: lineEnvDigest(h.command, '- `docker compose up -d db`'),
  })]);
  const purposes: string[] = [];
  const runner = new Runner({
    scriptsDir: h.scriptsDir,
    verifyBaseline: () => true,
    spawn: async () => {
      writeFileSync(join(h.root, '.done-second'), '');
      return {
        signal: { subtype: 'success' as const, code: 0, text: 'done' },
        sessionId: 'sid-second', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
      };
    },
    verify: async (_text: string, opts: VerifyOptions): Promise<VerifySummary> => {
      purposes.push(opts.purpose ?? 'verify');
      return { ok: true, reason: '1 command green', notRun: [], ran: [{ command: h.command, ok: true, code: 0, ms: 5, output: '' }] };
    },
    verificationText: () => `\`${h.command}\``,
    setupText: () => '- `npm ci`',
  } as never);
  const state = await runner.start({ slug: 'second', root: h.root, autonomy: 'keep-going', actor: unattributedActor('test') });
  await runner.wait();
  assert.ok(purposes.includes('baseline'), 'measured: no service of that run is up for this one');
  assert.equal(state.phases['1']!.baseline?.commands[0]?.from, 'measured');
});
