/**
 * A waiting run's `cmd:` refs are asked on their cadence, and again at every
 * wake before the run parks again (steady-console phase 18, #481).
 *
 * Measured on hub 4123 (run `deal-stage-v2`/20f31af84e4f, 2026-10-31): phase 8
 * declared `waiting-external` on `cmd:/bin/test -f /tmp/ds2-p8/l5.exit` beside a
 * detached verify (`keepsLane: detached-verify`); the journal shows one
 * `phase.watch-checked` at 02:04:31Z, the file was written at 02:42Z, and at
 * 02:53:06Z the run woke on phase 15's clock, re-held phase 15 behind phase 8
 * and parked again until the next day — nothing asked the ref at the wake. The
 * journal's one line proves nothing by itself: a `pending` to `pending` probe
 * writes no line. So these read the ROW — its `runs` and `checkedAt`.
 *
 *  - WR-1 the cadence: a stored run `waiting` on phase 2's `date:` clock (and one
 *    `paused` by the usage limit), phase 1 `waiting` on `cmd:"test -f <file>"`
 *    inside a four-hour declared window with `keepsLane.reason`
 *    `detached-verify`, with and without an idle in-memory `Runner` for the
 *    plan: the row counts a run at +0, +5 and +20 minutes, and once the file
 *    exists the next due pass reads `landed` and offers the landing before the
 *    run's `waitUntil`;
 *  - WR-2 the wake: `resumeLimitPaused` and `resumeOverdueWait` ask every
 *    outstanding ref of every waiting phase — the `cmd:` one included — before
 *    `startRun`, journalled `run.refs-probed`; the answer is folded into the
 *    row and the wake's own start relaunches the run, which boards a phase
 *    whose ref landed (`standingWait` restates no wait behind a landed row) —
 *    so a landed ref's phase resumes on it, and the run records no new
 *    `waitUntil` while a ref reads `landed`. The landing is not offered to a
 *    second door that would race the start — the run resumes once (SHD-6 and
 *    SLF-5 hold that door); once the start has a live loop, the landing goes
 *    to that loop's own lanes (`deliverLanded`, WR-3).
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Journal } from '../server/runner/journal.ts';
import { Runner } from '../server/runner/runner.ts';
import { loadRun, newRun, phaseRecord, saveRun, type RunState } from '../server/runner/state.ts';
import { Service } from '../server/service.ts';
import { standingWait } from '../server/watch-refs.ts';
import { FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms: number): string => new Date(ms).toISOString();

const PLAN = `---
slug: alpha
status: active
phases: 2
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | detached verify | — | — | r | x |
| 2 | dated wait | — | — | s | x |

### Phase 1 — detached verify
- **Size:** S

### Phase 2 — dated wait
- **Size:** S
`;

function planRoot(prefix: string): { root: string; scripts: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/usr/bin/env bash
mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block) echo "done: "; echo "in-progress: 1 2"; echo "ready: "; echo "stuck: "; echo "waiting: " ;;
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

/**
 * The incident's shape: phase 1 waits on its own detached verify's sentinel
 * inside a four-hour window; phase 2 waits on a date three hours out, which is
 * the run's clock.
 */
