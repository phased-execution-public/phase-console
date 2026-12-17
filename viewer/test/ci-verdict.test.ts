/**
 * CI's verdict for a heavy line (steady-console phase 47, #699).
 *
 * A §Verification line may end in `# ci: <check>`. Once the phase's head is on
 * GitHub and `<check>` has concluded on that exact commit, the line's verdict
 * is CI's — recorded on the row with the run's id and url — and the line never
 * runs here; a line waiting for a heavy seat stops waiting when the verdict
 * lands. A red from CI is the phase's own, never inherited. The console's
 * `ciVerdicts` setting turns the path on (off by default), and the operator's
 * optional router decides per line.
 *
 *   CV-1  the marker and the verdict words: `ciMarkOf` (the engine's
 *         `--verify-ci` agrees — engine-parity.test.ts), `ciVerdictOf`.
 *   CV-2  the pass: `task verify:local # ci: required-checks` on a head with a
 *         concluded green `required-checks` takes CI's row, with the run's id,
 *         and never runs; with no CI provider — the setting off — the line runs.
 *   CV-3  a red from CI is the phase's own: `splitReds` never inherits it.
 *   CV-4  a line waiting for its seat is released when the verdict lands.
 *   CV-5  a real run, the heavy budget full: the line queues for a seat, CI's
 *         green lands on the phase's exact head, and the phase is done
 *         without the line running or taking a seat.
 *   CV-6  a real run, the setting off: the marked line runs here, and CI is
 *         never asked; on, a router that exits non-zero keeps it here too.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ciMarkOf } from '../server/parse/plan.ts';
import { ciVerdictOf, type CheckRunRead } from '../server/watch-refs.ts';
import { foldCommand, verifyPhase } from '../server/runner/verify.ts';
import { splitReds, WHOLE_COMMAND } from '../server/runner/verify-ledger.ts';
import type { VerifyRun } from '../server/runner/state.ts';
import { Runner } from '../server/runner/runner.ts';
import { Scheduler } from '../server/runner/scheduler.ts';
import { MachineJobs } from '../server/load-reading.ts';
import type { SpawnFn, SpawnOutcome } from '../server/runner/spawn.ts';
import { stubRepo, FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';
import { STATE_SANDBOX } from './state-sandbox.ts';

const LINE = 'task verify:local # ci: required-checks';
const SHA = 'a'.repeat(40);

function ciRow(ok: boolean, id = 4242): VerifyRun {
  const url = `https://github.com/acme/widgets/runs/${id}`;
  return {
    command: LINE, ok, code: ok ? 0 : 1, ms: 0,
    output: `CI's \`required-checks\` concluded ${ok ? 'success' : 'failure'} — ${url}`,
    ci: { check: 'required-checks', id, url, sha: SHA, repo: 'acme/widgets', conclusion: ok ? 'success' : 'failure' },
  } as VerifyRun;
}

async function until(what: string, ready: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function within<T>(what: string, promise: Promise<T>, ms = 15_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new assert.AssertionError({ message: `${what}: still waiting after ${ms} ms` })), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

test('CV-1 (#699): `# ci: <check>` ends a line and names the check; success is green, failure red, anything else no verdict', () => {
  assert.equal(ciMarkOf(LINE), 'required-checks');
  assert.equal(ciMarkOf('npm run build # heavy # ci: CI / build ubuntu'), 'CI / build ubuntu');
  assert.equal(ciMarkOf('npm test'), null);
  assert.equal(ciMarkOf('echo "#ci:not-a-mark"'), null, 'a mark inside a word is no mark');
  assert.equal(ciMarkOf('npm test # ci:'), null, 'a mark names a check');
  const run = (status: string, conclusion: string | null): CheckRunRead => ({ name: 'required-checks', id: 1, url: null, sha: SHA, status, conclusion });
  assert.equal(ciVerdictOf(run('completed', 'success')), true);
  assert.equal(ciVerdictOf(run('completed', 'failure')), false);
  for (const conclusion of ['cancelled', 'timed_out', 'skipped', 'neutral', 'action_required', 'stale', 'startup_failure']) {
    assert.equal(ciVerdictOf(run('completed', conclusion)), null, `${conclusion} judged no code: the line runs here`);
  }
  assert.equal(ciVerdictOf(run('in_progress', null)), null, 'still running is no verdict');
  assert.equal(ciVerdictOf(null), null);
});

test('CV-2 (#699): a marked line whose check concluded green on the head takes CI\'s row, with the run\'s id, and never runs; with no CI provider it runs as before', async () => {
  const dir = mkdtempSync(join(STATE_SANDBOX, 'p47-ci-pass-'));
  // `task` is not what runs here: were the line run, it would be red.
  const text = `\`${LINE}\``;
  const asked: string[] = [];
  const taken = await verifyPhase(text, {
    cwd: dir, timeoutMs: 30_000,
    ci: (command) => (command === LINE ? { everyMs: 10, read: async () => { asked.push(command); return ciRow(true); } } : null),
  });
  assert.equal(taken.ok, true, 'CI\'s green is the line\'s green');
  assert.equal(taken.ran.length, 1);
  assert.equal(taken.ran[0]!.ci?.id, 4242, 'the row carries the run\'s id');
  assert.equal(taken.ran[0]!.ci?.url, 'https://github.com/acme/widgets/runs/4242');
  assert.equal(taken.ran[0]!.ms, 0, 'nothing ran here');
  assert.deepEqual(asked, [LINE]);

  // The setting off: no provider, and the same line is run — here it is red, `task` is not installed.
  writeFileSync(join(dir, 'mark.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('./ran', import.meta.url), '');\n");
  const local = await verifyPhase('`node mark.mjs # ci: required-checks`', { cwd: dir, timeoutMs: 30_000 });
  assert.equal(local.ok, true);
  assert.equal(local.ran[0]!.ci, undefined, 'a line run here carries no CI record');
  assert.ok(existsSync(join(dir, 'ran')), 'with CI off the line ran, as before');
});

test('CV-3 (#699): a red from CI is the phase\'s own — never inherited, even where the base tree was red the same way', async () => {
  const dir = mkdtempSync(join(STATE_SANDBOX, 'p47-ci-red-'));
  const red = await verifyPhase(`\`${LINE}\`\n\`node -e "process.exit(0)"\``, {
    cwd: dir, timeoutMs: 30_000,
    ci: (command) => (command === LINE ? { everyMs: 10, read: async () => ciRow(false) } : null),
  });
  assert.equal(red.ok, false, 'CI\'s red is the line\'s red');
  assert.equal(red.ran[0]!.ci?.conclusion, 'failure');
  assert.equal(red.ran.length, 1, 'and it cascades like any red: the next line is not run');

  const base = [{ command: foldCommand(LINE), ok: false, code: 1, tail: red.ran[0]!.output.slice(-400) }];
  const split = splitReds([red.ran[0]!], base as never);
  assert.equal(split.own.length, 1, 'CI\'s red is the phase\'s own');
  assert.equal(split.inherited.length, 0, 'never inherited from the base tree');
  // The same red run HERE, against the same base red, would have been inherited.
  const local = { ...red.ran[0]!, ci: undefined };
  assert.equal(splitReds([local], base as never).inherited.length, 1, 'the contrast: a local red equal to the base\'s is inherited');

  // Nor is it charged to a sibling the ledgers name: the runner's attribution
  // keeps a CI share the phase's own (the review's finding).
  const runner = new Runner({ scriptsDir: dir, spawn: async () => ok() } as never) as unknown as {
    state: unknown;
    attribute: (phase: number, split: ReturnType<typeof splitReds>, rows: unknown[], verified: null, proofs: null) => Promise<{ own: unknown[]; inherited: { owner?: number }[] }>;
  };
  runner.state = { slug: 'demo', phases: { 1: { phase: 1, status: 'verifying', baseline: { head: 'b'.repeat(40), commands: [{ command: foldCommand(LINE), ok: true, code: 0 }] } } } };
  // Phase 2's verdict counted this very red among its own.
  const rows = [{ type: 'verification', slug: 'demo', phase: 2, run: 'run-2', at: '2026-12-14T00:00:00Z', kind: 'verify', command: foldCommand(LINE), code: 1, ms: 5, ok: false, own: [WHOLE_COMMAND] }];
  const green = [{ command: foldCommand(LINE), ok: true, code: 0 }];
  const charged = await runner.attribute(1, splitReds([local], green as never), rows, null, null);
  assert.equal(charged.inherited[0]?.owner, 2, 'the contrast: a red run here is charged to the phase the ledger names');
  const ci = await runner.attribute(1, splitReds([red.ran[0]!], green as never), rows, null, null);
  assert.equal(ci.inherited.length, 0, 'CI\'s red is never charged to another phase');
  assert.equal(ci.own.length, 1, 'it is this phase\'s own');
});

test('CV-4 (#699): a line waiting for its seat is released when the verdict lands — the seat wait is cut', async () => {
  const dir = mkdtempSync(join(STATE_SANDBOX, 'p47-ci-seat-'));
  let reads = 0;
  let cutSeen = false;
  const started = Date.now();
  const summary = await within('the verdict releasing the seat wait', verifyPhase(`\`${LINE}\``, {
    cwd: dir, timeoutMs: 30_000,
    // A full heavy budget: the seat never comes by itself.
    gate: (_command, cut) => new Promise<void>((resolve) => {
      cut?.addEventListener('abort', () => { cutSeen = true; resolve(); }, { once: true });
    }),
    ci: () => ({ everyMs: 20, read: async () => (++reads >= 4 ? ciRow(true, 77) : null) }),
  }));
  assert.equal(cutSeen, true, 'the verdict cut the seat wait');
  assert.equal(summary.ok, true);
  assert.equal(summary.ran[0]!.ci?.id, 77);
  assert.ok(reads >= 4, 'read before the wait and while it lasted');
  assert.ok(Date.now() - started < 10_000);
});

/* ------------------------------------------------------------------ *
 * CV-5, CV-6 — a real run
 * ------------------------------------------------------------------ */

