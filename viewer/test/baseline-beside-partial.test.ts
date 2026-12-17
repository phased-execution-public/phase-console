/**
 * A partial's next attempt boards while its baseline runs (steady-console
 * phase 20, #430).
 *
 * Measured on the hub (a tools-remediation plan, its phase 31): the
 * baseline ran 11 lines beside attempt 1, attempt 1 declared `partial
 * --reason context` at the wrap-up notice, and from then on the phase read
 * `verifying` — the wrap-up's WIP gate awaited the WHOLE baseline before it
 * checked the committed work, so attempt 2 boarded only once five full
 * `verify:local` suites had run (~1.5 h of an idle serial lane).
 *
 * BP-1  the wrap-up's WIP gate no longer awaits the baseline: it runs while
 *       the baseline goes on (`phase.wip-gate {besideBaseline: true}`), the
 *       next attempt's `phase.start` comes before `phase.verify-baseline`, the
 *       record reads `verifying` no longer than the gate's pass, and the lane
 *       entry shows the baseline's line again once the gate's pass ends.
 * BP-2  the verdict still awaits the baseline: `phase.verify-baseline`
 *       precedes the verdict's `phase.verify`, and a red the baseline names
 *       is inherited as before.
 * BP-3  a superproject phase (phase 19's export) with a heavy line in each of
 *       two submodules, the heavy-job budget held by another plan, boards
 *       before either line has its seat; each asks for its seat `urgent:
 *       false` until the verdict awaits it.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import type { VerifyOptions } from '../server/runner/verify.ts';
import type { RunState, VerifySummary } from '../server/runner/state.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { appendLedger, verificationsFile } from '../server/runner/verify-ledger.ts';
import { Scheduler, type HeavyJobGrant, type HeavyJobRequest } from '../server/runner/scheduler.ts';
import { MachineJobs } from '../server/load-reading.ts';

process.env.PHASE_CONSOLE_LOG = '';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

/** The fast line the wrap-up's gate runs (its ledger says it takes a second). */
const FAST = 'npm run lint';
/** The slow line the baseline is still measuring when the session wraps up. */
const SLOW = 'npm test';
const A = 'suite › test A';