function storedRun(root: string, o: { status: 'waiting' | 'paused'; now: number; cmdRef: string; clock?: number }): RunState {
  const stored = newRun({ slug: 'alpha', root });
  stored.onlyPhases = [1, 2];
  stored.status = o.status;
  stored.stoppedBy = 'system';
  stored.waitReason = o.status === 'paused' ? 'usage-limit' : 'external';
  const clock = o.clock ?? o.now + 3 * HOUR;
  stored.waitUntil = iso(clock);
  const one = phaseRecord(stored, 1);
  one.status = 'waiting';
  one.sessionId = 'sess-1';
  one.startedAt = iso(o.now - MIN);
  one.parkedUntil = iso(o.now + 4 * HOUR);
  one.declared = {
    status: 'waiting-external', by: 'session', at: iso(o.now), requested: iso(o.now + 4 * HOUR),
    reason: 'the verify runs detached; its sentinel is the watch', watch: [o.cmdRef],
    budget: { ms: 24 * HOUR, source: 'phase' },
  } as NonNullable<typeof one.declared>;
  one.keepsLane = { at: iso(o.now), reason: 'detached-verify', sessionId: 'sess-1', paths: 0, watch: o.cmdRef };
  one.waitHistory = [{ parkedFrom: iso(o.now), parkedUntil: iso(o.now + 4 * HOUR), by: 'session' }];
  const two = phaseRecord(stored, 2);
  two.status = 'waiting';
  two.sessionId = 'sess-2';
  two.startedAt = iso(o.now - MIN);
  two.parkedUntil = iso(clock);
  two.declared = {
    status: 'waiting-external', by: 'session', at: iso(o.now), reason: 'a date', watch: [`date:${iso(clock)}`],
    budget: { ms: 24 * HOUR, source: 'phase' },
  } as NonNullable<typeof two.declared>;
  two.waitHistory = [{ parkedFrom: iso(o.now), parkedUntil: iso(clock), by: 'session' }];
  saveRun(stored);
  return stored;
}

type Line = { event: string; phase?: number; data?: Record<string, unknown> };
const journalOf = (root: string, runId: string): Line[] => Journal.for(root, 'alpha', runId).read() as Line[];

type Harness = {
  svc: InstanceType<typeof Service>;
  root: string;
  scripts: string;
  setSkew: (ms: number) => void;
  now: () => number;
  offers: { phase: number; ref: string; at: number }[];
  close: () => void;
};

function harness(prefix: string, o: { stubLanding?: boolean } = {}): Harness {
  const { root, scripts } = planRoot(prefix);
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, scriptsDir: scripts, logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  let skew = 0;
  const now = (): number => Date.now() + skew;
  svc.watchClock.close();
  svc.watchClock.setClock({ now, setTimeout: () => 0 as never, clearTimeout: () => {} } as never);
  svc.watchClock.open();
  const offers: Harness['offers'] = [];
  if (o.stubLanding !== false) {
    (svc as unknown as { onWatchLanded: (...args: unknown[]) => Promise<string> }).onWatchLanded = async (_slug, _state, phase, landed) => {
      offers.push({ phase: phase as number, ref: (landed as { ref: string }).ref, at: now() });
      return 'deferred';
    };
  }
  return {
    svc, root, scripts, now, offers,
    setSkew: (ms) => { skew = ms; },
    close: () => { svc.close?.(); rmSync(root, { recursive: true, force: true }); },
  };
}

/** An idle Runner holding the plan: it drove the run to its park and answers `current()` with that state. */
function idleRunner(h: Harness, runId: string): Runner {
  const runner = new Runner({ scriptsDir: h.scripts, verificationText: () => '`true`', spawn: async () => { throw new Error('no session in this test'); } } as never);
  (runner as unknown as { state: RunState | null }).state = loadRun(h.root, 'alpha', runId, null);
  (h.svc as unknown as { runners: Map<string, Runner> }).runners.set('alpha', runner);
  return runner;
}

const rowOf = (root: string, runId: string, ref: string) =>
  loadRun(root, 'alpha', runId, null)?.phases['1']?.watchState?.refs.find((row) => row.ref === ref);

