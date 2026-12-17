/**
 * A board read that died is not a board (#522, steady-console phase 2).
 *
 * The incident: 2026-11-02 05:29:22Z, run `5d8989d95b58`. Phase 26's session
 * ended with its handoff and INDEX row already `complete`; the board read that
 * `closed()` made then died (exit 139, no output — #509), `readMemoryBlock`
 * answered an empty board, `?? 'unknown'` turned the failed read into a verdict
 * about the phase, and the console nudged a finished session to close out,
 * telling it that its handoff had never been written.
 *
 * CB-1: a board read that dies twice and then reads the phase done sends no
 *       closeout, charges nothing and settles the phase done — `closed()` reads
 *       an unreadable board twice more, on the first two steps of the
 *       engine-busy series.
 * CB-2: a board that never reads sends no closeout and writes no `no-handoff`
 *       halt: the phase settles `interrupted` with its session kept,
 *       `phase.board-unreadable` is journalled, nothing is charged and the run
 *       is not paused — the next readable board reconciles it.
 *
 * The sweep of the three reads that still wrote `unknown` (steady-console
 * phase 3, #522's remaining reads):
 * CB-3: `climb` deferring over an unreadable board records `board:
 *       'unreadable'` on the undriven phase, never `unknown`.
 * CB-4: `composeBrief` asked for a closeout over an unreadable board reads it
 *       once more and, still unreadable, resumes the session with the resume
 *       brief — no closeout prompt, `phase.brief-degraded {asked: closeout,
 *       board: unreadable}`; a re-read that answers gets the closeout prompt
 *       with the board's real word.
 * CB-5: `resumeWithInstruction` over an unreadable board reads it once more and
 *       then sends the instruction with no closeout procedure, saying the
 *       board could not be read.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { readMemoryBlock, type Board } from '../server/engine.ts';
import { Runner } from '../server/runner/runner.ts';
import type { SpawnFn, SpawnOutcome } from '../server/runner/spawn.ts';
import type { RunState } from '../server/runner/state.ts';
import { stubRepo, FREE_LOCK_SH, VALIDATE_OK_SH } from './fixtures/repo.ts';
import { actorFor, situationLabel } from '../shared/situation-model.js';

type Repo = { root: string; scripts: string; markDone: (phase: number) => void; cleanup: () => void };

function stubbedPlan(): Repo {
  const made = stubRepo({
    prefix: 'pc-closed-unreadable-',
    scripts: ({ state: stub }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${stub}"; mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done"; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
  return { ...made, markDone: (phase) => writeFileSync(join(made.state, 'done'), `${phase}\n`) };
}

function ok(sessionId: string): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId, costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 10, argv: [], injected: 0,
  };
}

/** What `readMemoryBlock` makes of the #509 death: exit 139, not one byte said. */
const DEAD: Board = readMemoryBlock({ code: 139, stdout: '', stderr: '', ms: 40, timedOut: false });

type Frame = { event: string; data: Record<string, unknown> };

/**
 * A runner whose board reads die while `dying` is above zero (each read spends
 * one) — the session sets it as it ends, so the first read to die is the one
 * `closed()` makes after the session.
 */
function harness(r: Repo, spawn: SpawnFn, extra: Record<string, unknown> = {}) {
  const frames: Frame[] = [];
  const instance = new Runner({
    scriptsDir: r.scripts, spawn, verificationText: () => '`true`',
    engineBusyBackoffMs: [5, 5, 5],
    onEvent: (event: string, data: unknown) => { frames.push({ event, data: data as Record<string, unknown> }); },
    ...extra,
  } as never);
  const real = (instance as unknown as { board: () => Promise<Board> }).board.bind(instance);
  const dying = { left: 0, reads: 0 };
  (instance as unknown as { board: () => Promise<Board> }).board = async () => {
    dying.reads += 1;
    if (dying.left > 0) { dying.left -= 1; return DEAD; }
    return real();
  };
  return { instance, frames, dying };
}

const journalled = (frames: Frame[], name: string) => frames
  .filter((f) => f.event === 'run:journal' && f.data.event === name)
  .map((f) => (f.data.data ?? {}) as Record<string, unknown>);

test('CB-1: a board read that dies twice and then reads the phase done sends no closeout, charges nothing and settles the phase done', async () => {
  const r = stubbedPlan();
  try {
    const sessions: string[] = [];
    let h: ReturnType<typeof harness>;
    h = harness(r, async () => {
      sessions.push('session');
      r.markDone(1);
      h.dying.left = 2; // the session ends; the next two board reads die
      return ok('sess-1');
    });
    await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await h.instance.wait();
    const state = h.instance.current() as RunState;

    assert.equal(sessions.length, 1, 'no closeout session was started');
    assert.deepEqual(journalled(h.frames, 'phase.closeout'), [], 'and no closeout journalled');
    assert.equal(state.phases['1']?.status, 'done');
    assert.equal(state.consecutiveFailures, 0, 'nothing charged');
    assert.equal(state.halt ?? null, null);
    assert.deepEqual(journalled(h.frames, 'phase.board-unreadable'), [], 'the third read answered: nothing to settle unread');
  } finally { r.cleanup(); }
});

