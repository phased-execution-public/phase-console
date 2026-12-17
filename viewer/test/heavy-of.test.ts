/**
 * Light lines take no seat (console hotfix 2, item 8 — steady-console phase
 * 21's #478).
 *
 * Every line the old rule called heavy waited for one of the machine's two
 * heavy-job seats — a two-file `pytest` that runs in a minute queued behind
 * two 85-minute `task verify:local` runs, and `npm test -- src/modules/sales`
 * (58 s) waited 30 minutes. `heavyOf` reads, first match: the plan's own
 * `# heavy`, a full-suite verb, the line's measured history, and only for a
 * line never measured the old leads.
 *
 * HO-1  the rule, first match: `plan`, `suite`, `history` / `light-history`, `lead` / `not-a-runner`
 * HO-2  a run its clock cut past five minutes makes the line heavy; a cut sooner says nothing
 * HO-3  the history is the same tier's, a whole line's (never a chain member's), and its last ten runs
 * HO-4  a quoted assignment is one word: `VERIFY_ONLY="a b" task verify:local` is `task verify:local`
 * HO-5  through the runner's seat: a light line runs while both seats are held by `task verify:local`
 *       jobs and asks for none; a heavy one waits, and `phase.verify-queued` names `heavyBy` and `worstMs`
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FULL_SUITE_VERBS, heavyCommand, heavyOf, MachineJobs } from '../server/load-reading.ts';
import { Runner } from '../server/runner/runner.ts';
import { Scheduler } from '../server/runner/scheduler.ts';
import { newRun } from '../server/runner/state.ts';
import { foldCommand } from '../server/runner/verify.ts';
import { appendLedger, verificationsFile, type LedgerRow } from '../server/runner/verify-ledger.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  TRASH.push(dir);
  return dir;
}

let tick = 0;
/** One measured run of `command`, as the ledger keeps it — in the order they are made. */
function run(command: string, ms: number, extra: Partial<LedgerRow> = {}): LedgerRow {
  tick += 1;
  return {
    type: 'verification', slug: 'demo', phase: 1, run: 'r0', at: new Date(Date.UTC(2026, 11, 11, 0, 0, tick)).toISOString(),
    kind: 'verify', command: foldCommand(command), code: 0, ms, ok: true, ...extra,
  };
}

const PYTEST = 'pytest -q a.py b.py -m "not slow"';
const SECOND = 1_000;
const MINUTE = 60_000;

test('HO-1: the rule, first match — the plan\'s `# heavy`, a full-suite verb, the history, else the leads', () => {
  const light = [run(PYTEST, 40 * SECOND), run(PYTEST, 110 * SECOND)];
  assert.deepEqual(heavyOf(PYTEST, light), { heavy: false, by: 'light-history', worstMs: 110 * SECOND },
    'a two-file pytest measured at 40 s and 110 s is light');
  assert.deepEqual(heavyOf(PYTEST, [...light, run(PYTEST, 6 * MINUTE)]), { heavy: true, by: 'history', worstMs: 6 * MINUTE },
    'one 6-minute run in its window makes it heavy');

  for (const line of ['task verify:local', 'pnpm verify:local', 'bash scripts/gates.sh', 'npm run verify:local', 'yarn verify:all', 'bash tests/run-tests.sh']) {
    assert.deepEqual(heavyOf(line, [run(line, 30 * SECOND)]), { heavy: true, by: 'suite' }, `${line} is a full-suite verb whatever its history`);
  }
  assert.equal(FULL_SUITE_VERBS.length, 4, 'the verbs are listed once, for the docs');
  assert.deepEqual(heavyOf('bash scripts/gates.sh --quick', [run('bash scripts/gates.sh --quick', 30 * SECOND)]),
    { heavy: false, by: 'light-history', worstMs: 30 * SECOND }, 'the quick gate is not the full suite');

  assert.deepEqual(heavyOf('node scripts/x.mjs # heavy'), { heavy: true, by: 'plan' }, 'the plan\'s word');
  assert.deepEqual(heavyOf('node scripts/x.mjs # heavy', [run('node scripts/x.mjs # heavy', 2 * SECOND)]), { heavy: true, by: 'plan' },
    'whatever the history says');
  assert.deepEqual(heavyOf('echo "# heavy"'), { heavy: false, by: 'not-a-runner' }, 'a quoted `#` is not a comment');

  assert.deepEqual(heavyOf('vitest run'), { heavy: true, by: 'lead' }, 'an unmeasured runner keeps today\'s rule');
  assert.deepEqual(heavyOf('grep -c x f'), { heavy: false, by: 'not-a-runner' }, 'and an unmeasured grep is not one');
});

