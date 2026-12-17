/**
 * A phase the console's restart took out of the queue goes back in it at the
 * boot, as it was boarding (steady-console phase 3, #553). Measured on hub
 * 4123 on 2026-12-04 (deal-stage-v2, run 20f31af84e4f): phase 12's landed watch
 * had it queued behind a hand session's lease; `update --when-idle` restarted
 * the console, the queue entry was withdrawn (`phase.queue-closed` withdrawn,
 * `stop`) and the boot found the record `queued` — the withdrawal's own write
 * lost to the exit — which `closeOrphanedEpisodes` could only call `pending`.
 * Over an in-progress board and with no hint, nothing boarded it; the next
 * watch delivery a minute later had the ladder classify it `foreign-live`,
 * `phase.undriven`, and the run parked "nothing is ready to run … waiting on a
 * gate or an earlier phase" — then a second delivery queued it after all.
 *
 *  - RQ-1 the shutdown checkpoint stamps the queued phase (`run.console-
 *    shutdown` names it), and the boot's drive puts it back in the queue on its
 *    first pass — `phase.readopt-requeued`, then `phase.queued` at the age the
 *    withdrawal kept — with no `run.parked`, `phase.undriven`, `phase.situation`
 *    or `phase.rung` between the boot's `run.start` and that `phase.queued`;
 *    when the holder goes, the landing resumes the phase's OWN session;
 *  - RQ-2 a recovery that was queued (a watch landing's `resume`) leaves its
 *    words as the boarding hint the boot re-queues it with.
 */
import './state-sandbox.ts';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Journal } from '../server/runner/journal.ts';
import { Runner } from '../server/runner/runner.ts';
import { runFile } from '../server/runner/run-paths.ts';
import { Scheduler } from '../server/runner/scheduler.ts';
import type { SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';
import { flushRunSaves, loadRun, newRun, phaseRecord, saveRun, setPersistFullEvery, type RunState } from '../server/runner/state.ts';
import { FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';

const QUEUE_AGE = '2026-12-03T20:55:39.170Z';

// Every save a whole file, so the file copied at the exit IS the run the exit left.
before(() => { setPersistFullEvery(0); });
after(() => { setPersistFullEvery(60_000); });

type Line = { seq: number; event: string; phase?: number; data?: Record<string, unknown> };

async function settle(check: () => boolean, ms = 20_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((done) => { setTimeout(done, 25); });
  }
  return check();
}

function ok(sessionId: string): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId, costUsd: 0.01, turns: 2, resultText: 'done', durationMs: 5, argv: [], injected: 0,
  };
}