for (const status of ['waiting', 'paused'] as const) {
  for (const withRunner of [false, true]) {
    test(`WR-1 (#481): a ${status} run's cmd: ref is asked at +0, +5 and +20 minutes, and its landing is offered before the run's clock — ${withRunner ? 'an idle Runner holds the plan' : 'no Runner in memory'}`, async () => {
      const h = harness(`pc-wr1-${status}-${withRunner ? 'r' : 'n'}-`);
      try {
        const t0 = Date.now();
        const sentinel = join(h.root, 'l5.exit');
        const cmdRef = `cmd:test -f ${sentinel}`;
        const stored = storedRun(h.root, { status, now: t0, cmdRef });
        if (withRunner) idleRunner(h, stored.id);

        const seen: { at: number; runs: number | undefined; checkedAt: string | undefined }[] = [];
        for (const minutes of [0, 5, 20]) {
          h.setSkew(minutes * MIN + 1_000);
          await h.svc.watchClock.tick();
          const row = rowOf(h.root, stored.id, cmdRef);
          seen.push({ at: minutes, runs: row?.runs, checkedAt: row?.checkedAt });
        }
        assert.deepEqual(seen.map((s) => s.runs), [1, 2, 3], `the row counts a run at +0, +5 and +20 min: ${JSON.stringify(seen)}`);
        for (const s of seen) {
          assert.ok(s.checkedAt && Math.abs(Date.parse(s.checkedAt) - (t0 + s.at * MIN + 1_000)) < 5_000,
            `checked at +${s.at} min: ${s.checkedAt}`);
        }
        assert.equal(rowOf(h.root, stored.id, cmdRef)?.state, 'pending');

        // The verify ends; its sentinel appears. The next due pass lands it.
        writeFileSync(sentinel, '201');
        const due = rowOf(h.root, stored.id, cmdRef)?.nextDueAt;
        assert.ok(typeof due === 'number', 'the row carries its next due time');
        h.setSkew(due! - Date.now() + 1_000);
        await h.svc.watchClock.tick();
        assert.equal(rowOf(h.root, stored.id, cmdRef)?.state, 'landed', 'the next due pass reads landed');
        assert.equal(h.offers.length, 1, 'and offers the landing');
        assert.deepEqual([h.offers[0]!.phase, h.offers[0]!.ref], [1, cmdRef]);
        assert.ok(h.offers[0]!.at < Date.parse(stored.waitUntil!), 'before the run\'s waitUntil');
      } finally {
        h.close();
      }
    });
  }
}

type Wake = (h: Harness, runId: string) => Promise<unknown>;
const wakes: [string, Wake][] = [
  ['resumeLimitPaused', (h, runId) => (h.svc as unknown as { resumeLimitPaused: (s: string, r: string) => Promise<void> }).resumeLimitPaused('alpha', runId)],
  ['resumeOverdueWait', (h, runId) => h.svc.resumeOverdueWait('alpha', runId, 'timer', { count: false })],
];

for (const [door, wake] of wakes) {
  test(`WR-2 (#481): ${door} asks every outstanding ref — the cmd: one included — before startRun, journalled run.refs-probed; a landed ref resumes its phase and no new waitUntil is recorded`, async () => {
    const h = harness(`pc-wr2-${door}-`);
    try {
      const t0 = Date.now();
      const sentinel = join(h.root, 'l5.exit');
      const cmdRef = `cmd:test -f ${sentinel}`;
      // The run's clock is phase 2's date — already due for this door.
      const lateBy = door === 'resumeOverdueWait' ? 30 * MIN : 1_000;
      const stored = storedRun(h.root, { status: 'paused', now: t0 - 2 * HOUR, cmdRef, clock: t0 - lateBy });
      // The ref was asked once at the declaration and read pending.
      const one = stored.phases['1']!;
      one.watchState = { at: iso(t0 - 2 * HOUR), refs: [{ ref: cmdRef, scheme: 'cmd', state: 'pending', detail: 'exit 1', checkedAt: iso(t0 - 2 * HOUR), runs: 1, nextDueAt: t0 + HOUR }] };
      saveRun(stored);
      writeFileSync(sentinel, '201');

      const order: string[] = [];
      (h.svc as unknown as { startRun: (slug: string, opts: Record<string, unknown>) => Promise<unknown> }).startRun = async () => {
        order.push('startRun');
        return null;
      };
      await wake(h, stored.id);

      const lines = journalOf(h.root, stored.id);
      const probed = lines.filter((line) => line.event === 'run.refs-probed');
      assert.equal(probed.length, 1, `run.refs-probed, once: ${lines.map((l) => l.event).join(' ')}`);
      const refs = probed[0]!.data?.refs as { phase: number; ref: string; state: string }[];
      assert.ok(refs.some((r) => r.phase === 1 && r.ref === cmdRef && r.state === 'landed'), `the cmd: ref was asked and landed: ${JSON.stringify(refs)}`);
      assert.ok(refs.some((r) => r.phase === 2 && r.ref.startsWith('date:') && r.state === 'landed'), 'phase 2\'s date too');
      const state = loadRun(h.root, 'alpha', stored.id, null)!;
      assert.equal(state.phases['1']?.watchState?.refs.find((r) => r.ref === cmdRef)?.state, 'landed', 'folded into the row');
      assert.equal(standingWait(state.phases['1']!, Date.now()), null, 'the relaunch restates no wait behind the landed row — it boards the phase');
      assert.deepEqual(order, ['startRun'], 'the wake\'s own start relaunches the run, once');
      assert.deepEqual(h.offers, [], 'with no live loop the landing is folded, never offered to a second door that would race the start');
      // The probe came before any start.
      const probedSeq = (probed[0] as { seq?: number }).seq ?? 0;
      assert.ok(!lines.some((line) => line.event === 'run.limit-resume' && ((line as { seq?: number }).seq ?? 0) < probedSeq),
        'refs asked before the relaunch');
      // No new wait clock while a ref reads landed.
      assert.ok(!lines.some((line) => line.event === 'run.waiting-external'
        && ((line as { seq?: number }).seq ?? 0) > probedSeq
        && (line.data?.phases as number[] | undefined)?.includes(1)), 'no re-park of the landed phase');
    } finally {
      h.close();
    }
  });
}