test('HO-2: a run its clock cut past five minutes ran at least that long — heavy; a cut sooner says nothing', () => {
  const quick = Array.from({ length: 9 }, () => run(PYTEST, 30 * SECOND));
  assert.deepEqual(heavyOf(PYTEST, [...quick, run(PYTEST, 30 * MINUTE, { timedOut: true, code: 124, ok: false })]),
    { heavy: true, by: 'history', worstMs: 30 * MINUTE }, 'a 30-minute cut is heavy, whatever the runs before it');
  assert.deepEqual(heavyOf(PYTEST, [...quick, run(PYTEST, 2 * MINUTE, { timedOut: true, code: 124, ok: false })]),
    { heavy: false, by: 'light-history', worstMs: 30 * SECOND }, 'a 2-minute cut proves nothing past the bar');
  assert.deepEqual(heavyOf('grep -c x f', [run('grep -c x f', 2 * MINUTE, { timedOut: true, code: 124, ok: false })]),
    { heavy: false, by: 'not-a-runner' }, 'only short cuts on file: the line counts as never measured');
});

test('HO-3: the history is the same tier\'s, a whole line\'s, and only its last ten runs', () => {
  const rows = [run(PYTEST, 30 * SECOND), run(PYTEST, 6 * MINUTE, { tier: 'phase' })];
  assert.deepEqual(heavyOf(PYTEST, rows), { heavy: false, by: 'light-history', worstMs: 30 * SECOND }, 'the full line reads its own runs');
  assert.deepEqual(heavyOf(PYTEST, rows, 'phase'), { heavy: true, by: 'history', worstMs: 6 * MINUTE }, 'and the selected form its own');
  assert.deepEqual(heavyOf(PYTEST, [run(PYTEST, 6 * MINUTE, { chain: 'cd x && pytest' }), run(PYTEST, 30 * SECOND)]),
    { heavy: false, by: 'light-history', worstMs: 30 * SECOND }, 'a chain member\'s run is not the line\'s');
  const old = [run(PYTEST, 6 * MINUTE), ...Array.from({ length: 10 }, () => run(PYTEST, 30 * SECOND))];
  assert.deepEqual(heavyOf(PYTEST, old), { heavy: false, by: 'light-history', worstMs: 30 * SECOND }, 'eleven runs back is out of the window');
});

test('HO-4: a quoted assignment is one word — `VERIFY_ONLY="a b" task verify:local` is the full suite', () => {
  const line = 'VERIFY_ONLY="tests/a tests/b" task verify:local';
  assert.deepEqual(heavyOf(line, [run(line, 30 * SECOND)]), { heavy: true, by: 'suite' });
  assert.equal(heavyCommand(line), true, 'the leads read it too — before, the lead was `tests/b"`');
  assert.equal(heavyCommand('FOO="a;b" npm test'), true, 'a separator inside quotes splits nothing');
  assert.equal(heavyCommand('cd services/api && task verify:local'), true);
  assert.equal(heavyCommand('grep -c "#" f'), false);
});

/* ------------------------------------------------------------------ *
 * Through the runner's seat
 * ------------------------------------------------------------------ */

/** Two consoles on one machine of 14 cores (two seats), both held by another console's `task verify:local`. */
async function heldMachine() {
  const home = scratch('pc-ho5-');
  const env = { ...process.env, XDG_STATE_HOME: home };
  const quiet = () => ({ avg5: 1, cores: 14, factor: 1.5, busy: 0 });
  const other = new Scheduler({ load: quiet, jobs: new MachineJobs(env), instanceId: 'hub', heavyPollMs: 10 });
  const mine = new Scheduler({ load: quiet, jobs: new MachineJobs(env), instanceId: 'pe-hub', heavyPollMs: 10 });
  const suite = (slug: string) => other.heavyJob({ slug, phase: 1, runId: `run-${slug}`, purpose: 'verify', command: 'task verify:local' });
  const held = [await suite('a'), await suite('b')];
  assert.equal(mine.heavyBudget(), 2);
  return { mine, held, close: () => { other.close(); mine.close(); } };
}

