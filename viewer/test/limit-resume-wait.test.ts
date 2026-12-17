/**
 * A declared wait that STANDS is never boarded on a relaunch (steady-console
 * phase 3, #540). Measured on hub 4123 (run cf8f2712ffc5): phase 22 declared `waiting-external` on a `cmd:` ref with a
 * `date:` backstop at 16:10Z; at 23:59:22Z the usage-limit clock relaunched the
 * run and the relaunch BOARDED the phase as an expired wait. Its gate read died,
 * the phase was parked `gated`, and the run went `parked` nothing-ready with no
 * `waitUntil` — a watched ref and no clock. A person's Continue already kept a
 * standing wait (#245, `cutWaitsForResume`); the clock's, the usage limit's and
 * the boot's relaunches did not. The declaration decides now, on every door.
 *
 *  - LR-1 the usage-limit door: `run.limit-resume` relaunches the run, the
 *    phase is restated `waiting` on its backstop (`phase.wait-restored`),
 *    nothing is spawned or gated, the run waits with `waitUntil` = the backstop
 *    — and once the ref exits 0 the next watch pass journals
 *    `phase.watch-landed` and resumes the phase's OWN session;
 *  - LR-2 a relaunch at the wait budget's end (the incident's own instant): the
 *    budget is spent, the phase parks on its refs before any session, and the
 *    run's clock is the backstop rather than a six-hour look-again;
 *  - LR-3 the rule and the clocks as functions: `standingWait` answers only
 *    while the wait stands, and a run parked beside a refs-only wait carries
 *    its backstop (`carryWaitClock`).
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Journal } from '../server/runner/journal.ts';
import { Runner } from '../server/runner/runner.ts';
import type { SpawnRequest, SpawnOutcome } from '../server/runner/spawn.ts';
import { carryWaitClock, loadRun, newRun, phaseRecord, saveRun, soonestWaitingClock, type PhaseRecord, type RunState } from '../server/runner/state.ts';
// A namespace import, so a tree without `standingWait` fails LR-3 alone.
import * as refs from '../server/watch-refs.ts';
import { FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';

const { Service } = await import('../server/service.ts');

const HOUR = 3_600_000;

const PLAN = `---
slug: alpha
status: active
phases: 1
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | waits | — | — | r | x |

### Phase 1 — waits
- **Size:** S
`;

function ok(sessionId: string): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId, costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 10, argv: [], injected: 0,
  };
}

/** Poll `check` every 25 ms for at most `ms`; answer whether it came true. */
async function settle(check: () => boolean, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((done) => { setTimeout(done, 25); });
  }
  return check();
}

/**
 * A plan root whose engine reads phase 1 `in-progress` (its session wrote an
 * in-progress handoff before it declared the wait) until `done-1` exists.
 */
function planRoot(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/usr/bin/env bash
mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if [ -f "${root}/done-1" ]; then echo "done: 1"; echo "in-progress: "; else echo "done: "; echo "in-progress: 1"; fi
    echo "ready: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --size) echo S ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(scripts, 'phase-lock.sh'), FREE_LOCK_SH, { mode: 0o755 });
  writeFileSync(join(scripts, 'validate.sh'), VALIDATE_OK_SH, { mode: 0o755 });
  return { root, scripts };
}

/** A run the usage limit paused, its phase 1 waiting on `cmdRef` with `backstop` beside it. */
function pausedRun(root: string, o: { clock: string; declaredAt: string; budgetMs: number; cmdRef: string; backstop: string }): RunState {
  const stored = newRun({ slug: 'alpha', root });
  stored.onlyPhases = [1];
  stored.status = 'paused';
  stored.stoppedBy = 'system';
  stored.waitReason = 'usage-limit';
  stored.waitUntil = o.clock;
  const one = phaseRecord(stored, 1);
  one.status = 'waiting';
  one.parkedUntil = o.clock;
  one.sessionId = 'sess-1';
  one.startedAt = o.declaredAt;
  one.declared = {
    status: 'waiting-external', by: 'session', at: o.declaredAt, reason: 'the deploy job runs elsewhere',
    watch: [o.cmdRef, `date:${o.backstop}`], budget: { ms: o.budgetMs, source: 'phase' },
  };
  // The park the declaration made: open, since the phase still waits.
  one.waitHistory = [{ parkedFrom: o.declaredAt, parkedUntil: o.clock, by: 'session' }];
  saveRun(stored);
  return stored;
}

type Line = { event: string; phase?: number; data?: Record<string, unknown> };
const journalOf = (root: string, runId: string) => Journal.for(root, 'alpha', runId).read() as Line[];
const named = (lines: Line[], event: string) => lines.filter((line) => line.event === event);

