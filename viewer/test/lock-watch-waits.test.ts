/**
 * A lock block WAITS on the lock it names (steady-console phase 8, #552).
 *
 * Measured on hub 4123 on 2026-12-03: a phase's session found its scope held by
 * another plan's live lock and declared `blocked --needs lock --watch
 * lock:<that plan>/<N>`, exactly as the skill tells it to. The console set the
 * phase `pending`; admission — rightly — carved past the holder, whose claim
 * differs in branch AND tree, and a FRESH session boarded onto the same block
 * 28 s later, a whole boot spent. The session's own word named what it waited
 * for, and the watch clock already polls `lock:` refs (`lockFree`).
 *
 *  - LW-1 the block parks `waiting` through the poll-park (`parked:
 *    'poll-park'`), nothing is admitted for it while the holder's lock file
 *    stands, and when the file goes the watch lands and the SAME session is
 *    resumed;
 *  - LW-2 a declared `--wait-minutes` bounds the park.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { Scheduler } from '../server/runner/scheduler.ts';
import type { RunState } from '../server/runner/state.ts';
import type { SpawnRequest } from '../server/runner/spawn.ts';
import { lockPath } from '../server/store.ts';
import { WATCH_POLL_MS } from '../server/watch-refs.ts';
import { WatchScheduler } from '../server/watch-scheduler.ts';
import { drive, harness, superRoot } from './lane-harness.ts';

type Line = { seq: number; event: string; phase?: number; data: Record<string, unknown> };

function journalOf(root: string, state: RunState): Line[] {
  const file = journalFile(root, state.slug, state.id);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Line);
}

/** Poll `check` every 25 ms for at most `ms`; answer whether it came true. Never throws. */
async function settle(check: () => boolean, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((done) => { setTimeout(done, 25); });
  }
  return check();
}

/** What `phase-outcome.sh demo 1 blocked --needs lock --watch lock:other/3 [--wait-minutes M]` writes. */
function declareLockBlock(request: SpawnRequest, extra: Record<string, unknown> = {}): void {
  writeFileSync(request.env!.PE_OUTCOME_FILE as string, JSON.stringify({
    version: 1, slug: 'demo', phase: 1, status: 'blocked', needs: 'lock',
    reason: 'lock held by sam@laptop (other phase 3)', watch: ['lock:other/3'],
    written_at: new Date().toISOString(), ...extra,
  }));
}

function boardText(words: { done?: string; ready?: string }): string {
  return `done: ${words.done ?? ''}\nin-progress: \nstuck: \nready: ${words.ready ?? ''}\nwaiting: \n`;
}