/** A runner whose phase 1 asks `mine` for its seats, with this console's ledger holding `rows`. */
function seatOf(mine: Scheduler, rows: LedgerRow[]) {
  const root = scratch('pc-ho5-root-');
  appendLedger(verificationsFile(root, 'demo'), rows);
  const lines: { event: string; phase: number; data: Record<string, unknown> }[] = [];
  const runner = new Runner({
    scriptsDir: '/nonexistent', spawn: async () => { throw new Error('no spawn'); }, verificationText: () => '', scheduler: mine,
  } as never);
  const handle = runner as never as Record<string, unknown>;
  handle.state = newRun({ slug: 'demo', root } as never);
  handle.persist = () => {};
  handle.record = (event: string, data: Record<string, unknown>, phase: number) => { lines.push({ event, phase, data }); };
  const heavySeat = handle.heavySeat as (phase: number, purpose: 'verify', urgent: () => boolean) => {
    gate: (command: string) => Promise<number | null>; done: () => void;
  };
  return { seat: heavySeat.call(runner, 1, 'verify', () => true), lines };
}

test('HO-5: a light two-file pytest runs while both seats are held by `task verify:local` jobs — it asks for no seat', async () => {
  const { mine, held, close } = await heldMachine();
  try {
    const { seat, lines } = seatOf(mine, [run(PYTEST, 40 * SECOND), run(PYTEST, 110 * SECOND)]);
    const started = Date.now();
    assert.equal(await seat.gate(PYTEST), null, 'no seat, no wait: the line runs now');
    assert.ok(Date.now() - started < 1_000, 'at once');
    assert.equal(mine.snapshot().jobs!.waiting.length, 0, 'nothing joined the machine\'s line');
    assert.deepEqual(lines.filter((line) => line.event.startsWith('phase.verify-')), [], 'nothing queued, nothing journalled');
    seat.done();
  } finally {
    for (const grant of held) grant.release();
    close();
  }
});

test('HO-5: a line with a 6-minute run waits for a seat, and `phase.verify-queued` names `heavyBy` and `worstMs`', async () => {
  const { mine, held, close } = await heldMachine();
  try {
    const line = 'node --test a.test.ts b.test.ts';
    const { seat, lines } = seatOf(mine, [run(line, 40 * SECOND), run(line, 6 * MINUTE)]);
    let seated = false;
    const waiting = seat.gate(line).then((waited) => { seated = true; return waited; });
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(seated, false, 'both seats are held: it waits');
    const queued = lines.find((entry) => entry.event === 'phase.verify-queued');
    assert.ok(queued, 'the wait is journalled');
    assert.equal(queued!.data.heavyBy, 'history');
    assert.equal(queued!.data.worstMs, 6 * MINUTE);
    assert.match(String(queued!.data.sentence), /\(heavy: its slowest recent run took 6 min\)$/, 'and the queue says why it needs a seat');
    const view = mine.snapshot().jobs!;
    assert.deepEqual(view.waiting.filter((row) => row.own).map((row) => [row.heavyBy, row.worstMs]), [['history', 6 * MINUTE]],
      'the Queue page carries why');
    assert.deepEqual(view.running.map((row) => row.command), ['task verify:local', 'task verify:local']);
    held[0]!.release();
    assert.equal(typeof await waiting, 'number', 'a seat freed: it runs');
    assert.ok(lines.some((entry) => entry.event === 'phase.verify-dequeued'), 'and the seat it took is journalled');
    assert.deepEqual(mine.snapshot().jobs!.running.filter((row) => row.own).map((row) => [row.heavyBy, row.worstMs]), [['history', 6 * MINUTE]],
      'its token carries why, for every console\'s queue');
    seat.done();
  } finally {
    for (const grant of held) grant.release();
    close();
  }
});