test('LR-1 (#540): run.limit-resume keeps a standing declared wait — restated waiting on its backstop, no session, no gate, the run waiting on that clock; the ref\'s exit 0 lands on the next watch pass and resumes the phase\'s own session', async () => {
  const { root, scripts } = planRoot('pc-limit-resume-wait-');
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, scriptsDir: scripts, logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  try {
    assert.equal(svc.open(root).ok, true);
    // The watch clock ticks when this test says so, on a clock it can move.
    let skew = 0;
    svc.watchClock.close();
    svc.watchClock.setClock({ now: () => Date.now() + skew, setTimeout: () => 0 as never, clearTimeout: () => {} } as never);
    svc.watchClock.open();

    const spawns: SpawnRequest[] = [];
    const runner = new Runner({
      scriptsDir: scripts, verificationText: () => '`true`',
      spawn: async (request: SpawnRequest) => {
        spawns.push(request);
        writeFileSync(join(root, 'done-1'), '');
        return ok('sess-1');
      },
    } as never);
    (svc as unknown as { runners: Map<string, Runner> }).runners.set('alpha', runner);
    const starts: Record<string, unknown>[] = [];
    (svc as unknown as { startRun: (slug: string, opts: Record<string, unknown>) => Promise<unknown> }).startRun = async (slug, opts) => {
      starts.push(opts);
      if (runner.busy()) return null;
      return runner.start({ slug, root, resumeRunId: opts.resumeRunId, onlyPhases: opts.onlyPhases, autonomy: 'keep-going' } as never);
    };

    const now = Date.now();
    const landedFile = join(root, 'deploy-finished');
    const cmdRef = `cmd:test -f ${landedFile}`;
    const backstop = new Date(now + 6 * HOUR).toISOString();
    const stored = pausedRun(root, {
      clock: new Date(now - 1_000).toISOString(), declaredAt: new Date(now - 2 * HOUR).toISOString(),
      budgetMs: 24 * HOUR, cmdRef, backstop,
    });

    await (svc as unknown as { resumeLimitPaused: (slug: string, runId: string) => Promise<void> }).resumeLimitPaused('alpha', stored.id);
    await runner.wait();

    let lines = journalOf(root, stored.id);
    assert.equal(named(lines, 'run.limit-resume').length, 1, 'the usage-limit clock fired');
    assert.equal(starts.length, 1, 'and relaunched the run');
    assert.equal(starts[0]!.resumeRunId, stored.id);
    assert.equal(spawns.length, 0, 'no session was boarded onto a wait that stands');
    assert.deepEqual(named(lines, 'phase.gated'), [], 'no gate verdict on it');
    assert.deepEqual(named(lines, 'phase.start'), []);
    const restated = named(lines, 'phase.wait-restored');
    assert.equal(restated.length, 1, 'phase.wait-restored, once');
    assert.equal(restated[0]!.phase, 1);
    assert.deepEqual(
      [restated[0]!.data?.was, restated[0]!.data?.until, restated[0]!.data?.refs, restated[0]!.data?.backstop],
      ['waiting', backstop, [cmdRef], `date:${backstop}`],
    );
    // The loop's own last word, and what it left on disk.
    assert.equal(runner.current()?.status, 'waiting', 'the run waits');
    const state = loadRun(root, 'alpha', stored.id, null)!;
    assert.equal(state.phases['1']?.status, 'waiting', 'the phase reads waiting');
    assert.equal(state.phases['1']?.parkedUntil, backstop, 'on its backstop');
    assert.equal(state.waitUntil, backstop, 'and the run carries the backstop as its clock');

    // Its refs are the watch clock's: the job finishes, the ref exits 0.
    writeFileSync(landedFile, '');
    skew = HOUR;
    await svc.watchClock.tick();
    const resumed = await settle(() => spawns.some((request) => request.resume === 'sess-1'));
    lines = journalOf(root, stored.id);
    const landed = named(lines, 'phase.watch-landed');
    assert.equal(landed.length, 1, 'phase.watch-landed on the next watch pass');
    assert.equal(landed[0]!.data?.ref, cmdRef);
    assert.equal(resumed, true, 'the landing resumed the phase');
    assert.equal(spawns.length, 1, 'one session — the phase\'s own, resumed');
    assert.equal(spawns[0]!.resume, 'sess-1');
    await settle(() => !runner.busy());
    assert.deepEqual(named(journalOf(root, stored.id), 'phase.gated'), [], 'never gated');
  } finally {
    svc.close?.();
    rmSync(root, { recursive: true, force: true });
  }
});