/** A one-phase plan whose phase reads `in-progress` until `done-1` exists. */
function plan() {
  const root = mkdtempSync(join(tmpdir(), 'pc-readopt-queued-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/usr/bin/env bash
mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if [ -f "${root}/done-1" ]; then echo "done: 1"; echo "in-progress: "; else echo "done: "; echo "in-progress: 1"; fi
    echo "ready: "; echo "stuck: "; echo "waiting: " ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) echo "clear (no gate)" ;;
  --repos) echo web ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(scripts, 'phase-lock.sh'), FREE_LOCK_SH, { mode: 0o755 });
  writeFileSync(join(scripts, 'validate.sh'), VALIDATE_OK_SH, { mode: 0o755 });
  return { root, scripts, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** A hand session's lease on `web`: what the measured phase queued behind. */
const HOLDER = {
  slug: 'hand', phase: null, owner: 'session c96cf393 (pid 2966)', kind: 'session', expired: false,
  scope: ['web'], leaseUntil: Date.now() + 7_200_000,
};

function runnerOver(scripts: string, scheduler: Scheduler, spawns: SpawnRequest[], root: string): Runner {
  return new Runner({
    scriptsDir: scripts, scheduler, verificationText: () => '`true`',
    phaseScope: () => ['web'],
    spawn: async (request: SpawnRequest) => {
      spawns.push(request);
      writeFileSync(join(root, 'done-1'), '');
      return ok(request.resume ?? 'sess-new');
    },
  } as never);
}

const journalOf = (root: string, id: string) => Journal.for(root, 'demo', id).read() as Line[];
/** `RQ_DEBUG=1` prints each step and the journal so far. */
const step = (root: string, id: string, what: string): void => {
  if (!process.env.RQ_DEBUG) return;
  process.stderr.write(`--- ${what}\n${journalOf(root, id).map((l) => `${l.seq} ${l.event} ${l.phase ?? ''} ${JSON.stringify(l.data ?? {}).slice(0, 160)}`).join('\n')}\n`);
};

test('RQ-1 (#553): a landing queued behind a hand session when the console restarts is queued again by the boot — readopt-requeued, its age kept, nothing parked, undriven or classified on the way — and resumes its own session when the lease goes', async () => {
  const { root, scripts, cleanup } = plan();
  try {
    // The phase's watch landed while the run drove: an ending park, `waiting`
    // with its window past and the landing on its declaration.
    const now = Date.now();
    const stored = newRun({ slug: 'demo', root });
    stored.onlyPhases = [1];
    const one = phaseRecord(stored, 1);
    one.status = 'waiting';
    one.parkedUntil = new Date(now - 1_000).toISOString();
    one.sessionId = 'sess-1';
    one.attempts = 1;
    one.attemptStartedAt = new Date(now - 3_600_000).toISOString();
    one.queueSince = QUEUE_AGE;
    one.declared = {
      status: 'waiting-external', by: 'session', at: new Date(now - 3_000_000).toISOString(),
      watch: ['gh:acme/app#run/4723'],
      landed: { ref: 'gh:acme/app#run/4723', detail: 'completed success', at: new Date(now - 1_000).toISOString(), resumes: 1 },
    };
    saveRun(stored);

    // The console before the restart: the landing boards and queues behind the lease.
    const spawnsA: SpawnRequest[] = [];
    const schedulerA = new Scheduler({ locks: () => [HOLDER], max: 4 } as never);
    const a = runnerOver(scripts, schedulerA, spawnsA, root);
    await a.start({ slug: 'demo', root, resumeRunId: stored.id, onlyPhases: [1], autonomy: 'keep-going' } as never);
    setTimeout(() => step(root, stored.id, 'A after 3s'), 3_000).unref();
    assert.equal(await settle(() => journalOf(root, stored.id).some((l) => l.event === 'phase.queued' && l.phase === 1)), true,
      'the landing queued behind the hand session');

    // Minutes in the queue put the `queued` record on disk (the measured boot
    // found its episode still open).
    flushRunSaves();
    // The restart: the checkpoint, then an exit that beats the withdrawal's write.
    await (a as unknown as { checkpointForShutdown: (c: unknown) => Promise<void> })
      .checkpointForShutdown({ intent: 'restart', reason: 'restart (operator via cli from local)' });
    const file = runFile(root, 'demo', stored.id);
    const snapshot = `${file}.at-exit`;
    copyFileSync(file, snapshot);
    step(root, stored.id, 'A checkpointed');
    schedulerA.withdrawRun(stored.id);
    await a.stop?.();
    await a.wait();
    // Everything A still owed the disk lands BEFORE the file is put back the
    // way the exit left it — a write after it would be a console that never died.
    flushRunSaves();
    await new Promise((done) => { setTimeout(done, 200); });
    flushRunSaves();
    step(root, stored.id, 'A ended');
    copyFileSync(snapshot, file);
    rmSync(snapshot);
    schedulerA.close();

    const shutdown = journalOf(root, stored.id).find((l) => l.event === 'run.console-shutdown')!;
    assert.deepEqual(shutdown.data?.requeue, [1], 'the checkpoint names the phase it stamped');
    assert.equal(loadRun(root, 'demo', stored.id, null)!.phases['1']?.requeue?.as, 'park');

    // The boot: a new console, a new scheduler, the lease still held.
    const spawnsB: SpawnRequest[] = [];
    let held = true;
    const schedulerB = new Scheduler({ locks: () => (held ? [HOLDER] : []), max: 4 } as never);
    const b = runnerOver(scripts, schedulerB, spawnsB, root);
    try {
      const bootSeq = journalOf(root, stored.id).at(-1)!.seq;
      await b.start({ slug: 'demo', root, resumeRunId: stored.id, onlyPhases: [1], autonomy: 'keep-going' } as never);
      const queuedAgain = () => journalOf(root, stored.id).find((l) => l.seq > bootSeq && l.event === 'phase.queued' && l.phase === 1);
      assert.equal(await settle(() => Boolean(queuedAgain())), true, 'the boot put it back in the queue');
      const lines = journalOf(root, stored.id).filter((l) => l.seq > bootSeq);
      const start = lines.find((l) => l.event === 'run.start')!;
      const queued = queuedAgain()!;
      const between = lines.filter((l) => l.seq > start.seq && l.seq < queued.seq);
      assert.deepEqual(
        between.filter((l) => ['run.parked', 'phase.undriven', 'phase.situation', 'phase.rung'].includes(l.event)).map((l) => l.event),
        [], 'nothing parked, undriven or classified between the boot and the queue',
      );
      const requeued = between.filter((l) => l.event === 'phase.readopt-requeued');
      assert.equal(requeued.length, 1, 'phase.readopt-requeued, once');
      assert.deepEqual([requeued[0]!.data?.as, requeued[0]!.data?.intent, requeued[0]!.data?.age], ['park', 'restart', QUEUE_AGE]);
      assert.equal(queued.data?.age, QUEUE_AGE, 'queued at the age the withdrawal kept');
      assert.equal(spawnsB.length, 0, 'still behind the lease');

      // The hand session ends; the landing boards as itself.
      held = false;
      schedulerB.poll();
      assert.equal(await settle(() => spawnsB.length > 0), true, 'it boarded when the lease went');
      assert.equal(spawnsB[0]!.resume, 'sess-1', 'the phase\'s own session, resumed — the landing, not a fresh boot');
      await b.wait();
      assert.equal((b.current() as RunState).phases['1']?.requeue, undefined, 'the stamp is spent');
    } finally {
      schedulerB.close();
    }
  } finally { cleanup(); }
});

test('RQ-2 (#553): a queued recovery\'s resume becomes the hint the boot re-queues it with', () => {
  const { root, scripts, cleanup } = plan();
  try {
    const scheduler = new Scheduler({ locks: () => [], max: 4 } as never);
    const runner = runnerOver(scripts, scheduler, [], root);
    const state = newRun({ slug: 'demo', root });
    const one = phaseRecord(state, 1);
    one.status = 'queued';
    one.sessionId = 'sess-7';
    one.queuedAt = new Date(Date.now() - 60_000).toISOString();
    one.queueSince = QUEUE_AGE;
    one.queueReserving = true;
    const internals = runner as unknown as {
      state: RunState; recoveryQueued: unknown; stampRequeues: (intent: string) => number[];
    };
    internals.state = state;
    internals.recoveryQueued = { phase: 1, controller: new AbortController(), options: { mode: 'resume', instruction: 'The deploy landed: verify and close out.' } };
    assert.deepEqual(internals.stampRequeues('restart'), [1]);
    assert.deepEqual(
      [one.requeue?.as, one.requeue?.since, one.requeue?.reserving, one.boardingHint?.brief, one.boardingHint?.sessionId, one.boardingHint?.instruction],
      ['recovery', QUEUE_AGE, true, 'continue', 'sess-7', 'The deploy landed: verify and close out.'],
    );
    scheduler.close();
  } finally { cleanup(); }
});