test('WR-3 (#481): a landed ref at the wake resumes the phase\'s own session on the wake\'s own relaunch, and the run is not parked again on a new clock', async () => {
  const h = harness('pc-wr3-', { stubLanding: false });
  try {
    const t0 = Date.now();
    const sentinel = join(h.root, 'l5.exit');
    const cmdRef = `cmd:test -f ${sentinel}`;
    const stored = storedRun(h.root, { status: 'paused', now: t0 - 2 * HOUR, cmdRef, clock: t0 - 1_000 });
    writeFileSync(sentinel, '201');
    const spawns: { resume?: string }[] = [];
    const runner = new Runner({
      scriptsDir: h.scripts, verificationText: () => '`true`',
      spawn: async (request: { resume?: string }) => {
        spawns.push(request);
        return { signal: { subtype: 'success', code: 0, text: '' }, sessionId: 'sess-1', costUsd: 0.01, turns: 1, resultText: 'done', durationMs: 5, argv: [], injected: 0 };
      },
    } as never);
    (h.svc as unknown as { runners: Map<string, Runner> }).runners.set('alpha', runner);
    (h.svc as unknown as { startRun: (slug: string, opts: Record<string, unknown>) => Promise<unknown> }).startRun = async (slug, opts) => {
      if (runner.busy()) return null;
      return runner.start({ slug, root: h.root, resumeRunId: opts.resumeRunId, onlyPhases: opts.onlyPhases, autonomy: 'keep-going' } as never);
    };
    await (h.svc as unknown as { resumeLimitPaused: (s: string, r: string) => Promise<void> }).resumeLimitPaused('alpha', stored.id);
    const end = Date.now() + 15_000;
    while (Date.now() < end && !spawns.some((s) => s.resume === 'sess-1')) await new Promise((done) => { setTimeout(done, 25); });
    await runner.wait();
    assert.ok(spawns.some((s) => s.resume === 'sess-1'), `phase 1's own session is resumed on its landing: ${JSON.stringify(spawns)}`);
    const lines = journalOf(h.root, stored.id);
    const probedSeq = (lines.find((line) => line.event === 'run.refs-probed') as { seq?: number } | undefined)?.seq;
    assert.ok(probedSeq !== undefined, 'run.refs-probed');
    const reparks = lines.filter((line) => line.event === 'run.waiting-external' && ((line as { seq?: number }).seq ?? 0) > probedSeq!
      && (line.data?.phases as number[] | undefined)?.includes(1) && !spawns.length);
    assert.deepEqual(reparks, [], 'the landed phase is not parked on a new clock');
  } finally {
    h.close();
  }
});