test('LR-2 (#540): a relaunch at the wait budget\'s end parks the phase on its refs before any session, and the run\'s clock is the backstop, not a look-again', async () => {
  const { root, scripts } = planRoot('pc-limit-resume-spent-');
  try {
    const now = Date.now();
    const backstop = new Date(now + 3 * HOUR).toISOString();
    const cmdRef = `cmd:test -f ${join(root, 'never')}`;
    // The incident's instant: the run's clock was the phase's window, and the
    // window was the declared budget's end.
    const stored = pausedRun(root, {
      clock: new Date(now - 1_000).toISOString(), declaredAt: new Date(now - 8 * HOUR - 1_000).toISOString(),
      budgetMs: 8 * HOUR, cmdRef, backstop,
    });
    const spawns: SpawnRequest[] = [];
    const runner = new Runner({
      scriptsDir: scripts, verificationText: () => '`true`',
      spawn: async (request: SpawnRequest) => { spawns.push(request); return ok('sess-2'); },
    } as never);
    await runner.start({ slug: 'alpha', root, resumeRunId: stored.id, onlyPhases: [1], autonomy: 'keep-going' } as never);
    await runner.wait();

    const lines = journalOf(root, stored.id);
    assert.equal(spawns.length, 0, 'no session');
    assert.deepEqual(named(lines, 'phase.gated'), [], 'no gate verdict');
    assert.equal(named(lines, 'phase.wait-budget-spent').length, 1, 'the budget is spent and said so');
    assert.equal(runner.current()?.status, 'waiting', 'the run waits, never parked nothing-ready');
    const state = loadRun(root, 'alpha', stored.id, null)!;
    const one = state.phases['1']!;
    assert.equal(one.status, 'waiting', 'it waits on its refs');
    assert.ok(one.declared?.budgetSpent, 'with its budget spent');
    assert.equal(state.waitUntil, backstop, 'on the backstop — not a six-hour look-again');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LR-3 (#540): standingWait answers while the wait stands; a run parked beside a refs-only wait carries its backstop', () => {
  const now = Date.now();
  const backstop = new Date(now + 6 * HOUR).toISOString();
  const wait = (patch: Partial<NonNullable<PhaseRecord['declared']>> = {}, extra: Partial<PhaseRecord> = {}): PhaseRecord => ({
    phase: 1, status: 'waiting',
    declared: {
      status: 'waiting-external', by: 'session', at: new Date(now - HOUR).toISOString(),
      watch: ['cmd:true', `date:${backstop}`], budget: { ms: 24 * HOUR, source: 'phase' }, ...patch,
    },
    ...extra,
  }) as PhaseRecord;

  assert.deepEqual(refs.standingWait(wait(), now), { until: backstop, refs: ['cmd:true'], backstop: `date:${backstop}` },
    'a pending ref, its backstop ahead, its budget unspent: it stands, until the backstop');
  const budgetEnd = new Date(now + 2 * HOUR).toISOString();
  assert.equal(refs.standingWait(wait({ budget: { ms: 3 * HOUR, source: 'phase' } }), now)?.until, budgetEnd,
    'a budget that ends first is the clock');
  assert.equal(refs.standingWait(wait({ landed: { ref: 'cmd:true', at: new Date(now).toISOString(), resumes: 1 } }), now), null, 'landed');
  assert.equal(refs.standingWait(wait({ budgetSpent: { at: new Date(now).toISOString(), ledger: 'budget' } }), now), null, 'spent');
  assert.equal(refs.standingWait(wait({ by: 'watchdog' }), now), null, 'the console\'s own inference');
  assert.equal(refs.standingWait(wait({ watch: [`date:${backstop}`] }), now), null, 'a date alone is a clock, not a pending ref');
  assert.equal(refs.standingWait(wait({ watch: ['cmd:true', `date:${new Date(now - 1).toISOString()}`] }), now), null, 'backstop passed');
  assert.equal(refs.standingWait(wait({ status: 'blocked' }), now), null, 'not a wait');

  // A refs-only wait (its budget spent, no clock of its own) beside a run that parks.
  const state = newRun({ slug: 'alpha', root: tmpdir() });
  Object.assign(phaseRecord(state, 1), wait({ budgetSpent: { at: new Date(now).toISOString(), ledger: 'budget' } }));
  assert.equal(soonestWaitingClock(state, now), backstop, 'its backstop is the run\'s soonest clock');
  assert.equal(soonestWaitingClock(state, Date.parse(backstop) + 1), null, 'until it passes');
  state.status = 'parked';
  state.waitUntil = null;
  assert.equal(carryWaitClock(state), backstop, 'the park carries it');
  assert.equal(state.waitUntil, backstop);
  assert.equal(state.waitReason, 'external');
});