type Repo = ReturnType<typeof stubRepo>;

function onePhasePlan(): Repo {
  return stubRepo({
    prefix: 'pc-ci-verdict-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
set -u
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done" 2>/dev/null; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: "
    ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg of $slug" ;;
  --size) echo M ;;
  *) echo "unsupported stub mode: $mode" >&2; exit 2 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
}

/** The root as one commit on GitHub's `acme/widgets`: its head is what CI judged. */
function committed(root: string, files: Record<string, string>): string {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  writeFileSync(join(root, '.gitignore'), '.stub/\nran\n');
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'ci-verdict@example.invalid');
  git('config', 'user.name', 'ci-verdict');
  git('config', 'remote.origin.url', 'https://github.com/acme/widgets.git');
  git('add', '-A');
  git('commit', '-q', '-m', 'the phase');
  return git('rev-parse', 'HEAD');
}

function ok(): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId: 'sess-0001', costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 10, argv: ['-p', '<prompt>'], injected: 0,
  };
}

async function oneRun(opts: {
  line: string; ci: { on: boolean; router?: string }; heavyFull: boolean;
  checkRun: (repo: string, sha: string, check: string) => Promise<CheckRunRead | null>;
  files?: Record<string, string>; during?: (ctx: { journalled: (name: string) => Record<string, unknown>[] }) => Promise<void>;
}) {
  const r = onePhasePlan();
  const head = committed(r.root, opts.files ?? {});
  const env = { ...process.env, XDG_STATE_HOME: mkdtempSync(join(STATE_SANDBOX, 'p47-ci-seats-')) };
  const quiet = () => ({ avg5: 1, cores: 14, factor: 1.5, busy: 0 });
  const other = new Scheduler({ max: 4, locks: () => [], load: quiet, jobs: new MachineJobs(env), instanceId: 'hub', heavyPollMs: 10 } as never);
  const scheduler = new Scheduler({ max: 1, locks: () => [], load: quiet, jobs: new MachineJobs(env), instanceId: 'pe-hub', heavyPollMs: 10 } as never);
  const heavy = opts.heavyFull
    ? [1, 2].map((n) => other.heavyJob({ slug: 'another-plan', phase: n, runId: 'run-other', purpose: 'verify', command: 'task verify:local' }))
    : [];
  const seats = await Promise.all(heavy);
  const spawn: SpawnFn = async () => { r.markDone(1); return ok(); };
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const instance = new Runner({
    scriptsDir: r.scripts, spawn, scheduler,
    verificationText: () => `\`${opts.line}\``,
    phaseScope: async () => ['demo-repo'],
    pickAccount: () => null,
    autoAccountSwitch: () => false,
    ciVerdicts: () => opts.ci,
    ciCheckRun: opts.checkRun,
    ciPollMs: 20,
    onEvent: (event: string, data: Record<string, unknown>) => events.push({ event, data }),
  } as never);
  const journalled = (name: string) => events
    .filter((e) => e.event === 'run:journal' && e.data.event === name)
    .map((e) => (e.data.data ?? {}) as Record<string, unknown>);
  try {
    await within('the run starting', instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onLimit: 'wait' } as never));
    await opts.during?.({ journalled });
    await within('the run settling', instance.wait(), 20_000);
    return {
      head, journalled, status: instance.current()?.phases['1']?.status, seatsHeld: seats.length,
      /** Did the line run HERE — the sentinel `mark.mjs` writes? */
      ranHere: existsSync(join(r.root, 'ran')),
    };
  } finally {
    await within('the run ending', instance.stop().then(() => instance.wait()), 15_000).catch(() => {});
    for (const seat of seats) seat.release();
    scheduler.close();
    other.close();
    r.cleanup();
  }
}