function harness(opts: { superproject?: string[] } = {}): { root: string; scriptsDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'pc-bp-'));
  TRASH.push(root);
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, 'src.txt'), 'the work\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done-*\n.started-*\n');
  writeFileSync(join(scriptsDir, 'phase-graph.sh'), `#!/bin/bash
S="${root}"
case "$2" in
  --memory-block)
    if [ -f "$S/.done-1" ]; then echo "done: 1"; echo "ready: "; echo "in-progress: ";
    elif [ -f "$S/.started-1" ]; then echo "done: "; echo "ready: "; echo "in-progress: 1";
    else echo "done: "; echo "ready: 1"; echo "in-progress: "; fi
    echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, stdio: 'ignore' });
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  for (const name of opts.superproject ?? []) {
    const origin = mkdtempSync(join(tmpdir(), `pc-bp-${name}-`));
    TRASH.push(origin);
    writeFileSync(join(origin, 'package.json'), '{"name":"x","scripts":{"verify:local":"true"}}\n');
    git(origin, 'init', '-q');
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', name);
    git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', origin, name);
    git(root, 'commit', '-q', '-m', `mount ${name}`);
  }
  return { root, scriptsDir };
}

type Row = { event: string; phase?: number; data: Record<string, unknown> };
function journal(root: string, state: RunState): Row[] {
  const file = journalFile(root, state.slug, state.id);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Row);
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

const sleep = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

const success = (sessionId: string) => ({
  signal: { subtype: 'success' as const, code: 0, text: 'done' },
  sessionId, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
});

/** The rows a stub `verify` answers for the lines it was asked to run. */
function rows(lines: readonly string[], red: ReadonlySet<string>): VerifySummary {
  const ran = lines.map((command) => (red.has(command)
    ? { command, ok: false, code: 1, ms: 5, output: `not ok 1 - ${A}`, failures: [A] }
    : { command, ok: true, code: 0, ms: 5, output: '' }));
  return { ok: ran.every((row) => row.ok), reason: 'stub', notRun: [], ran };
}

test('BP-1 + BP-2 (#430): a partial\'s next attempt boards while the baseline runs on; the verdict still awaits it', async () => {
  const h = harness();
  // The wrap-up's fast gate needs a line measured fast: one row, a second long,
  // naming no tree — so it can never stand in for a baseline line.
  appendLedger(verificationsFile(h.root, 'demo'), [{
    type: 'verification', slug: 'demo', phase: 9, run: 'r-old', at: new Date(Date.now() - 3_600_000).toISOString(),
    kind: 'verify', command: FAST, code: 0, ms: 1_000, ok: true,
  }]);
  const t0 = Date.now();
  const at = () => Date.now() - t0;
  const marks: Record<string, number> = {};
  const releaseBaseline = deferred();
  let runner!: Runner;
  let sessions = 0;
  const atSecondBoarding: { verifying?: unknown; baselineIn?: boolean } = {};
  const gateSaw: { verifyingBefore?: unknown } = {};
  // The record's status, sampled — so the `verifying` span can be measured.
  const statuses: { t: number; status: string }[] = [];
  const sampler = setInterval(() => {
    const status = runner?.current()?.phases['1']?.status;
    if (status && statuses[statuses.length - 1]?.status !== status) statuses.push({ t: at(), status });
  }, 5);
  runner = new Runner({
    scriptsDir: h.scriptsDir,
    verifyBaseline: () => true,
    spawn: async (req: { env?: Record<string, string> }) => {
      sessions += 1;
      const record = runner.current()!.phases['1']!;
      if (sessions === 1) {
        writeFileSync(join(h.root, '.started-1'), '');
        // Told to wrap up at 0.6× of its window, and it does: `partial --reason context`.
        record.contextWrapup = { sessionId: 'sid-1a', at: new Date().toISOString(), context: 610_000, window: 1_000_000, delivered: true, attempts: 1 };
        const file = req.env?.PE_OUTCOME_FILE;
        assert.ok(file, 'the session was handed its outcome file');
        mkdirSync(dirname(file!), { recursive: true });
        writeFileSync(file!, JSON.stringify({ version: 1, slug: 'demo', phase: 1, status: 'partial', reason: 'context', written_at: new Date().toISOString(), session_id: 'sid-1a' }));
        marks.session1End = at();
        return success('sid-1a');
      }
      marks.session2 = at();
      atSecondBoarding.verifying = structuredClone(runner.current()!.verifying?.['1']);
      atSecondBoarding.baselineIn = Boolean(record.baseline);
      releaseBaseline.resolve();
      writeFileSync(join(h.root, '.done-1'), '');
      return success('sid-1b');
    },
    verify: async (_text: string, opts: VerifyOptions) => {
      if (opts.purpose === 'baseline') {
        const lines = [FAST, SLOW].filter((line) => !opts.only || opts.only.has(line));
        for (const [index, line] of lines.entries()) {
          opts.onStart?.(line, index, lines.length);
          if (line === SLOW) {
            // Still measuring when the session wraps up — released by the next
            // attempt's boarding, or (on the base, where nothing boards until
            // the baseline is in) by this clock.
            await Promise.race([releaseBaseline.promise, sleep(2_500)]);
          }
        }
        marks.baselineEnd = at();
        return rows(lines, new Set([SLOW]));
      }
      if (opts.purpose === 'wip-gate') {
        gateSaw.verifyingBefore = structuredClone(runner.current()!.verifying?.['1']);
        marks.gateStart = at();
        opts.onStart?.(FAST, 0, 1);
        await sleep(150);
        marks.gateEnd = at();
        return rows([FAST], new Set());
      }
      if (!opts.purpose || opts.purpose === 'verify') {
        marks.verify ??= at();
        return rows([FAST, SLOW], new Set([SLOW]));
      }
      return rows([], new Set());
    },
    verificationText: () => `- \`${FAST}\`\n- \`${SLOW}\``,
  } as never);
  let state: RunState;
  try {
    state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
    await runner.wait();
  } finally {
    clearInterval(sampler);
  }
  state = runner.current()!;
  const rowsOf = journal(h.root, state).filter((row) => row.phase === 1 || row.phase === undefined);
  const index = (event: string, nth = 0): number => {
    let seen = -1;
    return rowsOf.findIndex((row) => row.event === event && (seen += 1) === nth);
  };
  const where = `the journal: ${rowsOf.map((row) => row.event).filter((event) => /phase\.(start|verify|wip-gate)/.test(event)).join(' → ')}; marks ${JSON.stringify(marks)}`;

  // BP-1, the reproduction (#430) — on the base the next attempt boarded only
  // once the baseline was in, the record reading `verifying` all the while.
  assert.ok(index('phase.start', 1) >= 0, `the phase boarded a second time — ${where}`);
  assert.ok(index('phase.start', 1) < index('phase.verify-baseline'), `the next attempt's phase.start precedes phase.verify-baseline — ${where}`);
  assert.equal(atSecondBoarding.baselineIn, false, 'the baseline was still measuring when the next attempt boarded');
  // The record read `verifying` no longer than the gate's pass (+ its own bookkeeping).
  const from = statuses.findIndex((entry) => entry.status === 'verifying' && entry.t >= (marks.session1End ?? 0));
  assert.ok(from >= 0, `the record read verifying after the wrap-up: ${JSON.stringify(statuses)}`);
  const until = statuses[from + 1]?.t ?? at();
  const gateMs = (marks.gateEnd ?? 0) - (marks.gateStart ?? 0);
  assert.ok(until - statuses[from]!.t <= gateMs + 1_000,
    `verifying for ${until - statuses[from]!.t} ms against a ${gateMs} ms gate: ${JSON.stringify(statuses)}`);
  // The gate ran beside the baseline, and said so.
  const gate = rowsOf.find((row) => row.event === 'phase.wip-gate');
  assert.ok(gate, `the wrap-up's gate ran — ${where}`);
  assert.equal(gate!.data.besideBaseline, true, `journalled as run beside the baseline: ${JSON.stringify(gate!.data)}`);
  assert.ok(index('phase.wip-gate') < index('phase.verify-baseline'), `the gate's pass came while the baseline ran — ${where}`);
  assert.ok(gateSaw.verifyingBefore && (gateSaw.verifyingBefore as { purpose?: string }).purpose === 'baseline',
    `the baseline's line was on the lane when the gate began: ${JSON.stringify(gateSaw.verifyingBefore)}`);
  // The lane entry is the baseline's again once the gate's pass ends.
  const shown = atSecondBoarding.verifying as { purpose?: string; command?: string } | undefined;
  assert.equal(shown?.purpose, 'baseline', `state.verifying[1] shows the baseline's line again: ${JSON.stringify(shown)}`);
  assert.equal(shown?.command, SLOW);

  // BP-2: the verdict still awaits the baseline, and inherits its red.
  assert.ok(index('phase.verify-baseline') < index('phase.verify'), `phase.verify-baseline precedes the verdict's phase.verify — ${where}`);
  assert.ok((marks.baselineEnd ?? Infinity) <= (marks.verify ?? -1), `the verdict ran after the baseline ended: ${JSON.stringify(marks)}`);
  const record = state.phases['1']!;
  assert.equal(record.status, 'done', `the baseline's red is inherited, never charged: ${record.note ?? ''}`);
  assert.equal(record.verification?.inherited?.length, 1, 'the red the baseline named is inherited');
});