test('CB-2: a board that never reads sends no closeout and no no-handoff halt — the phase settles interrupted, its session kept, phase.board-unreadable journalled', async () => {
  const r = stubbedPlan();
  try {
    const sessions: string[] = [];
    let h: ReturnType<typeof harness>;
    h = harness(r, async () => {
      sessions.push('session');
      h.dying.left = Number.POSITIVE_INFINITY;
      return ok('sess-2');
    });
    await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await h.instance.wait();
    const state = h.instance.current() as RunState;

    assert.equal(sessions.length, 1, 'no closeout session was started');
    assert.deepEqual(journalled(h.frames, 'phase.closeout'), []);
    const record = state.phases['1'];
    assert.equal(record?.status, 'interrupted');
    assert.equal(record?.resumeSessionId, 'sess-2', 'its session kept for the resume');
    assert.notEqual(state.halt?.kind, 'no-handoff', 'never "no handoff was written" over a board nobody read');
    assert.equal(state.consecutiveFailures, 0, 'nothing charged');
    const unread = journalled(h.frames, 'phase.board-unreadable');
    assert.equal(unread.length, 1);
    assert.deepEqual([unread[0].why, unread[0].code, unread[0].reads], ['crash-exit', 139, 3]);
    // The run is not PAUSED by the phase: what stops it afterwards is the drive
    // loop's own engine-busy series running out — the engine's, never the phase's.
    assert.ok(!journalled(h.frames, 'run.halt').some((halt) => /no handoff/.test(String(halt.reason ?? ''))));
    assert.equal(state.halt?.kind ?? 'plan-unreadable', 'plan-unreadable');
  } finally { r.cleanup(); }
});

test('CB-3: climb deferring over an unreadable board records board: unreadable, never unknown', async () => {
  const r = stubbedPlan();
  try {
    const h = harness(r, async () => ok('sess-3'), {
      rungDrivable: (_slug: string, rung: { vehicle: string }) => rung.vehicle === 'timed-park',
    });
    await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1], autoRecover: true } as never);
    await h.instance.wait();
    const state = h.instance.current() as RunState;
    const record = state.phases['1']!;
    delete record.undriven;
    const situation = {
      id: 'blocked-declared', sub: 'external', key: 'blocked-declared:external',
      actor: actorFor('blocked-declared', 'external'), label: situationLabel('blocked-declared', 'external'), why: ['a test'],
    };
    await (h.instance as unknown as { climb: (r: unknown, b: Board, by: string, p: unknown) => Promise<boolean> })
      .climb(record, DEAD, 'test', { situation });
    assert.ok(journalled(h.frames, 'phase.ladder-deferred').length, 'the fixture: the ladder deferred to the healer');
    const after = (h.instance.current() as RunState).phases['1']!;
    assert.equal(after.undriven?.board, 'unreadable', 'the board gave no word, and the record says so');
  } finally { r.cleanup(); }
});

test('CB-4: composeBrief sends no closeout prompt from an unreadable board — read once more, then the resume brief', async () => {
  const r = stubbedPlan();
  try {
    const h = harness(r, async () => ok('sess-4'));
    await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never);
    await h.instance.wait();
    const record = (h.instance.current() as RunState).phases['1']!;
    assert.equal(record.sessionId, 'sess-4', 'the fixture: the phase has a session to resume');
    type Composed = { prompt: string; brief: string; resume?: string; degraded?: string; maxTurns?: number };
    const compose = (board: Board) => (h.instance as unknown as {
      composeBrief: (phase: number, board: Board, hint: unknown, engineText: string) => Promise<Composed>;
    }).composeBrief(1, board, {
      situation: 'done-unrecorded', rung: 'closeout-own-session', brief: 'closeout', sessionId: 'sess-4',
      at: new Date().toISOString(),
    }, 'BOOT phase 1');

    h.dying.left = Number.POSITIVE_INFINITY;
    const reads = h.dying.reads;
    const unread = await compose(DEAD);
    assert.equal(h.dying.reads, reads + 1, 'the board is read once more');
    assert.equal(unread.brief, 'continue');
    assert.equal(unread.resume, 'sess-4', 'the session is still resumed');
    assert.doesNotMatch(unread.prompt, /still reads/, 'no closeout prompt naming a board word nobody read');
    assert.doesNotMatch(unread.prompt, /unknown/);
    const degraded = journalled(h.frames, 'phase.brief-degraded').at(-1);
    assert.equal(degraded?.asked, 'closeout');
    assert.equal(degraded?.board, 'unreadable');
    assert.match(String(degraded?.reason), /the board could not be read \(/);

    h.dying.left = 0;
    const answered = await compose(DEAD);
    assert.equal(answered.brief, 'closeout', 'a re-read that answers gets the closeout');
    assert.match(answered.prompt, /The board still reads "ready"/, 'with the board\'s real word');
  } finally { r.cleanup(); }
});

test('CB-5: resumeWithInstruction over an unreadable board sends no closeout procedure, and says the board could not be read', async () => {
  const r = stubbedPlan();
  try {
    const prompts: string[] = [];
    let h: ReturnType<typeof harness>;
    h = harness(r, async (request) => {
      prompts.push(request.prompt);
      return ok('sess-5');
    });
    const started = await h.instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going', onlyPhases: [1] } as never) as RunState;
    await h.instance.wait();
    assert.equal(prompts.length, 1);

    h.dying.left = Number.POSITIVE_INFINITY;
    const reads = h.dying.reads;
    await h.instance.recover({ slug: 'demo', root: r.root, runId: started.id, phase: 1, mode: 'resume', instruction: 'carry on with the tests', by: 'operator' } as never);
    await h.instance.wait();
    assert.equal(prompts.length, 2, 'the session was resumed');
    const resumed = prompts[1]!;
    assert.match(resumed, /^carry on with the tests/);
    assert.doesNotMatch(resumed, /still reads/, 'no closeout procedure over a board nobody read');
    assert.doesNotMatch(resumed, /"unknown"/);
    assert.match(resumed, /could not read the plan's board just now/);
    assert.ok(h.dying.reads >= reads + 2, 'the board was read once more before the prompt was composed');
    const degraded = journalled(h.frames, 'phase.brief-degraded').at(-1);
    assert.equal(degraded?.board, 'unreadable');
  } finally { r.cleanup(); }
});