test('CV-5 (#699): with the heavy budget full, `task verify:local # heavy # ci: required-checks` queues for a seat, CI\'s green lands on the phase\'s exact head, and the phase is done without the line running or taking a seat', async () => {
  let landed = false;
  const asked: { repo: string; sha: string; check: string }[] = [];
  const result = await oneRun({
    line: 'task verify:local # heavy # ci: required-checks',
    ci: { on: true },
    heavyFull: true,
    checkRun: async (repo, sha, check) => {
      asked.push({ repo, sha, check });
      return landed ? { name: check, id: 9001, url: 'https://github.com/acme/widgets/runs/9001', sha, status: 'completed', conclusion: 'success' } : null;
    },
    during: async ({ journalled }) => {
      await until('the line queued for a heavy seat', () => journalled('phase.verify-queued').length > 0);
      assert.equal(journalled('phase.verify-ci').length, 0, 'no verdict yet: the line waits');
      landed = true;
    },
  });
  assert.equal(result.status, 'done', 'CI\'s green passed the phase');
  const taken = result.journalled('phase.verify-ci');
  assert.equal(taken.length, 1);
  assert.equal(taken[0]!.taken, true);
  assert.equal(taken[0]!.id, 9001, 'the verdict names CI\'s run');
  assert.equal(taken[0]!.url, 'https://github.com/acme/widgets/runs/9001');
  assert.equal(taken[0]!.sha, result.head, 'read for the phase\'s exact head commit');
  assert.ok(asked.every((call) => call.repo === 'acme/widgets' && call.sha === result.head && call.check === 'required-checks'));
  assert.equal(result.journalled('phase.verify-dequeued').length, 0, 'the line never took a seat: both stayed with the other console');
  assert.equal(result.seatsHeld, 2);
  assert.equal(result.ranHere, false);
});