/** A machine of 14 cores (two heavy seats) with a quiet load, as `heavy-of.test.ts` builds it. */
function machine(): { mine: Scheduler; other: Scheduler; close: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'pc-bp-machine-'));
  TRASH.push(home);
  const env = { ...process.env, XDG_STATE_HOME: home };
  const quiet = () => ({ avg5: 1, cores: 14, factor: 1.5, busy: 0 });
  const other = new Scheduler({ max: 4, locks: () => [], load: quiet, jobs: new MachineJobs(env), instanceId: 'hub', heavyPollMs: 10 } as never);
  const mine = new Scheduler({ max: 4, locks: () => [], load: quiet, jobs: new MachineJobs(env), instanceId: 'pe-hub', heavyPollMs: 10 } as never);
  return { mine, other, close: () => { other.close(); mine.close(); } };
}

type Ask = { purpose: string; command: string; urgentAtAsk: boolean; at: number; outcome?: 'seated' | 'withdrawn'; seatedAt?: number };

/** Every heavy-seat request `scheduler` hears, with its `urgent` when asked and how it ended. */
function recordAsks(scheduler: Scheduler): Ask[] {
  const asks: Ask[] = [];
  const real = scheduler.heavyJob.bind(scheduler);
  scheduler.heavyJob = async (request: HeavyJobRequest): Promise<HeavyJobGrant> => {
    const entry: Ask = {
      purpose: request.purpose, command: request.command, at: Date.now(),
      urgentAtAsk: typeof request.urgent === 'function' ? request.urgent() : Boolean(request.urgent),
    };
    asks.push(entry);
    const grant = await real(request);
    entry.outcome = grant.id ? 'seated' : 'withdrawn';
    if (grant.id) entry.seatedAt = Date.now();
    return grant;
  };
  return asks;
}