test('LW-1 (#552) — a block on another plan\'s live lock parks WAITING on its watch: nothing is admitted while the lock file stands, and its going resumes the SAME session', async () => {
  const { root } = superRoot();
  // The holder: another plan's phase, live, on ANOTHER branch and tree — the
  // claim admission rightly carves past.
  const holderFile = lockPath(join(root, 'docs', 'handoffs'), 'other', 3);
  mkdirSync(dirname(holderFile), { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(holderFile, `slug=other\nphase=3\nowner=sam@laptop\nhost=laptop\nclaimed_at=${now}\nlease_until=${now + 7200}\n`
    + 'scope=web\nbranch=pe/other\nworktree=/elsewhere/other/integration\nsession=held-0001\n');
  const holder = {
    slug: 'other', phase: 3, owner: 'sam@laptop', expired: false, scope: ['web'], leaseUntil: Date.now() + 7_200_000,
    session: 'held-0001', branch: 'pe/other', tree: '/elsewhere/other/integration',
  };
  const scheduler = new Scheduler({ locks: () => (existsSync(holderFile) ? [holder] : []), max: 4 });

  const spawns: { phase: number; resume: string | null }[] = [];
  let parked = false;
  let reboardedWhileHeld = false;
  let landedWhileHeld = 0;
  let resumed = false;
  let watch!: InstanceType<typeof WatchScheduler>;

  const h = harness(root, { 1: 'web', 2: 'api' }, { planScope: () => ['web', 'api'], scheduler, maxParallel: 2 }, async (request, runner) => {
    const boot = /BOOT phase (\d+)/.exec(request.prompt)?.[1];
    const phase = boot ? Number(boot) : 1;
    spawns.push({ phase, resume: request.resume ?? null });
    if (phase === 1 && !request.resume) {
      if (spawns.filter((s) => s.phase === 1).length > 1) reboardedWhileHeld ||= existsSync(holderFile);
      declareLockBlock(request);
      return;
    }
    if (phase === 1) {
      writeFileSync(join(h.state, 'board'), boardText({ done: '1', ready: '2' }));
      return;
    }
    // Phase 2's lane keeps the run driving while phase 1 waits on its watch.
    await settle(() => runner.current()!.phases['1']?.status === 'waiting' || spawns.filter((s) => s.phase === 1).length > 1);
    parked = runner.current()!.phases['1']?.status === 'waiting';
    // Fill passes go by with the holder's lock still on disk…
    for (let i = 0; i < 3; i++) {
      runner.noteDocsChanged();
      await new Promise((done) => { setTimeout(done, 150); });
    }
    // …and the watch clock reads it held.
    await watch.tick();
    landedWhileHeld = landings.length;
    // The holder finishes and its lock file goes; the watch clock's next ask of
    // a `lock:` ref is one cadence on (`WATCH_POLL_MS.lock`), and it comes.
    rmSync(holderFile);
    skew += WATCH_POLL_MS.lock + 1_000;
    await watch.tick();
    resumed = await settle(() => spawns.some((s) => s.phase === 1 && s.resume != null));
    writeFileSync(join(h.state, 'board'), boardText({ done: '1,2' }));
  });
  writeFileSync(join(h.scripts, 'phase-graph.sh'), `#!/usr/bin/env bash
set -u
S="${h.state}"
shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block) cat "$S/board" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) echo "clear" ;;
  --repos) case "$arg" in 1) echo "web" ;; *) echo "api" ;; esac ;;
  *) echo "" ;;
esac
`);
  writeFileSync(join(h.state, 'board'), boardText({ ready: '1,2' }));

  const landings: string[] = [];
  let skew = 0;
  watch = new WatchScheduler({
    clock: {
      now: () => Date.now() + skew,
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    runs: () => { const state = h.runner.current(); return state ? [{ slug: 'demo', state }] : []; },
    lockFree: (slug: string, phase: number) => !existsSync(lockPath(join(root, 'docs', 'handoffs'), slug, phase)),
    onLanded: (_slug, state, phase, landed) => {
      landings.push(landed.ref);
      const sessionId = state.phases[String(phase)]?.resumeSessionId ?? null;
      return h.runner.landWatch(phase, landed, { count: 1, sessionId }) ? 'resumed' : 'deferred';
    },
    journal: () => {},
  });
  watch.open();
  try {
    const state = await drive(h, {}) as unknown as RunState;
    const lines = journalOf(root, state);
    const blocked = lines.find((l) => l.event === 'phase.outcome-lock-blocked' && l.phase === 1)!;
    assert.ok(blocked, 'phase.outcome-lock-blocked is journalled');
    const landedAt = lines.find((l) => l.event === 'phase.resume-automatic' && l.phase === 1)?.seq ?? Infinity;
    const admittedWhileHeld = lines.filter((l) => l.event === 'phase.admitted' && l.phase === 1 && l.seq > blocked.seq && l.seq < landedAt);
    assert.deepEqual(admittedWhileHeld.map((l) => l.seq), [], 'nothing admitted for phase 1 while the holder\'s lock file stood');
    assert.equal(reboardedWhileHeld, false, 'no fresh session was boarded onto the same block while the lock stood');
    assert.equal(parked, true, 'phase 1 parked waiting on its watch');
    assert.equal(blocked.data.parked, 'poll-park');
    assert.deepEqual(blocked.data.watch, ['lock:other/3']);
    const waiting = lines.find((l) => l.event === 'phase.waiting' && l.phase === 1)!;
    assert.equal(waiting?.data.rung, 'poll-park', 'parked through the runner\'s poll-park');
    assert.equal(waiting?.data.declared, 'blocked');
    assert.equal(landedWhileHeld, 0, 'a held lock lands nothing');
    assert.equal(resumed, true, 'the lock\'s going resumed phase 1');
    assert.deepEqual(landings, ['lock:other/3']);
    const first = spawns.find((s) => s.phase === 1 && s.resume == null);
    const again = spawns.filter((s) => s.phase === 1 && s.resume != null);
    assert.ok(first);
    assert.equal(again.length, 1, 'one resume');
    assert.equal(again[0].resume, 'sess-1', 'the SAME session is resumed, never a fresh boot');
    assert.equal(spawns.filter((s) => s.phase === 1).length, 2, 'one boot, one resume');
    assert.equal(state.phases['1']?.status, 'done');
  } finally {
    watch.close();
  }
});

test('LW-2 (#552) — a declared --wait-minutes bounds the lock block\'s park', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-lock-watch-'));
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(scriptsDir, 'phase-graph.sh'), `#!/bin/bash
case "$2" in
  --memory-block) printf 'done: \\nin-progress: \\nstuck: \\nready: 1\\nwaiting: \\n' ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  try {
    const asked = new Date(Date.now() + 20 * 60_000).toISOString();
    let calls = 0;
    const runner = new Runner({
      scriptsDir,
      spawn: async (request: SpawnRequest) => {
        calls++;
        declareLockBlock(request, { resume_after: asked, session_id: 'sid-1' });
        return { signal: { subtype: 'success', code: 0, text: 'done' }, sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
      },
      verificationText: () => '`true`',
    } as never);
    const state = await runner.start({ slug: 'demo', root, autonomy: 'keep-going' } as never);
    await runner.wait();

    const record = state.phases['1'];
    assert.equal(calls, 1, 'one boot');
    assert.equal(record.status, 'waiting');
    assert.equal(record.declared?.status, 'blocked');
    assert.equal(record.declared?.needs, 'lock');
    assert.equal(record.declared?.parked, 'poll-park');
    assert.equal(record.resumeSessionId, 'sid-1', 'the session a landing resumes');
    assert.ok(record.parkedUntil, 'on a clock');
    assert.ok(Math.abs(Date.parse(record.parkedUntil!) - Date.parse(asked)) < 2_000,
      `the park ends where the session said it would (${record.parkedUntil} vs ${asked})`);
    const waiting = journalOf(root, state).find((l) => l.event === 'phase.waiting' && l.phase === 1);
    assert.equal(waiting?.data.requestedSource, 'declared');
    assert.equal(waiting?.data.requested, asked);
    assert.equal(state.consecutiveFailures ?? 0, 0, 'a wait is not a failure');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