test('CV-6 (#699): the setting off, the marked line runs here as before and CI is never asked; on, a router that says no keeps it here too', async () => {
  const mark = "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('./ran', import.meta.url), '');\n";
  let asked = 0;
  const green = async (_repo: string, sha: string, check: string): Promise<CheckRunRead> => {
    asked += 1;
    return { name: check, id: 1, url: null, sha, status: 'completed', conclusion: 'success' };
  };
  const off = await oneRun({ line: 'node mark.mjs # ci: required-checks', ci: { on: false }, heavyFull: false, checkRun: green, files: { 'mark.mjs': mark } });
  assert.equal(off.status, 'done');
  assert.equal(asked, 0, 'off: CI is never asked');
  assert.equal(off.journalled('phase.verify-ci').length, 0);
  assert.equal(off.ranHere, true, 'off: the line ran here, as before');

  const routed = await oneRun({
    line: 'node mark.mjs # ci: required-checks',
    ci: { on: true, router: 'node route.mjs' },
    heavyFull: false,
    checkRun: green,
    // The router sees the line's check and head, and keeps this one here.
    files: { 'mark.mjs': mark, 'route.mjs': "process.exit(process.env.PE_CI_CHECK === 'required-checks' && process.env.PE_CI_SHA?.length === 40 ? 3 : 0);\n" },
  });
  assert.equal(routed.status, 'done');
  const declined = routed.journalled('phase.verify-ci');
  assert.equal(declined.length, 1);
  assert.equal(declined[0]!.taken, false, 'the router said run it here');
  assert.match(String(declined[0]!.reason), /router said run it here/);
  assert.equal(asked, 0, 'a line the router keeps here never asks CI');
  assert.equal(routed.ranHere, true, 'the router kept the line here, and it ran');
});