async function until(probe: () => boolean, ms = 5_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (probe()) return true;
    await sleep(10);
  }
  return probe();
}

test('BP-3 (#430): a superproject phase boards before either of its heavy baseline lines has a seat, each asking urgent: false until the verdict', async () => {
  const h = harness({ superproject: ['tb', 'tf'] });
  const lines = ['cd tb && npm run verify:local', 'cd tf && npm run verify:local'];
  const { mine, other, close } = machine();
  const asks = recordAsks(mine);
  // Another plan's two suites hold both seats.
  const job = (n: number) => other.heavyJob({ slug: 'another-plan', phase: n, runId: 'run-other', purpose: 'verify', command: 'task verify:local' });
  const held = [await job(1), await job(2)];
  const baselineAsks = () => asks.filter((entry) => entry.purpose === 'baseline');
  let sessionAt = 0;
  let reHeld: Promise<HeavyJobGrant> | null = null;
  const ran: string[] = [];
  try {
    const runner = new Runner({
      scriptsDir: h.scriptsDir,
      verifyBaseline: () => true,
      scheduler: mine,
      spawn: async () => {
        sessionAt = Date.now();
        // The first line asks for its seat while the session works…
        assert.ok(await until(() => baselineAsks().length >= 1), 'the first baseline line asked for a seat beside the session');
        // …and gets the one the other plan lets go, which that plan asks for
        // again at once — so the second line queues behind it.
        held[0]!.release();
        reHeld = job(3);
        assert.ok(await until(() => baselineAsks().length >= 2), `the second line asked too: ${JSON.stringify(asks)}`);
        await sleep(50);
        writeFileSync(join(h.root, '.done-1'), '');
        return success('sid-bp3');
      },
      verify: async (_text: string, opts: VerifyOptions) => {
        const verdict = !opts.purpose || opts.purpose === 'verify';
        if (verdict) {
          // The other plan's suites end as the verdict begins.
          held[1]!.release();
          (await reHeld)?.release();
        }
        const run = lines.filter((line) => !opts.only || opts.only.has(line));
        const done: VerifySummary['ran'] = [];
        const notRun: VerifySummary['notRun'] = [];
        for (const [index, line] of run.entries()) {
          opts.onStart?.(line, index, run.length);
          await opts.gate?.(line);
          const skipped = await opts.skip?.(line);
          if (skipped) { notRun.push({ text: line, reason: skipped } as never); continue; }
          ran.push(`${verdict ? 'verify' : opts.purpose}:${line}`);
          done.push({ command: line, ok: true, code: 0, ms: 5, output: '' });
        }
        return { ok: true, reason: 'stub', notRun, ran: done };
      },
      verificationText: () => lines.map((line) => `- \`${line}\``).join('\n'),
    } as never);
    const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
    await runner.wait();

    const seated = baselineAsks().filter((entry) => entry.seatedAt);
    assert.ok(sessionAt > 0 && seated.every((entry) => entry.seatedAt! >= sessionAt),
      `the session boarded before either baseline line had its seat: ${JSON.stringify(asks)}`);
    assert.equal(baselineAsks().length, 2, `one seat asked per heavy line, one in each submodule: ${JSON.stringify(asks)}`);
    assert.ok(baselineAsks().every((entry) => entry.urgentAtAsk === false), `each asked urgent: false: ${JSON.stringify(asks)}`);
    const queued = journal(h.root, state).filter((row) => row.event === 'phase.verify-queued' && row.data.purpose === 'baseline');
    assert.equal(queued.length, 2, 'each line queued, journalled phase.verify-queued {purpose: baseline}');
    // At the verdict the second line's request is withdrawn, and with a green verdict it is never run (#696).
    assert.equal(baselineAsks()[1]!.outcome, 'withdrawn', 'the verdict withdrew the waiting request');
    assert.deepEqual(ran.filter((step) => step.startsWith('baseline:')), [`baseline:${lines[0]}`], `only the seated line ran: ${ran.join(' → ')}`);
    const record = state.phases['1']!;
    assert.deepEqual(record.baseline?.commands.map((line) => line.from), ['measured', 'deferred']);
    assert.deepEqual(Object.keys(record.baseline?.heads ?? {}).sort(), ['', 'tb', 'tf'], 'measured on the superproject export, both submodules entered');
    assert.equal(record.status, 'done');
  } finally {
    for (const grant of held) grant.release();
    close();
  }
});
