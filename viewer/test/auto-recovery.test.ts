/**
 * Auto-recovery — the console launches the fix agent itself, bounded.
 *
 * One click on autopilot should carry a plan to the end. The halts that used
 * to stop it dead fall into two piles: the ones only a person can clear (auth,
 * budget, a denied tool), and the ones the recovery agent clears every time a
 * person pressed the button for it (a red verification, a missing handoff, a
 * crashed phase). This is the console pressing that button by itself — with
 * every guard a person would have applied:
 *
 *  - only halts whose **named kind** is auto-recoverable (old records fall
 *    back to the unmistakable sentences, never the generic ones);
 *  - only within budget: per-phase attempts, a per-run cap, and never twice
 *    against the *identical* failure;
 *  - only when the console may spawn agents at all (`--allow-agent`, node-pty);
 *  - bumped **at launch** and persisted, so a console that dies mid-recovery
 *    relaunches at most what the budget still allows.
 *
 * Nothing here spawns `claude`; the mint is stubbed and everything up to it is
 * real — the guards, the briefing resolution, the bookkeeping.
 */

import '../e2e/fixture/steady-load.mjs';
import './signed-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STATE_HOME = mkdtempSync(join(tmpdir(), 'pc-autorecover-state-'));
process.env.XDG_STATE_HOME = STATE_HOME;
process.env.XDG_CONFIG_HOME = join(STATE_HOME, 'config');

const { SKILL_DIR } = await import('../server/config.ts');
const { Service, autoRecoveryClass } = await import('../server/service.ts');
const { consumeDeclaration, loadRun, newRun, phaseRecord, runDir, saveRun } = await import('../server/runner/state.ts');
const { RECOVER_MAX_PER_PHASE } = await import('../server/runner/runner-core.ts');
const { PUSH_DENY_CARVED } = await import('../server/runner/approvals.ts');
const { WatchScheduler } = await import('../server/watch-scheduler.ts');
const { PhaseClaimedError } = await import('../server/service-core.ts');
const { WATCH_REDELIVER_SERIES_MS, liveErrandHow, redeliverAfter } = await import('../server/watch-refs.ts');
const { recent: recentLog } = await import('../server/log.ts');
const { Credentials } = await import('../server/accounts/credentials.ts');
const { ACCOUNTS_DIR } = await import('../server/accounts/store.ts');
type RunState = import('../server/runner/state.ts').RunState;
type Exec = import('../server/accounts/credentials.ts').Exec;

const SCRIPTS = join(SKILL_DIR, 'scripts');

const PLAN = `---
slug: alpha
created: 2026-08-06
status: active
phases: 3
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | schema | — | — | app | it works |
| 2 | cart api endpoint | 1 | — | app | it still works |
| 3 | checkout | 2 | — | app | it ships |

## Phases

### Phase 1 — schema
- **Size:** S

### Phase 2 — cart api endpoint
- **Size:** S

### Phase 3 — checkout
- **Size:** S
`;

const OPEN = new Map<string, Array<{ close: () => void }>>();

function scratch(): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'pc-autorecover-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
  return {
    root,
    cleanup: () => {
      for (const svc of OPEN.get(root) ?? []) svc.close();
      OPEN.delete(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function service(root: string, flags: Record<string, unknown> = {}) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: true,
    scriptsDir: SCRIPTS, logFile: null, ...flags,
  } as never);
  svc.push.announce = (() => {}) as typeof svc.push.announce;
  sandboxCredentials(svc);
  assert.equal(svc.open(root).ok, true);
  OPEN.set(root, [...(OPEN.get(root) ?? []), svc]);
  return svc;
}

/**
 * Every `service()` keeps its secrets in this file's state sandbox
 * (control-tower phase 116, #200). A real `Service` builds its `Accounts` on
 * the real `security`, so RCV-10/ACC-3.2's spare token went into the
 * operator's login keychain on every run — and the file went red whenever that
 * keychain was locked. The backend here is the one every machine but a Mac
 * uses: a 0600 file under `ACCOUNTS_DIR`, which this file redirected. It
 * starts no process at all.
 */
function sandboxCredentials(svc: InstanceType<typeof Service>): void {
  const accounts = svc.accounts as unknown as Record<string, unknown>;
  assert.ok(accounts.creds instanceof Credentials, 'Accounts no longer keeps its backend in `creds` — sandbox it where it lives now');
  const noProcess: Exec = async (file) => { throw new Error(`auto-recovery.test.ts starts no ${file}`); };
  accounts.creds = new Credentials(noProcess, 'linux', join(STATE_HOME, 'home'), ACCOUNTS_DIR);
}

/** Stub the pty layer: everything up to the mint is real, the mint records. */
function stubMint(svc: ReturnType<typeof service>, availability = 'yes'): Array<Record<string, unknown>> {
  const minted: Array<Record<string, unknown>> = [];
  const t = svc.terminals as never as Record<string, unknown>;
  t.availability = () => availability;
  t.mint = async (_sid: unknown, _size: unknown, launch: Record<string, unknown>) => {
    minted.push(launch);
    return { ok: true, sessionId: 'sess-auto', token: 'tok' };
  };
  return minted;
}

/**
 * Stub the SESSION path: `recoverPhase` records instead of driving a runner.
 *
 * Since Phase 3 the four "briefed agent" rungs are runner sessions under
 * `--allow-run` (`mode: 'repair'`) and only fall back to the pty when the
 * console may mint agents but not run sessions — so a test that asserts on
 * `stubMint` alone is asserting the FALLBACK.
 */
function stubSession(svc: ReturnType<typeof service>): Array<{ phase: number; mode: string; opts: Record<string, unknown> }> {
  const calls: Array<{ phase: number; mode: string; opts: Record<string, unknown> }> = [];
  (svc as never as Record<string, unknown>).recoverPhase =
    async (_slug: string, phase: number, mode: string, opts: Record<string, unknown> = {}) => {
      calls.push({ phase, mode, opts });
      return null;
    };
  return calls;
}

function haltedRun(root: string, over: Partial<RunState> = {}): RunState {
  // Phase 1 finished, so the board reads phase 2 — the phase every run below
  // halts on — as `ready`. A run cannot reach phase 2 with phase 1 unfinished:
  // 2 depends on 1. Leaving it out described an impossible run, which stopped
  // mattering only because nothing consulted the board; the healer's candidate
  // list does now, and it correctly refuses to work a phase still `waiting`.
  mkdirSync(join(root, 'docs', 'handoffs', 'alpha'), { recursive: true });
  writeFileSync(
    join(root, 'docs', 'handoffs', 'alpha', 'phase-01-schema.md'),
    '---\nplan: docs/plans/alpha.md\nphase: 1\ntitle: schema\nstatus: complete\n---\n# done\n',
    'utf8',
  );
  const state = newRun({ slug: 'alpha', root, autoRecover: true });
  state.status = 'halted';
  state.activePhase = 2;
  state.halt = {
    at: new Date().toISOString(),
    reason: 'phase 2 did not verify: 1 of 2 command(s) failed — npm test',
    phase: 2,
    kind: 'verify-failed',
  };
  state.finishedReason = state.halt.reason;
  const record = phaseRecord(state, 2);
  record.status = 'failed';
  Object.assign(state, over);
  saveRun(state);
  return state;
}

test.after(() => rmSync(STATE_HOME, { recursive: true, force: true }));

/* ------------------------------------------------------------------ *
 * The classifier
 * ------------------------------------------------------------------ */

test('named kinds decide; everything human-shaped answers null', () => {
  const halt = (kind?: string, reason = 'phase 2 stopped') =>
    ({ reason, ...(kind ? { kind } : {}) });

  assert.equal(autoRecoveryClass(halt('verify-failed'), 'halted'), 'halted-verification');
  assert.equal(autoRecoveryClass(halt('plan-lint'), 'halted'), 'halted-verification');
  assert.equal(autoRecoveryClass(halt('no-handoff'), 'halted'), 'halted-missing-handoff');
  assert.equal(autoRecoveryClass(halt('phase-crashed'), 'halted'), 'interrupted-resume');
  for (const kind of ['needs-human', 'budget', 'models-exhausted', 'failure-streak', 'plan-unreadable']) {
    assert.equal(autoRecoveryClass(halt(kind), 'halted'), null, kind);
  }
  // An interrupted run is the crash this console is booting back from.
  assert.equal(autoRecoveryClass(null, 'interrupted'), 'interrupted-resume');
  // A halted run with no halt record says nothing to act on.
  assert.equal(autoRecoveryClass(null, 'halted'), null);
  assert.equal(autoRecoveryClass(null, 'running'), null);
  assert.equal(autoRecoveryClass(null, 'parked'), null);
});

test('records written before kinds are read by their unmistakable sentences only', () => {
  const halt = (reason: string) => ({ reason });
  assert.equal(
    autoRecoveryClass(halt('phase 3 did not verify: 1 of 2 command(s) failed — npm test'), 'halted'),
    'halted-verification');
  assert.equal(
    autoRecoveryClass(halt('phase 3 left the plan failing validate.sh: LINT FAIL'), 'halted'),
    'halted-verification');
  assert.equal(
    autoRecoveryClass(halt('the session for phase 6 ended cleanly but the board still reads "ready" — no handoff was written'), 'halted'),
    'halted-missing-handoff');
  // The client may OFFER a button for these; this must not press it.
  assert.equal(autoRecoveryClass(halt('the run budget of $5 is spent'), 'halted'), null);
  assert.equal(autoRecoveryClass(halt('claude is signed out'), 'halted'), null);
  assert.equal(autoRecoveryClass(halt('the runner itself failed: boom'), 'halted'), null);
});

/* ------------------------------------------------------------------ *
 * The guards, in the order a launch has to pass them
 * ------------------------------------------------------------------ */

test('a phase the board is still WAITING on is not a recovery candidate', async () => {
  // Measured on a real run: the healer boarded a phase 10 whose 7, 8 and 9 were
  // sitting ready and untouched, halting every time with "the session for phase
  // 10 ended cleanly but the board still reads waiting" — the runner correctly
  // describing work it should never have started — until the run's entire
  // recovery budget (5 launches) was spent on a phase that could not run.
  //
  // A waiting phase has unmet dependencies by definition: nothing has started,
  // nothing can start, and no rung has a session worth launching for it.
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    try {
      const state = newRun({ slug: 'alpha', root, autoRecover: true });
      state.status = 'halted';
      // Records for all three, so record-existence is not what excludes them.
      for (const phase of [1, 2, 3]) phaseRecord(state, phase).status = 'failed';
      saveRun(state);

      const board = (await svc.board('alpha')).states;
      assert.equal(board[1], 'ready', 'phase 1 leads the plan');
      assert.equal(board[2], 'waiting', 'phase 2 depends on 1');
      assert.equal(board[3], 'waiting', 'phase 3 depends on 2');

      const open = await svc.classifyOpenPhases('alpha', state, board);
      const phases = open.map((entry) => entry.phase).sort((a, b) => a - b);
      assert.deepEqual(phases, [1], `only the ready phase is a candidate, got ${phases.join(',')}`);

      // …unless this run is actually driving it: out-of-order work is real work.
      state.children = {
        c1: { pid: 1, phase: 3, sessionId: 's', startedAt: new Date().toISOString() },
      } as never;
      const driving = await svc.classifyOpenPhases('alpha', state, board);
      assert.ok(
        driving.some((entry) => entry.phase === 3),
        'a waiting phase with a live lane stays diagnosable',
      );
    } finally { svc.close(); }
  } finally { cleanup(); }
});

test('a healable halt launches a REPAIR SESSION under the run, not a pty — and the attempt is persisted at launch', async () => {
  // The behaviour Phase 3 changed. The `fix-agent` rung used to mint an
  // interactive `claude` with no `--settings` (so no deny wall and no hooks),
  // no journal, no lane, no grant and no lease, started in the console's own
  // root. It is now a runner session in the run's own frame; the pty survives
  // only as the `--allow-agent`-without-`--allow-run` fallback.
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    const minted = stubMint(svc);
    const sessions = stubSession(svc);
    const run = haltedRun(root);

    const out = await svc.maybeAutoRecover('alpha');

    assert.equal(out.launched, true, out.reason);
    assert.equal(out.vehicle, 'session');
    assert.equal(out.rung, 'fix-agent');
    assert.equal(minted.length, 0, 'no pty is minted while the console may run sessions');
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].phase, 2);
    assert.equal(sessions[0].mode, 'repair');
    assert.equal(sessions[0].opts.cls, 'halted-verification');
    assert.equal(sessions[0].opts.situation, 'verify-red');
    // The briefing is composed by the console, not left to the session.
    assert.match(String(sessions[0].opts.instruction ?? ''), /phase 2 of "alpha"/i);
    // Bumped BEFORE the session runs, so a console death cannot forget it.
    const disk = loadRun(root, 'alpha', run.id, null);
    assert.equal(disk?.recoveries?.['2']?.attempts, 1);
  } finally { cleanup(); }
});

test('a run that opted out is left alone', async () => {
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    const minted = stubMint(svc);
    const run = haltedRun(root);
    const onDisk = loadRun(root, 'alpha', run.id, null)!;
    delete onDisk.autoRecover;
    saveRun(onDisk);

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    assert.equal(minted.length, 0);
  } finally { cleanup(); }
});

test('the per-phase ceiling is `ladderPerPhaseRungs` and nothing shadows it', async () => {
  // This used to pin a SECOND per-phase ceiling: `state.autoRecover.attempts`,
  // hardcoded `2` by `newRun` and unreachable from the UI (the launch dialog's
  // field is a boolean). Both bounded the same counter — `accountRung` moves
  // `attempts` and `rungs` together — so an operator who set
  // `ladderPerPhaseRungs` to 3 still got two, with nothing on any screen saying
  // why. The measured run parked one rung short of its own fix, refusing for
  // ever with "recovery budget is spent (2 launches)".
  //
  // So the pin is now the OPPOSITE claim in its first half: two spent launches
  // under a ceiling of three must climb the third rung.
  const under = scratch();
  try {
    const svc = service(under.root);
    svc.prefs.ladderPerPhaseRungs = 3;
    const minted = stubMint(svc);
    const sessions = stubSession(svc);
    haltedRun(under.root, {
      recoveries: { 2: { attempts: 2, lastAt: new Date().toISOString() } },
    });

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, true, 'two spent under a ceiling of three leaves a third rung');
    // The vehicle is the session path now; what this test is about is the COUNT.
    assert.equal(minted.length + sessions.length, 1);
  } finally { under.cleanup(); }

  // And the ceiling that DOES exist is still a hard stop — reached at the
  // pref's number, refused in the ladder's own words, with the ask written.
  const at = scratch();
  try {
    const svc = service(at.root);
    svc.prefs.ladderPerPhaseRungs = 2;
    const minted = stubMint(svc);
    const sessions = stubSession(svc);
    haltedRun(at.root, {
      recoveries: { 2: { attempts: 2, lastAt: new Date().toISOString() } },
    });

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    assert.match(out.reason ?? '', /budget/i);
    assert.equal(minted.length + sessions.length, 0);
  } finally { at.cleanup(); }
});

test('the per-run cap counts every OPEN phase’s launches together — a done phase’s drop out (#14)', async () => {
  // Stated rather than assumed: the ceiling is `ladderPerRunRungs`, which an
  // operator sets. This used to lean on a hardcoded 5 in `maybeAutoRecover`
  // that silently overrode that preference — so the test read as though it
  // pinned the SUMMING (which is its point) while actually pinning the
  // constant.
  const summed = scratch();
  try {
    const svc = service(summed.root);
    svc.prefs.ladderPerRunRungs = 5;
    const minted = stubMint(svc);
    const sessions = stubSession(svc);
    haltedRun(summed.root, {
      recoveries: {
        2: { attempts: 2, lastAt: new Date().toISOString() },
        3: { attempts: 3, lastAt: new Date().toISOString() },
      },
    });

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false, 'two open phases’ five launches meet a cap of five');
    assert.match(out.reason ?? '', /run.*budget|budget.*run/i);
    assert.equal(minted.length + sessions.length, 0);
  } finally { summed.cleanup(); }

  // The same five, three of them on phase 1 — which the board reads done
  // (`haltedRun` writes its handoff). Until #14 they counted for ever, so a
  // run that had healed its early phases could never heal a later one.
  const done = scratch();
  try {
    const svc = service(done.root);
    svc.prefs.ladderPerRunRungs = 5;
    const minted = stubMint(svc);
    const sessions = stubSession(svc);
    haltedRun(done.root, {
      recoveries: {
        1: { attempts: 3, lastAt: new Date().toISOString() },
        3: { attempts: 2, lastAt: new Date().toISOString() },
      },
    });

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, true, 'only the two on open phases count against the cap');
    assert.equal(minted.length + sessions.length, 1);
  } finally { done.cleanup(); }
});

test('a legacy attempt on the identical failure counts as the rung the old healer drove — the ladder escalates from it, never repeats it', async () => {
  // Before rungs were recorded, `recoveries[phase]` held only `attempts` and
  // `lastReason`, and the identical reason twice was REFUSED outright — a
  // dead end, not an escalation (the measured "same failure twice — a person
  // should look" on phases a stronger try would have fixed). A legacy slot is
  // now read as having climbed the vehicle the old healer used: the agent,
  // for a phase with no session. verify-red's ladder is [own session, fix
  // agent]; with no session the own-session rung is undrivable and the agent
  // rung reads as tried — so the ladder is exhausted, an Errand is written,
  // and the reason says which rungs were spent, not merely "same failure".
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    const minted = stubMint(svc);
    const reason = 'phase 2 did not verify: 1 of 2 command(s) failed — npm test';
    const run = haltedRun(root, {
      recoveries: { 2: { attempts: 1, lastAt: new Date().toISOString(), lastReason: reason } },
    });

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    assert.equal(out.situation, 'verify-red');
    assert.match(out.reason ?? '', /every rung for verify-red has been tried/);
    assert.equal(minted.length, 0);
    const disk = loadRun(root, 'alpha', run.id, null)!;
    assert.equal(disk.recoveries?.['2']?.errand?.situation, 'verify-red', 'exhaustion writes the errand');
    assert.ok((disk.recoveries?.['2']?.errand?.need ?? '').length > 10);
  } finally { cleanup(); }
});

test('the same failure with a session left is escalated, not refused: own session first, then a stronger agent', async () => {
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    const minted = stubMint(svc);
    const reason = 'phase 2 did not verify: 1 of 2 command(s) failed — npm test';
    const run = haltedRun(root, {
      recoveries: { 2: { attempts: 1, lastAt: new Date().toISOString(), lastReason: reason } },
      phases: { 2: { phase: 2, status: 'failed', attempts: 1, costUsd: 0, sessionId: 'sess-0002' } },
    });
    const resumed: Array<{ phase: number; mode: string }> = [];
    (svc as never as { recoverPhase: (slug: string, phase: number, mode: string) => Promise<null> })
      .recoverPhase = async (_slug: string, phase: number, mode: string) => { resumed.push({ phase, mode }); return null; };

    // The legacy attempt reads as the own-session rung; the next rung is the
    // stronger fresh agent — the escalation the old refusal never offered.
    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, true, out.reason);
    assert.equal(out.rung, 'fix-agent');
    // The stronger try is a FRESH repair session, not a resume of the session
    // that already failed at it — which is what `mode: 'repair'` means.
    assert.equal(out.vehicle, 'session');
    assert.equal(minted.length, 0);
    assert.deepEqual(resumed.map((r) => r.mode), ['repair'],
      'the own session was the legacy attempt — the escalation is a fresh repair');
    const disk = loadRun(root, 'alpha', run.id, null)!;
    assert.equal(disk.recoveries?.['2']?.rungs?.[0]?.rung, 'fix-agent');
    assert.equal(disk.recoveries?.['2']?.attempts, 2);
  } finally { cleanup(); }
});

test('without --allow-agent OR --allow-run the refusal names the flag', async () => {
  // Both off: with `--allow-run` the rung is a session and the agent flag is
  // beside the point, so the console that genuinely cannot climb is the one
  // allowed neither.
  const { root, cleanup } = scratch();
  try {
    const svc = service(root, { allowAgent: false, allowRun: false });
    const minted = stubMint(svc);
    haltedRun(root);

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    assert.match(out.reason ?? '', /--allow-agent/);
    assert.equal(minted.length, 0);
  } finally { cleanup(); }
});

test('a human-shaped halt is never healed however the run is configured', async () => {
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    const minted = stubMint(svc);
    haltedRun(root, {
      halt: {
        at: new Date().toISOString(),
        reason: 'authentication failed — sign in and continue',
        phase: 2,
        kind: 'needs-human',
      },
    });

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    assert.equal(minted.length, 0);
  } finally { cleanup(); }
});

test('a recovery already running for the target is not doubled', async () => {
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    const minted = stubMint(svc);
    haltedRun(root);
    (svc.terminals as never as Record<string, unknown>).state = () => ({
      sessions: [{
        id: 'sess-live', label: 'Recover alpha P2', kind: 'claude',
        meta: { intent: 'recovery', recovery: { kind: 'halted-verification', slug: 'alpha', phase: 2 } },
      }],
    });

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    assert.match(out.reason ?? '', /already running/i);
    assert.equal(minted.length, 0);
  } finally { cleanup(); }
});

/* ------------------------------------------------------------------ *
 * Boot: a console that died mid-halt re-arms the same loop
 * ------------------------------------------------------------------ */

test('readoptQueued schedules auto-recovery for a halted run with the option on', async () => {
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    stubMint(svc);
    haltedRun(root);
    const scheduled: string[] = [];
    (svc as never as { scheduleAutoRecover: (slug: string) => void }).scheduleAutoRecover =
      (slug: string) => { scheduled.push(slug); };

    await (svc as never as { readoptQueued: () => Promise<void> }).readoptQueued();
    assert.deepEqual(scheduled, ['alpha']);
  } finally { cleanup(); }
});

test('readoptQueued leaves an opted-out halted run for a person', async () => {
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    stubMint(svc);
    const run = haltedRun(root);
    const onDisk = loadRun(root, 'alpha', run.id, null)!;
    delete onDisk.autoRecover;
    saveRun(onDisk);
    const scheduled: string[] = [];
    (svc as never as { scheduleAutoRecover: (slug: string) => void }).scheduleAutoRecover =
      (slug: string) => { scheduled.push(slug); };

    await (svc as never as { readoptQueued: () => Promise<void> }).readoptQueued();
    assert.deepEqual(scheduled, []);
  } finally { cleanup(); }
});

/* ------------------------------------------------------------------ *
 * The verification-preflight park: the one parked shape an agent heals
 * ------------------------------------------------------------------ */

test('a verification-preflight park classifies as plan-repair — and only exactly that shape', () => {
  const halt = { reason: 'nothing left to run on its own — phase 1 is parked (…§Verification…)', kind: 'verification-preflight' };
  assert.equal(autoRecoveryClass(halt, 'parked'), 'plan-repair');
  // The kind travels with `parked` only: the drive loop never writes it on a
  // halted run, so meeting one there means something else is going on.
  assert.equal(autoRecoveryClass(halt, 'halted'), null);
  // A kindless park (a lock, a live-orphan adoption) stays a person's.
  assert.equal(autoRecoveryClass({ reason: 'phase 1 is locked by someone-else' }, 'parked'), null);
});

/** A run parked at the verification preflight, as the drive loop writes one. */
function verificationParkedRun(root: string, over: Partial<RunState> = {}): RunState {
  const state = newRun({ slug: 'alpha', root, autoRecover: true });
  state.status = 'parked';
  state.halt = {
    at: new Date().toISOString(),
    reason: 'nothing left to run on its own — phase 1 is parked (the plan states no verification '
      + 'for phase 1 — nothing would prove the work. Add a §Verification command to the plan, then '
      + 'Retry.). an unrunnable §Verification takes a plan edit or Repair with AI, then Retry.',
    phase: 1,
    kind: 'verification-preflight',
  };
  state.finishedReason = state.halt.reason;
  const record = phaseRecord(state, 1);
  record.status = 'parked';
  record.note = 'the plan states no verification for phase 1 — nothing would prove the work. '
    + 'Add a §Verification command to the plan, then Retry.';
  Object.assign(state, over);
  saveRun(state);
  return state;
}

test('a verification-preflight park starts on the FREE deterministic rung, not a paid session', async () => {
  // `plan-broken`'s ladder has always been [repair script, repair agent] — but
  // the script did not exist, so `vehicleForRung` answered null for it and
  // every `plan-broken` began at the paid rung (R19). It exists now, so the
  // first thing spent on a broken plan is a subprocess.
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    const minted = stubMint(svc);
    const sessions = stubSession(svc);
    const run = verificationParkedRun(root);

    const out = await svc.maybeAutoRecover('alpha');

    assert.equal(out.launched, true, out.reason);
    assert.equal(out.rung, 'plan-repair-script');
    assert.equal(out.vehicle, 'script');
    assert.equal(minted.length, 0, 'no pty');
    assert.equal(sessions.length, 0, 'and no session — this rung costs nothing');
    // Anchored on the halt's own phase — without it the launch dies at
    // "no phase to anchor a recovery on" (activePhase is null after a park).
    assert.equal(out.phase, 1);
    assert.equal(loadRun(root, 'alpha', run.id, null)?.recoveries?.['1']?.attempts, 1);
  } finally { cleanup(); }
});

test('and the paid repair rung behind it is a SESSION carrying the situation', async () => {
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    const minted = stubMint(svc);
    const sessions = stubSession(svc);
    const run = verificationParkedRun(root);
    // The free rung already spent, as the ladder records it.
    const onDisk = loadRun(root, 'alpha', run.id, null)!;
    onDisk.recoveries = {
      1: {
        attempts: 1, lastAt: new Date().toISOString(),
        rungs: [{
          situation: 'plan-broken:verification', rung: 'plan-repair-script',
          at: new Date().toISOString(), outcome: 'no-defect',
        }],
      },
    };
    saveRun(onDisk);

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, true, out.reason);
    assert.equal(out.rung, 'plan-repair-agent');
    assert.equal(out.vehicle, 'session');
    assert.equal(minted.length, 0);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].mode, 'repair');
    assert.equal(sessions[0].opts.cls, 'plan-repair');
    assert.equal(sessions[0].opts.situation, 'plan-broken:verification');
    const brief = String(sessions[0].opts.instruction ?? '');
    // Exit criterion 2: the brief carries the situation key and the issue's
    // detail, and does NOT make a green validate.sh its bar.
    assert.match(brief, /Why this session was started/);
    assert.match(brief, /plan-broken:verification/);
    assert.match(brief, /health issue/);
  } finally { cleanup(); }
});

test('a failed verification repair cannot loop: the ladder climbs each rung ONCE, then asks', async () => {
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    stubMint(svc);
    stubSession(svc);
    const run = verificationParkedRun(root);

    // Rung 1 — the free script.
    const first = await svc.maybeAutoRecover('alpha');
    assert.equal(first.launched, true, first.reason);
    assert.equal(first.rung, 'plan-repair-script');

    // Rung 2 — the paid repair session. (The script rung is left OPEN by the
    // stubbed drive; `nextRung` counts it as tried either way, which is the
    // point: a rung is not re-climbed because its outcome is unknown.)
    const second = await svc.maybeAutoRecover('alpha');
    assert.equal(second.launched, true, second.reason);
    assert.equal(second.rung, 'plan-repair-agent');

    // The repair came back empty-handed; the sync records the miss under the
    // SAME slot the launcher bumped.
    svc.syncRecoveredRun(
      { kind: 'plan-repair', slug: 'alpha', phase: 1, runId: run.id },
      { fixed: false, headline: '', detail: '' },
    );

    const again = await svc.maybeAutoRecover('alpha');
    assert.equal(again.launched, false);
    // Both rungs are spent, so the ladder is exhausted and the phase carries an
    // errand — the loop ends with a named ask, not a retry.
    assert.match(again.reason ?? '', /every rung for plan-broken:verification has been tried/,
      'the same rung is never climbed twice on one phase, and the loop ends');
    assert.equal(loadRun(root, 'alpha', run.id, null)?.recoveries?.['1']?.errand?.situation, 'plan-broken:verification');
  } finally { cleanup(); }
});

/* ------------------------------------------------------------------ *
 * The vehicle: session-API recovery first, pty only for plan repairs
 * ------------------------------------------------------------------ */

test('a halt with a resumable session takes the session API — under --allow-run alone, no pty minted', async () => {
  const { root, cleanup } = scratch();
  try {
    // Agent capability OFF on purpose: the old router required --allow-agent
    // even though the autopilot itself is --allow-run, so a console without
    // agents silently never healed. The session vehicle needs only the runner.
    const svc = service(root, { allowAgent: false });
    const minted = stubMint(svc);
    const run = haltedRun(root, {
      halt: {
        at: new Date().toISOString(),
        reason: 'the session for phase 2 ended cleanly but the board still reads "ready" — no handoff was written',
        phase: 2, kind: 'no-handoff',
      },
      phases: { 2: { phase: 2, status: 'failed', attempts: 1, costUsd: 0, sessionId: 'sess-0002' } },
    });

    const resumed: Array<{ phase: number; mode: string }> = [];
    (svc as never as { recoverPhase: (slug: string, phase: number, mode: string) => Promise<null> })
      .recoverPhase = async (_slug: string, phase: number, mode: string) => {
        resumed.push({ phase, mode });
        return null;
      };

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, true, out.reason);
    assert.deepEqual(resumed, [{ phase: 2, mode: 'closeout' }],
      'the recovery resumes the phase\'s own session through the runner');
    assert.equal(minted.length, 0, 'no pty agent for a phase whose own session can be resumed');
    const after = loadRun(root, 'alpha', run.id, null)!;
    assert.equal(after.recoveries?.['2']?.attempts, 1, 'the budget was spent at launch');
  } finally { cleanup(); }
});

test('the pre-recovery gate: a board that moved past the halt reconciles the records and launches nothing', async () => {
  // The observed unnecessary-recovery class: sessions launched 19 and 61
  // seconds AFTER the console logged "superseded — the board shows phase N
  // done", because nothing read the board before minting.
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    const minted = stubMint(svc);
    const run = haltedRun(root, {
      halt: {
        at: new Date().toISOString(),
        reason: 'no handoff was written', phase: 2, kind: 'no-handoff',
      },
    });
    // Somebody finished phase 2 by hand: a complete handoff appears on disk.
    mkdirSync(join(root, 'docs', 'handoffs', 'alpha'), { recursive: true });
    writeFileSync(join(root, 'docs', 'handoffs', 'alpha', 'phase-02-cart-api-endpoint.md'),
      '---\nplan: docs/plans/alpha.md\nphase: 2\ntitle: cart\nstatus: complete\n---\n# done\n', 'utf8');
    (svc as never as { reread: (slug: string) => void }).reread('alpha');

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    // Which layer catches it depends on who read the run first: the read-path
    // resolver may reconcile before the gate ever runs (loading the run IS a
    // read), or the gate does it against a pooled state the read path skips.
    // Either way the contract holds: nothing launched, records closed.
    assert.match(out.reason ?? '',
      /board had already moved past the halt|the halt is not auto-recoverable|already resolved/);
    assert.equal(minted.length, 0, 'nothing was spawned for work somebody already did');

    const after = loadRun(root, 'alpha', run.id, null)!;
    assert.equal(after.phases['2'].status, 'done');
    assert.match(after.phases['2'].note ?? '', /closed outside this run/);
    assert.equal(after.halt, null, 'the halt about the finished phase is stood down');
    assert.ok(after.resolved, 'the run is resolved as superseded');
    assert.match(after.resolved?.reason ?? '', /superseded/);
  } finally { cleanup(); }
});

/* ------------------------------------------------------------------ *
 * The anchor is a SITUATION, not the halt's phase — the measured dead end
 * ------------------------------------------------------------------ */

import { execFileSync } from 'node:child_process';

/** A scratch root that is a clean git repository: the work evidence can then say "nothing" rather than "unreadable". */
function gitInit(root: string): void {
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  execFileSync('git', ['init', '-q'], { cwd: root, env });
  execFileSync('git', ['add', '-A'], { cwd: root, env });
  execFileSync('git', ['commit', '-qm', 'seed'], { cwd: root, env });
}

test('a parked run whose only open record is interrupted with no work anchors on it and re-boards fresh — no "no phase to anchor"', async () => {
  // The 2026-08-19 P12 specimen: the operator resumed a run, it parked at once
  // on an `interrupted` record (stopped by the operator, 16 turns, during
  // bootstrap), and Recover & continue answered "needs-you: no phase to
  // anchor a recovery on" — twice — before a $3.32 closeout discovered the
  // phase had never been implemented. activePhase is null after a park and
  // the park's halt names no phase, so the old derivation had nothing.
  const { root, cleanup } = scratch();
  try {
    gitInit(root);
    const svc = service(root, { allowAgent: false });
    const minted = stubMint(svc);
    const state = newRun({ slug: 'alpha', root, autoRecover: true });
    state.status = 'parked';
    state.activePhase = null;
    state.halt = {
      at: new Date().toISOString(),
      reason: 'nothing left to run on its own — phase 1 is interrupted (stopped by the operator)',
    };
    state.finishedReason = state.halt.reason;
    const record = phaseRecord(state, 1);
    record.status = 'interrupted';
    record.note = 'stopped by the operator';
    record.sessionId = 'sess-0001';
    record.startedAt = new Date(Date.now() + 5_000).toISOString(); // started after the seed commit: nothing since
    record.turns = 16;
    record.costUsd = 1.44;
    saveRun(state);

    const retried: number[] = [];
    (svc as never as { retryPhase: (slug: string, phase: number) => Promise<null> })
      .retryPhase = async (_slug: string, phase: number) => { retried.push(phase); return null; };

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, true, out.reason);
    assert.equal(out.phase, 1);
    assert.equal(out.situation, 'never-started');
    assert.equal(out.rung, 'reboard-fresh');
    assert.equal(out.vehicle, 'retry', 'the runner\'s own re-board — no closeout, no agent, no person');
    assert.deepEqual(retried, [1]);
    assert.equal(minted.length, 0);

    const disk = loadRun(root, 'alpha', state.id, null)!;
    assert.equal(disk.recoveries?.['1']?.rungs?.[0]?.situation, 'never-started');
    assert.equal(disk.recoveries?.['1']?.rungs?.[0]?.rung, 'reboard-fresh');
    assert.equal(disk.recoveries?.['1']?.attempts, 1, 'the legacy counter moves with the rung');
    assert.equal(disk.phases['1'].situation?.key, 'never-started', 'the record caches what it read as');

    // The journal carries the situation and the rung by name.
    const { readFileSync } = await import('node:fs');
    const { journalFile } = await import('../server/runner/state.ts');
    const lines = readFileSync(journalFile(root, 'alpha', state.id), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string; phase?: number; data: Record<string, unknown> });
    const situation = lines.find((l) => l.event === 'phase.situation');
    assert.equal(situation?.phase, 1);
    assert.equal(situation?.data.situation, 'never-started');
    const rung = lines.find((l) => l.event === 'phase.rung');
    assert.equal(rung?.data.rung, 'reboard-fresh');
    assert.equal(rung?.data.vehicle, 'retry');
  } finally { cleanup(); }
});

test('Recover & continue names the step: the phase, what it reads as, and the rung', async () => {
  const { root, cleanup } = scratch();
  try {
    gitInit(root);
    const svc = service(root, { allowAgent: false });
    stubMint(svc);
    const state = newRun({ slug: 'alpha', root });
    state.status = 'parked';
    state.activePhase = null;
    state.halt = { at: new Date().toISOString(), reason: 'nothing left to run on its own — phase 1 is interrupted (stopped by the operator)' };
    state.finishedReason = state.halt.reason;
    const record = phaseRecord(state, 1);
    record.status = 'interrupted';
    record.note = 'stopped by the operator';
    record.startedAt = new Date(Date.now() + 5_000).toISOString();
    saveRun(state);
    (svc as never as { retryPhase: (slug: string, phase: number) => Promise<null> }).retryPhase = async () => null;

    const report = await svc.recoverPlan('alpha');
    assert.equal(report.outcome, 'recovering', report.detail);
    assert.ok(report.steps.some((step) => /phase 1 reads Never started — re-boarding it fresh through the runner \(rung reboard-fresh\)/.test(step)),
      report.steps.join(' | '));
  } finally { cleanup(); }
});

test('a work-in-progress phase with no session left re-boards through the runner WITH the resume brief — the reboard vehicle', async () => {
  // The 2026-08-13 P2 shape, minus the session: unfinished work on disk, no
  // transcript to resume. The ladder's first rung (own session) is not
  // available; the second is the runner's own re-board with a RESUMING brief,
  // driven through `startRun({resumeRunId, reboard})` — never a closeout that
  // may not do the work, never a bare needs-you.
  const { root, cleanup } = scratch();
  try {
    gitInit(root);
    writeFileSync(join(root, 'half-done.txt'), 'the work, unfinished');
    const svc = service(root, { allowAgent: false });
    const minted = stubMint(svc);
    const state = newRun({ slug: 'alpha', root, autoRecover: true });
    state.status = 'parked';
    state.activePhase = null;
    state.halt = { at: new Date().toISOString(), reason: 'nothing left to run on its own — phase 1 is interrupted' };
    const record = phaseRecord(state, 1);
    record.status = 'interrupted';
    record.note = 'the console stopped while phase 1 was running';
    record.attempts = 1;
    saveRun(state);

    const starts: Array<Record<string, unknown>> = [];
    (svc as never as { startRun: (slug: string, options: Record<string, unknown>) => Promise<unknown> })
      .startRun = async (_slug: string, options: Record<string, unknown>) => { starts.push(options); return null; };

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, true, out.reason);
    assert.equal(out.phase, 1);
    assert.equal(out.situation, 'work-in-progress');
    assert.equal(out.rung, 'reboard-resume-brief');
    assert.equal(out.vehicle, 'reboard');
    assert.equal(minted.length, 0, 'no agent');
    assert.equal(starts.length, 1);
    assert.equal(starts[0].resumeRunId, state.id);
    const reboard = starts[0].reboard as Array<Record<string, unknown>>;
    assert.equal(reboard.length, 1);
    assert.equal(reboard[0].phase, 1);
    assert.equal(reboard[0].situation, 'work-in-progress');
    assert.equal(reboard[0].rung, 'reboard-resume-brief');
    assert.equal(reboard[0].brief, 'resume');
    assert.equal(reboard[0].sessionId, undefined, 'nothing to resume — the brief is the whole bridge');

    const disk = loadRun(root, 'alpha', state.id, null)!;
    assert.equal(disk.recoveries?.['1']?.rungs?.[0]?.rung, 'reboard-resume-brief', 'the healer accounts the rung; start({reboard}) does not double-count');
  } finally { cleanup(); }
});

/* ------------------------------------------------------------------ *
 * The QA wedge: a stop whose blocker is a phase the board reads DONE
 * ------------------------------------------------------------------ */

/**
 * The measured dead end. Phase 1 finished and its QA verdict is `fail`, so the
 * engine holds 2 and 3 for ever and the board has nothing ready. Every record
 * this run holds reads `done`, so `classifyOpenPhases` — which skips board-done
 * and board-waiting phases — yields no candidate at all, and the healer used to
 * answer "no open phase of this run has a record to act on" with `phase: 0,
 * situation: 'unknown'`, writing no errand and pushing nothing. The operator
 * pressed the button three times and got the same sentence each time.
 */
function qaWedgedRun(root: string): RunState {
  mkdirSync(join(root, 'docs', 'handoffs', 'alpha'), { recursive: true });
  writeFileSync(
    join(root, 'docs', 'handoffs', 'alpha', 'phase-01-schema.md'),
    '---\nplan: docs/plans/alpha.md\nphase: 1\ntitle: schema\nstatus: complete\n---\n# done\n',
    'utf8',
  );
  writeFileSync(
    join(root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
    '# QA\n\n## QA status\n\n| Phase | Result | Report |\n|--:|--|--|\n| 1 | fail | reports/phase-01-qa.md |\n',
    'utf8',
  );
  const state = newRun({ slug: 'alpha', root, autoRecover: true });
  state.status = 'parked';
  state.stoppedBy = 'system';
  const record = phaseRecord(state, 1);
  record.status = 'done';
  record.note = 'closed outside this run (the board reads done)';
  state.halt = {
    at: new Date().toISOString(),
    reason: 'nothing left to run on its own — phase 1 is done but its QA verdict is fail, which holds phases 2, 3.',
    phase: 1,
    kind: 'plan-deadlocked',
  };
  saveRun(state);
  return state;
}

test('the engine really does wedge on a recorded QA fail (the premise)', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    qaWedgedRun(s.root);
    const board = (await svc.board('alpha')).states;
    assert.equal(board[1], 'done');
    assert.equal(board[2], 'waiting', 'a fail holds the dependent even though 1 is done');
  } finally { s.cleanup(); }
});

test('a QA-wedged run is climbed, not handed to a person', async () => {
  // Before: "no open phase of this run has a record to act on", three times,
  // with no errand and nothing launched. Then, briefly, an errand — better, but
  // still a person's afternoon. Now the ladder climbs it: the phase that built
  // the work is resumed with the QA report and asked to clear the findings and
  // re-record the verdict. Nothing is asked of anybody unless that runs out.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = qaWedgedRun(s.root);
    state.phases['1'].sessionId = 'sess-p1';
    saveRun(state);

    const result = await svc.recoverPlan('alpha');
    assert.equal(result.outcome, 'recovering', 'the wedge is the ladder\'s to clear');
    assert.doesNotMatch(result.detail ?? '', /no open phase/);

    const after = loadRun(s.root, 'alpha', state.id)!;
    const rungs = after.recoveries?.['1']?.rungs ?? [];
    assert.equal(rungs[0]?.rung, 'resume-own-session', 'and it climbed the QA rung');
    assert.equal(rungs[0]?.params?.mode, 'qa-fix');
  } finally { s.cleanup(); }
});
test('a QA wedge the ladder has spent still leaves exactly one errand', async () => {
  // Exhaustion is the only thing that makes a QA verdict a person's again — and
  // when it happens the ask has to be there, naming the report and the two doors
  // (fix and re-record, or waive). This is the errand `ladder.ts` has always
  // carried and nothing could reach.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    // Since phase 11 the shipped answer to `qa.exhausted` is `waive` and the
    // healer enacts it (the case below); an OWNER word is what keeps the verdict
    // a person's, and that is the contract this case pins.
    svc.prefs.policy = { 'qa.exhausted': 'operator' };
    const state = qaWedgedRun(s.root);
    state.phases['1'].sessionId = 'sess-p1';
    // Both rungs already climbed and failed: nothing left to try.
    state.recoveries = {
      1: {
        attempts: 2, lastAt: new Date().toISOString(),
        rungs: [
          { situation: 'qa-failed', rung: 'resume-own-session', at: new Date().toISOString(), outcome: 'failed', params: { mode: 'qa-fix' } },
          { situation: 'qa-failed', rung: 'fix-agent', at: new Date().toISOString(), outcome: 'failed' },
        ],
      },
    };
    saveRun(state);

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false, 'every rung is spent');
    const after = loadRun(s.root, 'alpha', state.id)!;
    const errand = after.errand ?? after.recoveries?.['1']?.errand;
    assert.ok(errand, 'an exhausted climb must leave the ask behind');
    assert.match(errand!.need, /QA verdict/);
    assert.match(errand!.how, /qa-record\.sh|QA/);
    assert.equal(errand!.decisionKey, 'qa.exhausted', 'the ask names the manifest row that would answer it');
    assert.equal(errand!.policy, undefined, 'an owner word is not an automatic answer');
  } finally { s.cleanup(); }
});

test('a QA wedge the ladder has spent is WAIVED by policy under the shipped default — the verdict recorded, no errand', async () => {
  // Phase 11 (ZTD-9): `qa.exhausted` defaults to `waive`. The healer reaches
  // the same exhaustion as above, journals the ruling under its decision key,
  // records the waiver through the one QA door with `by: 'policy'`, and asks
  // nobody — the dependents are released on the next board read.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = qaWedgedRun(s.root);
    state.phases['1'].sessionId = 'sess-p1';
    state.recoveries = {
      1: {
        attempts: 2, lastAt: new Date().toISOString(),
        rungs: [
          { situation: 'qa-failed', rung: 'resume-own-session', at: new Date().toISOString(), outcome: 'failed', params: { mode: 'qa-fix' } },
          { situation: 'qa-failed', rung: 'fix-agent', at: new Date().toISOString(), outcome: 'failed' },
        ],
      },
    };
    saveRun(state);

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false, 'nothing is launched — the answer is a waiver, not a session');
    const after = loadRun(s.root, 'alpha', state.id)!;
    assert.equal(after.errand ?? after.recoveries?.['1']?.errand, undefined, 'a policy answer is not a person\'s ask');
    assert.deepEqual(
      { key: after.recoveries?.['1']?.policyAnswered?.decisionKey, answer: after.recoveries?.['1']?.policyAnswered?.answer, source: after.recoveries?.['1']?.policyAnswered?.source },
      { key: 'qa.exhausted', answer: 'waive', source: 'default' },
    );
    const journal = readFileSync(join(runDir(s.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string; data?: Record<string, unknown> });
    const answered = journal.find((e) => e.event === 'phase.policy-answered');
    assert.equal(answered?.data?.decisionKey, 'qa.exhausted');
    assert.equal(answered?.data?.answer, 'waive');
    const waived = journal.find((e) => e.event === 'phase.qa-waived');
    assert.equal(waived?.data?.by, 'policy', 'the waiver names the policy, not a person');
    assert.ok(!journal.some((e) => e.event === 'phase.errand'), 'no errand was written');
    assert.match(readFileSync(join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'), 'utf8'), /\|\s*1\s*\|\s*waived\s*\|/, 'the QA table records the waiver');
    const board = (await svc.board('alpha')).states;
    assert.notEqual(board[2], 'waiting', 'the waiver releases the dependent');
  } finally { s.cleanup(); }
});
/** `qaWedgedRun` with the verdict still OWED — the P2 incident's shape. */
function qaPendingRun(root: string): RunState {
  const state = qaWedgedRun(root);
  writeFileSync(
    join(root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
    '# QA\n\n## QA status\n\n| Phase | Result | Report |\n|--:|--|--|\n| 1 | pending | — |\n',
    'utf8',
  );
  state.halt = {
    at: new Date().toISOString(),
    reason: 'nothing left to run on its own — phase 1 is done but its QA verdict is pending, which holds phases 2, 3.',
    phase: 1,
    kind: 'plan-deadlocked',
  };
  saveRun(state);
  return state;
}

test('a qa-verdict rung killed by shutdown settles interrupted and the same rung climbs again', async () => {
  // Measured: a console restart killed the qa-verdict resume at 0 turns; the
  // sweep settled the rung `fixed` because the RECORD read done (the rung's
  // goal — a verdict — was nobody's test), the one-rung table exhausted, and
  // the pending verdict held nine phases for sixteen hours.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = qaPendingRun(s.root);
    state.phases['1'].sessionId = 'sess-p1';
    state.recoveries = {
      1: {
        attempts: 1, lastAt: new Date().toISOString(),
        rungs: [
          // Open (`running`), with no turns: the console died under it.
          { situation: 'qa-pending', rung: 'resume-own-session', at: new Date().toISOString(), outcome: 'running', params: { mode: 'qa-verdict' } },
        ],
      },
    };
    saveRun(state);

    const result = await svc.maybeAutoRecover('alpha');
    const after = loadRun(s.root, 'alpha', state.id)!;
    const rungs = after.recoveries?.['1']?.rungs ?? [];
    assert.equal(rungs[0]?.outcome, 'interrupted', 'a rung whose session never ran is not consumed');
    assert.equal(result.launched, true, 'the same rung climbs again');
    assert.equal(rungs[1]?.rung, 'resume-own-session');
    assert.equal(rungs[1]?.params?.mode, 'qa-verdict');
  } finally { s.cleanup(); }
});

test('a qa rung is settled by its verdict, not by the phase record', async () => {
  // The record reading `done` was always true — the phase FINISHED before QA
  // was owed. The rung's goal is the verdict, so the verdict is the judge.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = qaPendingRun(s.root);
    state.phases['1'].sessionId = 'sess-p1';
    state.recoveries = {
      1: {
        attempts: 1, lastAt: new Date().toISOString(),
        rungs: [
          { situation: 'qa-pending', rung: 'resume-own-session', at: new Date().toISOString(), outcome: 'running', params: { mode: 'qa-verdict' }, turns: 12 },
        ],
      },
    };
    saveRun(state);
    // The verdict landed (the resumed session recorded it before the sweep).
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
      '# QA\n\n## QA status\n\n| Phase | Result | Report |\n|--:|--|--|\n| 1 | pass | reports/phase-01-qa.md |\n',
      'utf8',
    );

    await svc.maybeAutoRecover('alpha');
    const after = loadRun(s.root, 'alpha', state.id)!;
    const rung = after.recoveries?.['1']?.rungs?.[0];
    assert.equal(rung?.outcome, 'fixed');
    assert.match(rung?.note ?? '', /verdict/, 'the note names the goal, not the record');
  } finally { s.cleanup(); }
});

test('a satisfied qa errand dissolves at the sweep', async () => {
  // The view suppresses it (inbox.ts); the record heals here — a standing
  // "needs you" over a recorded verdict is a false ask either way.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = qaPendingRun(s.root);
    state.recoveries = {
      1: {
        attempts: 2, lastAt: new Date().toISOString(),
        rungs: [
          { situation: 'qa-pending', rung: 'resume-own-session', at: new Date().toISOString(), outcome: 'failed', params: { mode: 'qa-verdict' }, turns: 8 },
        ],
        errand: {
          phase: 1, situation: 'qa-pending', tried: ['resume-own-session (qa-verdict) → failed'],
          need: 'A QA verdict for this phase — the plan gates on QA and none is recorded.',
          how: 'Run QA from the phase page.', at: new Date().toISOString(),
        },
      },
    };
    saveRun(state);
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
      '# QA\n\n## QA status\n\n| Phase | Result | Report |\n|--:|--|--|\n| 1 | pass | reports/phase-01-qa.md |\n',
      'utf8',
    );

    await svc.maybeAutoRecover('alpha');
    const after = loadRun(s.root, 'alpha', state.id)!;
    assert.equal(after.recoveries?.['1']?.errand, undefined, 'the ask was answered; the errand goes');
  } finally { s.cleanup(); }
});

test('maybeAutoRecover leaves an errand for a stop with no anchor at all', async () => {
  // The unattended half. `maybeAutoRecover` returned at its empty-candidate
  // guard, BEFORE the errand/journal/push machinery, so an unattended console
  // swept the run every five minutes for ever, refused with the same sentence
  // each time, and never once asked the person who could fix it.
  //
  // The QA shapes climb now, so the shape that reaches this guard is one with
  // no record to act on at all — here, a run whose only record the board has
  // overtaken and whose halt names a phase the QA table does not hold.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    // An owner word keeps the verdict a person's (the shipped `waive` would
    // record a waiver instead — see the QA-wedge cases above).
    svc.prefs.policy = { 'qa.exhausted': 'operator' };
    const state = qaWedgedRun(s.root);
    // Every rung spent, so the climb cannot start; the ask is all that is left.
    state.recoveries = {
      1: {
        attempts: 9, lastAt: new Date().toISOString(),
        rungs: [
          { situation: 'qa-failed', rung: 'resume-own-session', at: new Date().toISOString(), outcome: 'failed', params: { mode: 'qa-fix' } },
          { situation: 'qa-failed', rung: 'fix-agent', at: new Date().toISOString(), outcome: 'failed' },
        ],
      },
    };
    saveRun(state);
    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false);
    const after = loadRun(s.root, 'alpha', state.id)!;
    assert.ok(after.errand ?? after.recoveries?.['1']?.errand, 'the ask must be written, not just returned');
  } finally { s.cleanup(); }
});
test('a spent recovery budget still leaves the errand behind', async () => {
  // Two ceilings sit ahead of the ladder in `maybeAutoRecover`: the run's
  // per-phase launch cap and a hardcoded run-wide 5. Both `refuse` and move on
  // WITHOUT writing an errand — so a phase whose budget ran out went quiet
  // rather than asking. Exhaustion is exactly when a person has to be told:
  // "the ladder climbed everything it had and none of it worked" is the most
  // actionable thing this system ever knows, and it was the one case that said
  // nothing. (`ladder.ts`'s own exhaustion path has always written one.)
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = haltedRun(s.root);
    // Spend the per-phase budget the way the healer itself would have.
    state.recoveries = { 2: { attempts: 5, lastAt: new Date().toISOString() } };
    saveRun(state);

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false);
    assert.match(result.reason ?? '', /budget/);
    const after = loadRun(s.root, 'alpha', state.id)!;
    assert.ok(after.recoveries?.['2']?.errand, 'a spent budget is an ask, not a silence');
    assert.ok((after.recoveries!['2'].errand!.need ?? '').length > 0);
  } finally { s.cleanup(); }
});

test('the run-wide recovery ceiling comes from the ladder prefs, not a hardcoded 5', async () => {
  // `if (totalAttempts >= 5)` was a second, silent ceiling that contradicted
  // `ladderPerRunRungs` in Settings — an operator who raised the ladder budget
  // to 20 still got five.
  const s = scratch();
  try {
    const svc = service(s.root);
    svc.prefs.ladderPerRunRungs = 12;
    stubMint(svc);
    const state = haltedRun(s.root);
    state.recoveries = { 2: { attempts: 0, lastAt: new Date().toISOString() } };
    // Six launches across other phases: over the old hardcoded 5, under 12.
    state.recoveries['9'] = { attempts: 6, lastAt: new Date().toISOString() };
    saveRun(state);
    const result = await svc.maybeAutoRecover('alpha');
    assert.doesNotMatch(result.reason ?? '', /5 launches/,
      'the prefs are the ceiling; a second hardcoded one is a setting that lies');
  } finally { s.cleanup(); }
});

test('a rung this console may not drive still leaves an errand naming the flag', async () => {
  // `vehicleForRung` deliberately does NOT consult capability flags: a vehicle
  // the console has but may not use is still the right vehicle, and refusing it
  // BY NAME ("needs --allow-agent") beats skipping it silently, which would read
  // as "nothing to climb" and hide the flag that was actually in the way. That
  // reasoning is sound and stays.
  //
  // What was missing is the other half. The refusal returned without writing an
  // errand, so the reason reached a journal line and a HealResult — and the
  // operator, who is the only one who can restart the console with the flag,
  // was never told. The ladder's own exhaustion path has always written one.
  const s = scratch();
  try {
    const svc = service(s.root, { allowAgent: false, allowRun: false });
    const state = haltedRun(s.root);
    // No resumable session, so the ladder reaches for an agent rung.
    delete state.phases['2'].sessionId;
    delete state.phases['2'].resumeSessionId;
    saveRun(state);

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false);
    assert.match(result.reason ?? '', /--allow-agent/, 'the refusal still names the flag');
    const after = loadRun(s.root, 'alpha', state.id)!;
    const errand = after.recoveries?.['2']?.errand;
    assert.ok(errand, 'and the person who can supply the flag is asked for it');
    assert.match(`${errand!.need} ${errand!.how}`, /allow-agent/);
  } finally { s.cleanup(); }
});

test('a QA-blocked done phase is a candidate the ladder can actually climb', async () => {
  // When the QA situations had no rungs, admitting a board-`done` phase to the
  // candidate list bought nothing — it produced a better-worded refusal and a
  // push duplicating the inbox's, at the cost of contradicting the documented
  // candidate contract ("their records are closed by the reconcile pass, not
  // diagnosed"). That was the right call then.
  //
  // It is not the right call now: `qa-failed` and `qa-pending` climb, so the
  // phase holding the plan is a phase the ladder can genuinely act on. The guard
  // stays for every OTHER done phase — a settled phase is still settled.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = qaWedgedRun(s.root);
    state.phases['1'].sessionId = 'sess-p1';   // the session that built it survives
    saveRun(state);

    const board = (await svc.board('alpha')).states;
    const candidates = await svc.classifyOpenPhases('alpha', state, board);
    assert.equal(candidates.length, 1, 'the phase holding the plan is now reachable');
    assert.equal(candidates[0].phase, 1);
    assert.equal(candidates[0].situation.key, 'qa-failed');
  } finally { s.cleanup(); }
});

test('a genuinely settled done phase is still not a candidate', async () => {
  // The guard's whole purpose: a phase the board reads done, with a clean
  // verdict, is finished work. Diagnosing it would spend a board read and a
  // classify per pass, for ever, on every plan.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    // Phase 1 done and QA-passed; the run holds a record for it.
    mkdirSync(join(s.root, 'docs', 'handoffs', 'alpha'), { recursive: true });
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'phase-01-schema.md'),
      '---\nplan: docs/plans/alpha.md\nphase: 1\ntitle: schema\nstatus: complete\n---\n# done\n', 'utf8',
    );
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
      '# QA\n\n## QA status\n\n| Phase | Result | Report |\n|--:|--|--|\n| 1 | pass | reports/phase-01-qa.md |\n', 'utf8',
    );
    const state = newRun({ slug: 'alpha', root: s.root, autoRecover: true });
    state.status = 'parked';
    phaseRecord(state, 1).status = 'done';
    saveRun(state);

    const board = (await svc.board('alpha')).states;
    const candidates = await svc.classifyOpenPhases('alpha', state, board);
    assert.deepEqual(candidates.map((c) => c.phase), [], 'settled work is not diagnosed');
  } finally { s.cleanup(); }
});

test('a QA rung hands the session real commands, never placeholders', async () => {
  // A resumed session is mid-conversation and will run what it is given. A brief
  // that says `qa-record.sh <slug> <N>` is handing it a guess — and the one thing
  // this rung exists to produce is a verdict recorded in the right place under
  // the right name.
  const s = scratch();
  try {
    const svc = service(s.root);
    const build = (svc as unknown as {
      vehicleForRung: (
        rung: unknown, situation: unknown, record: unknown, evidence: unknown, slug: string,
      ) => { instruction?: string } | null;
    }).vehicleForRung.bind(svc);

    const record = { phase: 7, status: 'done', sessionId: 'sess-p7' };
    const evidence = { phase: 7, handoff: { exists: false }, qa: { mode: 'on', result: 'fail' } };

    for (const mode of ['qa-fix', 'qa-verdict']) {
      const vehicle = build(
        { vehicle: 'resume-own-session', params: { mode } }, { key: 'qa-failed' }, record, evidence, 'alpha',
      );
      const instruction = vehicle?.instruction ?? '';
      assert.match(instruction, /qa-record\.sh alpha 7/, `${mode}: the real slug and phase`);
      assert.match(instruction, /reports\/phase-07-qa\.md/, `${mode}: the real, zero-padded report path`);
      assert.doesNotMatch(instruction, /<slug>|<N>|<NN>/, `${mode}: no placeholder may survive into a brief`);
    }
  } finally { s.cleanup(); }
});

test('a phase whose handoff is on disk reports it as present, not absent', async () => {
  // `handoffFor` answers the parsed handoff or `undefined`; a `Handoff` carries
  // no `exists` field, so `handoff?.exists` was always undefined and EVERY phase
  // with a real handoff derived `{exists: false}`. Live on a real plan: one API
  // response carrying `phase.handoff.status: 'complete'` beside
  // `proof.handoff: 'absent'`, and a phase card telling the operator to "re-scan"
  // a file that was present, complete and already parsed. Two call sites share
  // the predicate, so this asserts through the SERVICE — `evidence-model.js` was
  // always right about what it was handed.
  const s = scratch();
  try {
    qaWedgedRun(s.root);            // writes a real phase-01 handoff, status: complete
    const svc = service(s.root);    // opened after, so the store's first scan sees it
    // `?include=handoffs`: the per-phase handoff REFERENCE has been behind a
    // projection since the payload phase (`shared/projection.js`) — 46.5 KB on
    // a real plan, and only the phase surfaces render it. `proof` is in the
    // board projection either way; this test asks for both in ONE response
    // because its whole subject is the two AGREEING.
    const detail = await svc.detail('alpha', undefined, new Set(['handoffs']));
    const phase1 = detail?.phases.find((p) => p.phase === 1);
    assert.ok(phase1, 'phase 1 must be in the detail');
    assert.equal(phase1!.handoff?.status, 'complete', 'the premise: the store parsed it');
    assert.equal(phase1!.proof?.handoff, 'complete', 'and the evidence must agree with the store');
    assert.ok(
      !(phase1!.proof?.why ?? []).some((w) => /handoff absent|re-scan/i.test(w)),
      `no "re-scan" about a file that is right there: ${(phase1!.proof?.why ?? []).join(' | ')}`,
    );
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * The last gate between a chosen QA rung and an actual launch
 * ------------------------------------------------------------------ */

test('preRecoveryGate: a done phase whose QA holds the plan is NOT superseded', async () => {
  // `preRecoveryGate` is the belt on every launch: it re-reads the board and
  // stands down when the board has moved past the halt. Its test for that is
  // `board[phase] === 'done'` — which is exactly true of the phase a QA verdict
  // is holding, and exactly the wrong conclusion about it. So the ladder chose
  // the right rung, and the gate refused it one line before the spawn:
  // "the board had already moved past the halt — records reconciled, nothing to
  // launch", on a plan where nothing had moved past anything.
  //
  // Keyed on the BOARD FACT, not on the halt's kind: the run that exposed this
  // was parked by an older build, so its halt carries no `kind` and no `phase`
  // at all, and any fix that reads the halt leaves every existing run wedged.
  const s = scratch();
  try {
    qaWedgedRun(s.root);
    const svc = service(s.root);
    const gate = (svc as unknown as {
      preRecoveryGate: (slug: string, state: RunState, phase: number) => Promise<string>;
    }).preRecoveryGate.bind(svc);

    const state = loadRun(s.root, 'alpha', (await svc.runFor('alpha'))!.id)!;
    // An OLD-style halt: no kind, no phase — the shape on disk right now.
    state.halt = { at: new Date().toISOString(), reason: 'nothing is ready to run: 6 phase(s) are still waiting.' };
    saveRun(state);

    assert.equal(await gate('alpha', state, 1), 'proceed',
      'a phase the QA gate is holding has not been overtaken by anything');
  } finally { s.cleanup(); }
});

test('preRecoveryGate: a genuinely finished phase is still superseded', async () => {
  // The guard's real job, unchanged: a phase the board finished and QA passed is
  // done, and launching anything for it would be spending on settled work.
  const s = scratch();
  try {
    mkdirSync(join(s.root, 'docs', 'handoffs', 'alpha'), { recursive: true });
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'phase-01-schema.md'),
      '---\nplan: docs/plans/alpha.md\nphase: 1\ntitle: schema\nstatus: complete\n---\n# done\n', 'utf8',
    );
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
      '# QA\n\n## QA status\n\n| Phase | Result | Report |\n|--:|--|--|\n| 1 | pass | reports/phase-01-qa.md |\n', 'utf8',
    );
    const svc = service(s.root);
    const gate = (svc as unknown as {
      preRecoveryGate: (slug: string, state: RunState, phase: number) => Promise<string>;
    }).preRecoveryGate.bind(svc);

    const state = newRun({ slug: 'alpha', root: s.root, autoRecover: true });
    state.status = 'parked';
    phaseRecord(state, 1).status = 'failed';
    state.halt = { at: new Date().toISOString(), reason: 'phase 1 failed', phase: 1, kind: 'verify-failed' };
    saveRun(state);

    assert.equal(await gate('alpha', state, 1), 'superseded',
      'finished work is finished — this is what the guard exists for');
  } finally { s.cleanup(); }
});

test('ACC-5.1 (RCV-4): preRecoveryGate answers unchanged / capped for the operator\'s verb only — the healer\'s callers never see either', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    const gate = (svc as unknown as {
      preRecoveryGate: (slug: string, state: RunState, phase: number, opts?: { verb?: boolean }) => Promise<string>;
      fingerprintFor: (slug: string, state: RunState, board: Record<number, string>) => string;
    });
    const state = haltedRun(s.root);
    const read = await svc.board('alpha');
    const now = gate.fingerprintFor.call(svc, 'alpha', state, read.states);
    assert.ok(now.length > 0);

    // No ledger yet: the verb proceeds like anyone else.
    assert.equal(await gate.preRecoveryGate.call(svc, 'alpha', state, 2, { verb: true }), 'proceed');
    // The last recovery ran under exactly this evidence.
    state.recoveries = { 2: { attempts: 0, lastAt: new Date().toISOString(), recovers: { count: 1, lastAt: new Date().toISOString(), lastFingerprint: now, lastMode: 'recheck' } } };
    saveRun(state);
    assert.equal(await gate.preRecoveryGate.call(svc, 'alpha', state, 2, { verb: true }), 'unchanged',
      'a click over evidence the last recovery already ran under changes nothing');
    assert.equal(await gate.preRecoveryGate.call(svc, 'alpha', state, 2), 'proceed',
      'the healer is held to its own fingerprint (RCV-9), never to the verb\'s ledger');
    // Evidence moved: the verb proceeds again.
    state.recoveries[2]!.recovers!.lastFingerprint = 'something-else';
    saveRun(state);
    assert.equal(await gate.preRecoveryGate.call(svc, 'alpha', state, 2, { verb: true }), 'proceed');
    // The cap.
    state.recoveries[2]!.recovers!.count = RECOVER_MAX_PER_PHASE;
    saveRun(state);
    assert.equal(await gate.preRecoveryGate.call(svc, 'alpha', state, 2, { verb: true }), 'capped');
    assert.equal(await gate.preRecoveryGate.call(svc, 'alpha', state, 2), 'proceed');

    // …and `recoverPhase` — the verb — refuses with a sentence naming the last
    // recovery, journals `run.recover.refused`, and arms nothing.
    state.recoveries[2]!.recovers = { count: 1, lastAt: '2026-09-14T10:00:00.000Z', lastFingerprint: now, lastMode: 'recheck' };
    saveRun(state);
    await assert.rejects(
      svc.recoverPhase('alpha', 2, 'recheck', { by: 'operator' }),
      /Nothing has changed since the recheck recovery of phase 2 at 2026-09-14T10:00:00.000Z/,
    );
    const journal = readFileSync(join(runDir(s.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string; data?: Record<string, unknown> });
    const refused = journal.filter((e) => e.event === 'run.recover.refused');
    assert.equal(refused.length, 1);
    assert.equal(refused[0].data?.why, 'unchanged');
    assert.equal(refused[0].data?.by, 'operator');
    assert.equal(journal.filter((e) => e.event === 'run.recover').length, 0, 'nothing was armed');
  } finally { s.cleanup(); }
});

test('a run parked by an OLDER build still gets its QA wedge climbed', async () => {
  // End to end, on the shape that is actually on disk: a halt with no kind and
  // no phase, both records `done`, a recorded QA fail. Every earlier layer was
  // right — the candidate list admits phase 1, the ladder picks `qa-fix` — and
  // the launch was refused by the gate above. This is the assertion that would
  // have caught it.
  const s = scratch();
  try {
    qaWedgedRun(s.root);
    const svc = service(s.root);
    stubMint(svc);
    const state = loadRun(s.root, 'alpha', (await svc.runFor('alpha'))!.id)!;
    state.halt = { at: new Date().toISOString(), reason: 'nothing is ready to run: 6 phase(s) are still waiting.' };
    state.phases['1'].sessionId = 'sess-p1';
    state.phases['1'].resumeSessionId = 'sess-p1';
    saveRun(state);

    let resumed: { phase?: number; mode?: string; instruction?: string } | null = null;
    const pooled = svc.runnerFor('alpha') as unknown as {
      recover: (o: { phase?: number; mode?: string; instruction?: string }) => Promise<unknown>;
    };
    pooled.recover = async (o) => { resumed = o; return state; };

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, true, `expected a launch, got: ${result.reason}`);
    assert.equal(result.phase, 1);
    assert.equal(result.situation, 'qa-failed');

    // The launch is fire-and-forget by design (the healer answers at once and
    // the session runs on), so wait for the drive rather than racing it.
    const deadline = Date.now() + 5_000;
    while (!resumed && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert.equal(resumed?.phase, 1, 'and it really drove the phase holding the plan');
    assert.equal(resumed?.mode, 'resume');
    assert.match(resumed?.instruction ?? '', /qa-record\.sh alpha 1/);
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * Per-phase QA: `- **QA:** on|off` in a phase's own section
 * ------------------------------------------------------------------ */

/** A plan that gates on QA, with phase 2 opting out for itself. */
function perPhaseQaPlan(root: string): void {
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), `---
slug: alpha
created: 2026-08-22
status: active
phases: 3
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | schema | — | — | app | it works |
| 2 | docs   | — | — | app | it reads |
| 3 | ship   | 2 | — | app | it ships |

## Session budget

**QA gate:** on

## Phases

### Phase 1 — schema
- **Size:** S

### Phase 2 — docs
- **Size:** S
- **QA:** off

### Phase 3 — ship
- **Size:** S
`, 'utf8');
}

test('the console reads a phase\'s own QA regime, not just the plan\'s', async () => {
  const s = scratch();
  try {
    perPhaseQaPlan(s.root);
    const svc = service(s.root);
    assert.equal((await svc.qaMode('alpha')).mode, 'on', 'the plan gates');
    assert.equal((await svc.qaMode('alpha', 1)).mode, 'on', 'a silent phase inherits it');
    assert.equal((await svc.qaMode('alpha', 2)).mode, 'off', 'and a phase may exempt itself');
    assert.match((await svc.qaMode('alpha', 2)).reason ?? '', /phase directive/,
      'the reason says WHERE the answer came from — "why is this not being reviewed" is the real question');
  } finally { s.cleanup(); }
});

test('a QA-exempt phase is never treated as QA-held by the healer', async () => {
  // `qaHolds` decides whether a board-`done` phase is admitted to the candidate
  // list as a blocker. A phase the plan exempts is done work, not a blocker —
  // admitting it would have the ladder resume a session to produce a verdict
  // nothing is waiting for.
  const s = scratch();
  try {
    perPhaseQaPlan(s.root);
    mkdirSync(join(s.root, 'docs', 'handoffs', 'alpha'), { recursive: true });
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
      '# QA\n\n## QA status\n\n| Phase | Result | Report |\n|--:|--|--|\n| 1 | fail | - |\n| 2 | fail | - |\n',
      'utf8',
    );
    const svc = service(s.root);
    const holds = (svc as unknown as {
      qaHolds: (slug: string, phase: number) => Promise<boolean>;
    }).qaHolds.bind(svc);

    assert.equal(await holds('alpha', 1), true, 'phase 1 gates and its verdict is red');
    assert.equal(await holds('alpha', 2), false, 'phase 2 exempted itself — its row governs nothing');
  } finally { s.cleanup(); }
});

test('a rung is not settled while its own session is still running', async () => {
  // Observed on a live run: the `qa-fix` rung recorded `outcome: 'failed'`, note
  // "the run reads running", while its `claude` process was eight minutes into
  // doing exactly what it was asked. The settle block reads the run's status the
  // moment `recoverPhase` resolves and treats anything that is not
  // parked-without-halt as a failure — but `running` is not a verdict, it is the
  // absence of one, and a run that is still going has not failed at anything.
  //
  // The cost is a lie in the ledger and a premature escalation: the next climb
  // reads rung 1 as spent and reaches for the more expensive rung 2.
  const s = scratch();
  try {
    qaWedgedRun(s.root);
    const svc = service(s.root);
    stubMint(svc);
    const state = loadRun(s.root, 'alpha', (await svc.runFor('alpha'))!.id)!;
    state.halt = { at: new Date().toISOString(), reason: 'nothing is ready to run.' };
    state.phases['1'].sessionId = 'sess-p1';
    state.phases['1'].resumeSessionId = 'sess-p1';
    saveRun(state);

    // The recovery resolves, but the run is still being driven — exactly the
    // shape that produced the false verdict.
    const pooled = svc.runnerFor('alpha') as unknown as {
      recover: (o: unknown) => Promise<unknown>; current: () => unknown;
    };
    // What the real one does: by the time `recoverPhase` resolves, the drive
    // loop owns the run and it reads `running`. The settle block prefers the
    // pooled runner's own `current()` over a load, so that is what is faked —
    // a `loadRun` would reclaim a `running` record whose pid is not alive and
    // report `interrupted`, which is a different story.
    // The run as it really is on disk (rung and all), with the one field that
    // matters overridden — a plain copy of the pre-climb `state` would carry no
    // rung, and the settle would find nothing to settle, which is a green test
    // that proves nothing.
    const asRunning = () => {
      const live = loadRun(s.root, 'alpha', state.id);
      return live ? { ...live, status: 'running' as const } : null;
    };
    pooled.recover = async () => asRunning();
    pooled.current = () => asRunning();

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, true);

    const deadline = Date.now() + 4_000;
    let rung: { outcome?: string } | undefined;
    while (Date.now() < deadline) {
      rung = loadRun(s.root, 'alpha', state.id)?.recoveries?.['1']?.rungs?.[0];
      if (rung?.outcome && rung.outcome !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.notEqual(rung?.outcome, 'failed',
      `a rung whose run is still driving has not failed: ${JSON.stringify(rung)}`);
  } finally { s.cleanup(); }
});

test('a QA-held phase is exempt from "superseded" even when other phases are ready', async () => {
  // The exemption was guarded by `wedgeCleared` — "does the BOARD have anything
  // ready or in flight?" — which is a plan-wide fact answering a per-phase
  // question. Whether some unrelated chain has work says nothing about whether
  // THIS phase's verdict is holding its own dependents, and on any plan with a
  // parallel branch the exemption silently evaporated: the ladder picked the QA
  // rung and the gate refused it again, exactly as before the fix.
  //
  // It only looked right because the specimen that exposed the bug happened to
  // have an empty ready set.
  const s = scratch();
  try {
    // A plan with a parallel branch: 1 -> 2, and an independent 3. Phase 1's
    // verdict holds 2 while 3 sits ready — the ordinary shape of any real plan,
    // and the one the guard silently failed on.
    writeFileSync(join(s.root, 'docs', 'plans', 'alpha.md'), `---
slug: alpha
created: 2026-08-22
status: active
phases: 3
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | schema   | — | — | app | it works |
| 2 | after it | 1 | — | app | it still works |
| 3 | elsewhere| — | — | app | it ships |

## Session budget

**QA gate:** on

## Phases

### Phase 1 — schema
- **Size:** S

### Phase 2 — after it
- **Size:** S

### Phase 3 — elsewhere
- **Size:** S
`, 'utf8');
    qaWedgedRun(s.root);
    const svc = service(s.root);
    const board = (await svc.board('alpha')).states;
    assert.ok(Object.values(board).includes('ready'), `the premise: something else is ready — ${JSON.stringify(board)}`);

    const gate = (svc as unknown as {
      preRecoveryGate: (slug: string, state: RunState, phase: number) => Promise<string>;
    }).preRecoveryGate.bind(svc);
    const state = loadRun(s.root, 'alpha', (await svc.runFor('alpha'))!.id)!;
    assert.equal(await gate('alpha', state, 1), 'proceed',
      'a verdict holding this phase\'s dependents is not settled by other work being ready');
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * Declared parks — the ladder stands down, the watch does the work
 *
 * Specimen: the 2026-08-28 filters incident. A session declared needs-human
 * for a production outage (reason ending "…then run the 4 §Verification
 * cmds"); the healer re-classified the park as plan-broken:verification off
 * that prose, boarded three sessions that each re-confirmed the outage and
 * re-parked (each scored `failed`), spent the ladder, and overwrote the
 * declared errand with a plan-repair prescription. These pin the fixed
 * behaviour end to end at the healer.
 * ------------------------------------------------------------------ */

const OUTAGE = 'Prod outage: boxes down, runners offline. Operator must restore box #2. '
  + 'Then run the 4 §Verification cmds and flip the handoff.';
const OUTAGE_REFS = ['gh:acme/app#run/33123610977'];

/** The incident's disk shape: parked on a declared needs-human, rungs spent, errand overwritten. */
function declaredParkRun(root: string): RunState {
  const state = haltedRun(root, {
    status: 'parked',
    halt: {
      at: new Date().toISOString(),
      // The restart shape on purpose: `park()` wrote no kind before the fix,
      // so the record's persisted declaration must carry the classification.
      reason: `phase 2 needs a person: ${OUTAGE}`,
      phase: 2,
    },
  });
  const record = state.phases['2'];
  record.status = 'parked';
  record.note = OUTAGE;
  record.watch = [...OUTAGE_REFS];
  record.declared = { status: 'needs-human', reason: OUTAGE, watch: [...OUTAGE_REFS], at: new Date().toISOString() };
  record.sessionId = 'sess-own-1';
  // The open rung's session RAN — its attempt began after the rung opened —
  // and re-declared: the evidence a settlement reads before the record's word
  // (steady-console phase 3, #553: no attempt after the rung is `withdrawn`).
  const rungAt = new Date(Date.now() - 60_000).toISOString();
  record.attemptStartedAt = new Date(Date.now() - 30_000).toISOString();
  (state.recoveries ??= {})['2'] = {
    attempts: 3,
    lastAt: new Date().toISOString(),
    rungs: [
      { situation: 'work-in-progress', rung: 'resume-own-session', at: new Date(Date.now() - 180_000).toISOString(), outcome: 'interrupted' },
      { situation: 'work-in-progress', rung: 'reboard-resume-brief', at: new Date(Date.now() - 120_000).toISOString(), outcome: 'failed' },
      { situation: 'work-in-progress', rung: 'reboard-resume-brief', at: rungAt, outcome: 'running' },
    ],
    errand: {
      phase: 2, situation: 'plan-broken:verification', at: new Date().toISOString(),
      tried: ['resume-own-session → interrupted', 'reboard-resume-brief → failed'],
      need: 'A plan, handoff or INDEX that passes validate.sh (or a runnable §Verification for the phase).',
      how: 'Open the plan, fix what the health panel names, then Retry — or press Repair with a new agent.',
    },
  };
  saveRun(state);
  return state;
}

/**
 * The healer's OLD probe seam, kept as a tripwire.
 *
 * Polling moved to `watch-scheduler.ts` (console-unattended-autopilot P2): the
 * healer no longer asks about a ref at all, because the convergence sweep is
 * five minutes wide and answers a different question. If a future change puts a
 * poll back on this path, this array stops being empty and the tests below say
 * so — which is more useful than deleting the helper, since "the healer polls
 * again" is exactly the regression that would restore the two-day p12 park.
 */
function stubWatch(svc: ReturnType<typeof service>, state: 'pending' | 'landed' | 'unknown') {
  const probes: string[] = [];
  (svc as unknown as Record<string, unknown>).probeWatch = async (target: { ref: string }) => {
    probes.push(target.ref);
    return { ref: target.ref, state, ...(state === 'landed' ? { detail: 'completed: success' } : {}) };
  };
  return probes;
}

test('a declared needs-human park stands the ladder down: no rung, no-defect settle, the errand heals', async () => {
  const s = scratch();
  try {
    const state = declaredParkRun(s.root);
    const svc = service(s.root);
    const probes = stubWatch(svc, 'pending');

    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false, 'testimony is not a failure — nothing is boarded against it');
    assert.match(out.reason ?? '', /declared needs-human/);
    // Named by what the watch clock will actually do with them (control-tower
    // phase 6, #19 ask 4), as far as anything knows now: nothing has probed the
    // ref yet, so it is not "live" (control-tower phase 88, #125).
    assert.match(out.reason ?? '', /the console is asking, with no answer yet about gh:acme\/app#run\/33123610977/,
      'the refs are still named to the operator — the WATCH CLOCK is what checks them');
    assert.deepEqual(probes, [], 'and the healer itself does not poll: that is the scheduler\'s clock now');

    const after = loadRun(s.root, 'alpha', state.id)!;
    const slot = after.recoveries!['2']!;
    // The open rung's session did its job — it re-checked and re-declared the
    // park. `failed` here is what escalated the outage up the model ladder.
    assert.equal(slot.rungs!.at(-1)!.outcome, 'no-defect');
    assert.equal(slot.rungs!.length, 3, 'and no fourth rung was climbed');
    // The overwritten errand heals back to the declaration's own words. Its
    // watch clause is derived wherever it is shown, never stored (`liveErrandHow`).
    assert.match(slot.errand!.situation, /^blocked-declared/);
    assert.equal(slot.errand!.need, OUTAGE);
    assert.equal(slot.errand!.watching, true);
    assert.doesNotMatch(slot.errand!.how, /gh:acme/, 'the stored words carry no clause to go stale');
    assert.match(
      liveErrandHow(slot.errand!, after.phases['2']),
      /The console is asking, with no answer yet about gh:acme\/app#run\/33123610977/,
    );
  } finally { s.cleanup(); }
});

test('the healer does not poll refs at all — that clock is the scheduler\'s', async () => {
  // It used to, and the coupling is what cost two days on
  // `aug-create-order-filters-remediation` p12: the poll only happened when a
  // five-minute convergence sweep visited the plan, behind a `noops` latch that
  // was telling the truth (nothing the healer reads HAD changed). The dedupe
  // this test used to assert now lives with the rotation that owns it —
  // `the-clock-is-evidence.test.ts`, "a pending ref inside its cadence costs
  // nothing" and "pending -> pending is not a transition".
  const s = scratch();
  try {
    const state = declaredParkRun(s.root);
    const svc = service(s.root);
    const probes = stubWatch(svc, 'pending');

    await svc.maybeAutoRecover('alpha');
    await svc.maybeAutoRecover('alpha');
    assert.deepEqual(probes, [], 'no probe, however many sweeps');
    const journal = readFileSync(
      join(runDir(s.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8',
    ).trim().split('\n').map((line) => JSON.parse(line) as { event: string });
    assert.equal(journal.filter((row) => row.event === 'phase.watch-checked').length, 0,
      'and no watch line on the converge path');
  } finally { s.cleanup(); }
});

test('a landing resumes the phase\'s own session — the declaration SURVIVES, no rung is charged', async () => {
  const s = scratch();
  try {
    const state = declaredParkRun(s.root);
    const svc = service(s.root);
    const resumed: Array<{ phase: number; mode: string; instruction?: string }> = [];
    (svc as unknown as Record<string, unknown>).recoverPhase = async (
      _slug: string, phase: number, mode: string, opts: { instruction?: string } = {},
    ) => {
      resumed.push({ phase, mode, instruction: opts.instruction });
      // A session ran and ended: the settlement reads the record's own attempt
      // bookkeeping, and a stub that leaves it untouched is a drive that
      // launched NOTHING — which is un-charged by design (H1). Move `endedAt`
      // exactly as a real attempt's teardown would.
      const fresh = loadRun(s.root, 'alpha', state.id)!;
      fresh.phases['2'].endedAt = new Date().toISOString();
      saveRun(fresh);
      return fresh;
    };

    // Driven through the scheduler's one call into the healer, which is how a
    // landing now arrives — the healer is handed a verdict, it does not go and
    // fetch one.
    const live = loadRun(s.root, 'alpha', state.id)!;
    await (svc as unknown as {
      onWatchLanded: (slug: string, st: RunState, phase: number, landed: { ref: string; state: string; detail?: string }) => Promise<void>;
    }).onWatchLanded('alpha', live, 2, {
      ref: OUTAGE_REFS[0], state: 'landed', detail: 'completed: success',
    });

    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].phase, 2);
    assert.equal(resumed[0].mode, 'resume');
    assert.match(resumed[0].instruction ?? '', /has landed: gh:acme\/app#run\/33123610977/);

    const after = loadRun(s.root, 'alpha', state.id)!;
    // The landing rides ON the declaration, so the two are retired together and
    // a landing can never outlive the wait it answers.
    assert.equal(after.phases['2'].declared?.landed?.ref, OUTAGE_REFS[0]);
    assert.equal(after.phases['2'].declared?.landed?.resumes, 1);
    // R1: the declaration is the SESSION's testimony, and the resume it is
    // handed to may queue, cap or fail to spawn. It used to be deleted here,
    // before admission — so exactly the failures this resume exists to survive
    // destroyed the evidence of what the phase was waiting for, and its next
    // classification read "no handoff, no declaration" and called the plan
    // broken. Only the session producing a turn spends it.
    assert.equal(after.phases['2'].declared?.status, 'needs-human', 'the testimony outlives the resume');
    assert.equal(after.phases['2'].watchResumes, 1, 'the landing is counted, so it cannot re-fire for ever');
    assert.equal(after.recoveries!['2']!.attempts, 3, 'the resume is the declared plan, not a ladder spend');
    assert.equal(after.recoveries!['2']!.rungs!.length, 3, 'and no rung was appended for it');
    // The stale `running` rung this fixture carries is settled by the HEALER's
    // arm on its own pass (the first test in this group asserts the
    // `no-defect`), not by a landing. A landing is a fact about the world; it
    // is not an outcome for a rung somebody else opened, and having it settle
    // one would mean the ladder's ledger could be written by a `gh` poll.
  } finally { s.cleanup(); }
});

/* ---- autopilot-token-drain phase 4: the resume policy on a stopped run ---- */

const P4_HOUR = 60 * 60_000;

/** A session's counters as `record.tokens` keeps them, ended `endedAgoMs` ago. */
const tokensEnded = (sessionId: string, lastContext: number, endedAgoMs: number) => [{
  mode: 'phase', attempt: 1, sessionId, resumed: false, model: 'claude-opus-5[1m]', window: 1_000_000,
  calls: 300, lastContext, peakContext: lastContext, input: 600, cacheWrite: 900_000, cacheRead: 90_000_000,
  output: 120_000, rebuilds: 0, account: 'default', endedAt: new Date(Date.now() - endedAgoMs).toISOString(),
}];

test('autopilot-token-drain P4: the healer offers no own-session rung for a session not worth resuming — it names why, and an unblock boards fresh', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    const resolve = (svc as unknown as {
      resolveVehicle: (
        rung: unknown, situation: unknown, record: unknown, evidence: unknown, slug: string, state: unknown,
      ) => { vehicle?: { kind: string; brief?: string; mode?: string }; refused?: string };
    }).resolveVehicle.bind(svc);
    const cold = { phase: 4, status: 'failed', sessionId: 'sess-big', tokens: tokensEnded('sess-big', 681_000, 4 * P4_HOUR) };
    const evidence = { phase: 4, handoff: { exists: true, outstanding: 'finish the parser' } };

    const own = resolve({ vehicle: 'resume-own-session', params: { mode: 'continue' } }, { key: 'work-in-progress' }, cold, evidence, 'alpha', null);
    assert.equal(own.vehicle, undefined, 'no --resume of a 681k session four hours cold');
    assert.match(own.refused ?? '', /not worth resuming/);
    assert.match(own.refused ?? '', /681k tokens of context/);
    const closeout = resolve({ vehicle: 'closeout-own-session' }, { key: 'done-unrecorded' }, cold, evidence, 'alpha', null);
    assert.match(closeout.refused ?? '', /not worth resuming/);
    const unblock = resolve({ vehicle: 'unblock-session' }, { key: 'blocked-declared:unknown' }, cold, evidence, 'alpha', null);
    assert.deepEqual(unblock.vehicle, { kind: 'reboard', brief: 'unblock' }, 'the unblock boards fresh with its brief');

    // Under the wrap-up line: since phase 46 a session that ended past
    // (CONTEXT_WRAPUP_FRACTION − RESUME_WRAPUP_MARGIN) × its window — 550k of
    // 1M — boards fresh however warm it is (`context-wrapup`).
    const warm = { ...cold, tokens: tokensEnded('sess-big', 400_000, 2 * 60_000) };
    const resumed = resolve({ vehicle: 'resume-own-session', params: { mode: 'continue' } }, { key: 'work-in-progress' }, warm, evidence, 'alpha', null);
    assert.equal(resumed.vehicle?.kind, 'session', 'a warm session is resumed as before');
  } finally { s.cleanup(); }
});

test('autopilot-token-drain P4: a landing for a session not worth resuming re-boards the phase fresh with the landing as its brief — never --resume', async () => {
  const s = scratch();
  try {
    const state = declaredParkRun(s.root);
    state.phases['2'].tokens = tokensEnded('sess-own-1', 700_000, 3 * P4_HOUR);
    saveRun(state);
    const svc = service(s.root);
    const resumed: unknown[] = [];
    const retried: { phase: number; addendum?: string }[] = [];
    (svc as unknown as Record<string, unknown>).recoverPhase = async (...args: unknown[]) => { resumed.push(args); return null; };
    (svc as unknown as Record<string, unknown>).retryPhase = async (
      _slug: string, phase: number, override?: { addendum?: string },
    ) => {
      retried.push({ phase, addendum: override?.addendum });
      return loadRun(s.root, 'alpha', state.id);
    };

    const live = loadRun(s.root, 'alpha', state.id)!;
    await (svc as unknown as {
      onWatchLanded: (slug: string, st: RunState, phase: number, landed: { ref: string; state: string; detail?: string }) => Promise<void>;
    }).onWatchLanded('alpha', live, 2, { ref: OUTAGE_REFS[0], state: 'landed', detail: 'completed: success' });

    assert.equal(resumed.length, 0, 'the 700k session is not resumed');
    assert.equal(retried.length, 1, 'the phase is re-boarded fresh instead');
    assert.equal(retried[0].phase, 2);
    assert.match(retried[0].addendum ?? '', /has landed: gh:acme\/app#run\/33123610977/, 'carrying what landed');
    assert.match(retried[0].addendum ?? '', /700k tokens of context/, 'and why its session is not resumed');
    assert.equal(loadRun(s.root, 'alpha', state.id)!.phases['2'].watchResumes, 1, 'counted like any delivery');
  } finally { s.cleanup(); }
});

/**
 * A clock for driving `WatchScheduler.tick()` by hand: its timers never fire,
 * so nothing races the test and nothing holds the process open.
 */
const STILL_CLOCK = {
  now: () => Date.now(),
  setTimeout: (_fn: () => void, _ms: number): unknown => 0,
  clearTimeout: (_h: unknown): void => {},
};

/** The healer's own settlement is asynchronous — let it run. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

test('a REJECTING recoverPhase un-charges the delivery, and the landing is offered again next cadence', async () => {
  // QA round 3, H1(b) — the E1 shape, 5/5 deterministic against `9fd36ad`. The
  // `.catch` rollback un-charged `watchResumes` but its `delete
  // row.deliveredAt` was a NO-OP: the scheduler stamped the receipt AFTER the
  // rejection had already settled, leaving 0 charges (the errand unreachable)
  // AND a permanent gate — an eternal wait with no errand at all. The stamp is
  // now written in `resumeOnWatchLanded`, before the drive, where this rollback
  // can reach it; the hold while the drive settles is `watchResumeInFlight`.
  const s = scratch();
  try {
    const state = declaredParkRun(s.root);
    const svc = service(s.root);
    let calls = 0;
    (svc as unknown as Record<string, unknown>).recoverPhase = async () => {
      calls += 1;
      throw new Error('alpha is in progress. Pause or stop it before recovering a phase.');
    };

    const live = loadRun(s.root, 'alpha', state.id)!;
    const scheduler = new WatchScheduler({
      clock: STILL_CLOCK,
      runs: () => [{ slug: 'alpha', state: live }],
      probe: async (t: { ref: string }) => ({ ref: t.ref, state: 'landed' as const, detail: 'completed: success' }),
      // The `async`/`await` wrapper is LOAD-BEARING for the red-first proof: it
      // adds the one promise hop that pins QA round 3's measured E1 ordering —
      // the healer's `.catch` rollback settling BEFORE the scheduler's stamp
      // used to be written, which is what made the old receipt un-revocable
      // (the delete ran against a row that had no stamp yet). Against the fix
      // the ordering is irrelevant, because the scheduler writes no stamp at
      // all — which is the point.
      onLanded: async (sl: string, st: RunState, ph: number, l: { ref: string; state: string }) =>
        await (svc as unknown as {
          onWatchLanded: (sl: string, st: RunState, ph: number, l: unknown) => Promise<'resumed' | 'deferred' | 'done'>;
        }).onWatchLanded(sl, st, ph, l),
      resumeInFlight: (sl: string, ph: number) => svc.watchResumeInFlight(sl, ph),
      save: () => {},
    });
    scheduler.open();
    try {
      await scheduler.tick();
      await settled();
      assert.equal(calls, 1);

      const rec = () => live.phases['2'];
      const row = () => rec().watchState!.refs[0];
      // The rollback reached BOTH halves of the delivery — the count and the
      // stamp. Deleting the rollback body (mutation M-G1c) turns this red.
      assert.equal(rec().watchResumes, undefined, 'the charge is rolled back — nothing was resumed');
      assert.equal(row().deliveredAt, undefined, 'and the stamp with it — it was written where the rollback lives');

      // Next cadence: the landing is offered AGAIN. At `9fd36ad` the stamp
      // gated this for ever (`endedAt` was never going to move).
      row().nextDueAt = 0;
      await scheduler.tick();
      await settled();
      assert.equal(calls, 2, 'offered again next cadence — the drive settled and held nothing');

      // …and the landing was journalled ONCE, not once per delivery: the
      // dedupe (`watchLandedJournalledFor`) has a test at last (M-G6).
      const journal = readFileSync(
        join(runDir(s.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8',
      ).trim().split('\n').map((line) => JSON.parse(line) as { event: string });
      assert.equal(journal.filter((r) => r.event === 'phase.watch-landed').length, 1,
        'one landing, one line — a re-delivery is the console\'s own willingness to act, not news');
    } finally { scheduler.close(); }
  } finally { s.cleanup(); }
});

/**
 * SLF-8 / RCV-8 — ten rejections of one landing. The scheduler drives the
 * landing through the real `onWatchLanded`; `recoverPhase` is a drive that
 * throws the foreign-lock refusal `assertNotClaimed` throws, with the lock's
 * lease. What must hold: the re-offer BACKS OFF (the series, or the lease's end
 * when later), the rejection ledger is bounded at `MAX_BOOT_RESUMES` and then
 * writes ONE errand (the class RCV-8 found unreachable), `watchResumes` stays
 * un-charged (the drives launched nothing — that accounting was right), and
 * `run.watch-resume-failed` is said once per distinct reason per lease.
 */
async function rejectedLanding(
  s: { root: string }, reject: () => Error,
): Promise<{ live: RunState; scheduler: InstanceType<typeof WatchScheduler>; calls: () => number; tick: () => Promise<void> }> {
  const state = declaredParkRun(s.root);
  const svc = service(s.root);
  let calls = 0;
  (svc as unknown as Record<string, unknown>).recoverPhase = async () => { calls += 1; throw reject(); };
  const live = loadRun(s.root, 'alpha', state.id)!;
  const scheduler = new WatchScheduler({
    clock: STILL_CLOCK,
    runs: () => [{ slug: 'alpha', state: live }],
    probe: async (t: { ref: string }) => ({ ref: t.ref, state: 'landed' as const, detail: 'completed: success' }),
    onLanded: async (sl: string, st: RunState, ph: number, l: { ref: string; state: string }) =>
      await (svc as unknown as {
        onWatchLanded: (sl: string, st: RunState, ph: number, l: unknown) => Promise<'resumed' | 'deferred' | 'done'>;
      }).onWatchLanded(sl, st, ph, l),
    resumeInFlight: (sl: string, ph: number) => svc.watchResumeInFlight(sl, ph),
    save: () => {},
  });
  scheduler.open();
  return {
    live, scheduler, calls: () => calls,
    tick: async () => { await scheduler.tick(); await settled(); },
  };
}

test('SLF-8/RCV-8: ten rejections back off along the series, charge a bounded ledger, and end in ONE errand — the warning said once', async () => {
  const s = scratch();
  try {
    // A time cutoff, not a ring position: the log ring holds 200 entries, and a
    // file that has already filled it answers `length === 200` before AND after.
    const since = Date.now();
    const h = await rejectedLanding(s, () => new Error('RecoveryBusyError: a recovery of this phase is already running'));
    try {
      const rec = () => h.live.phases['2'];
      const row = () => rec().watchState!.refs[0];
      const gaps: number[] = [];
      for (let i = 0; i < 10; i++) {
        const offered = h.calls();
        const t0 = Date.now();
        await h.tick();
        if (h.calls() === offered) break; // no longer offered: the landing retired into an errand
        assert.equal(rec().watchResumes, undefined, 'the drive launched nothing: the delivery stays un-charged');
        // The re-offer clock the rejection left on the row — the series step
        // for this many rejections, never a flat minute. The CAPPING rejection
        // leaves none: the landing is an errand now and the row retires.
        if (row().nextDueAt === undefined) break;
        gaps.push(row().nextDueAt! - t0);
        row().nextDueAt = 0; // the test's clock is still; force the next cadence
      }
      assert.equal(h.calls(), 3, 'three offers — the ledger is bounded at MAX_BOOT_RESUMES, and the rest were never offered');
      assert.equal(rec().watchRejections?.count, 3);
      assert.match(rec().watchRejections?.reason ?? '', /RecoveryBusyError/);
      // Increasing intervals before the cap: 60 s, then 120 s (± the tick's own ms).
      assert.equal(gaps.length, 2);
      for (const [i, gap] of gaps.entries()) {
        assert.ok(Math.abs(gap - WATCH_REDELIVER_SERIES_MS[i]) < 2_000, `rejection ${i + 1}: re-offered in ${gap} ms, series says ${WATCH_REDELIVER_SERIES_MS[i]}`);
      }
      assert.equal(row().nextDueAt, undefined, 'the capping rejection retired the row');
      // Further ticks offer nothing: the errand stands, the row is terminal.
      await h.tick();
      await h.tick();
      assert.equal(h.calls(), 3);
      // The errand the class could never reach: written once, and the row retired.
      assert.equal(rec().watchLandedErrandFor, OUTAGE_REFS[0]);
      const journal = readFileSync(join(runDir(s.root, 'alpha'), `run-${h.live.id}.jsonl`), 'utf8')
        .trim().split('\n').map((line) => JSON.parse(line) as { event: string; data?: { need?: string } });
      const errands = journal.filter((r) => r.event === 'phase.errand');
      assert.equal(errands.length, 1, 'one errand, not one per rejection');
      assert.match(errands[0].data?.need ?? '', /3 attempts to resume this phase were refused/);
      assert.equal(journal.filter((r) => r.event === 'phase.watch-landed').length, 1, 'one landing, one line');
      // …and said ONCE: the same words, no lease, logged on the first rejection only.
      const warned = recentLog(500).filter((e) => e.event === 'run.watch-resume-failed' && Date.parse(e.time) >= since);
      assert.equal(warned.length, 1, `run.watch-resume-failed ×${warned.length}`);
    } finally { h.scheduler.close(); }
  } finally { s.cleanup(); }
});

test('SLF-8/RCV-8: a foreign-lease rejection backs off to the LEASE, not to the minute — and a new lease is news again', async () => {
  const s = scratch();
  try {
    // A time cutoff, not a ring position: the log ring holds 200 entries, and a
    // file that has already filled it answers `length === 200` before AND after.
    const since = Date.now();
    let leaseUntil = Date.now() + 20 * 60_000;
    const h = await rejectedLanding(s, () => new PhaseClaimedError('alpha', 2, { owner: 'sam@laptop', host: 'laptop', leaseUntil }));
    try {
      const rec = () => h.live.phases['2'];
      const row = () => rec().watchState!.refs[0];
      await h.tick();
      assert.equal(h.calls(), 1);
      assert.ok(Math.abs(row().nextDueAt! - leaseUntil) < 1_000, `re-offered at the lease's end (${row().nextDueAt} vs ${leaseUntil})`);
      assert.equal(rec().watchRejections?.until, leaseUntil);
      assert.equal(redeliverAfter(1, Date.now(), leaseUntil), leaseUntil, 'the series step is a floor; a later clock wins');
      // The same lease, rejected again: no second warning.
      row().nextDueAt = 0;
      await h.tick();
      assert.equal(h.calls(), 2);
      let warned = recentLog(500).filter((e) => e.event === 'run.watch-resume-failed' && Date.parse(e.time) >= since);
      assert.equal(warned.length, 1, 'the same reason inside the same lease is not said again');
      // A NEW lease (the holder renewed) is a distinct fact — said once more.
      leaseUntil += 60 * 60_000;
      row().nextDueAt = 0;
      await h.tick();
      assert.equal(h.calls(), 3);
      warned = recentLog(500).filter((e) => e.event === 'run.watch-resume-failed' && Date.parse(e.time) >= since);
      assert.equal(warned.length, 2, 'a new lease is a new warning');
      assert.equal(rec().watchRejections?.count, 3, 'and the ledger is at its cap');
    } finally { h.scheduler.close(); }
  } finally { s.cleanup(); }
});

test('RCV-8: two refs landing on one phase journal exactly two phase.watch-landed over ten redeliveries', async () => {
  const s = scratch();
  try {
    const state = declaredParkRun(s.root);
    // Two refs declared, both landing; the healer's drive keeps resolving
    // without launching, so the landings are re-offered again and again.
    const refs = ['gh:acme/app#run/33123610977', 'gh:acme/infra#pr/104'];
    state.phases['2'].watch = [...refs];
    state.phases['2'].declared = { status: 'needs-human', reason: OUTAGE, watch: [...refs], at: new Date().toISOString() };
    saveRun(state);
    const svc = service(s.root);
    (svc as unknown as Record<string, unknown>).recoverPhase = async () => null;
    const live = loadRun(s.root, 'alpha', state.id)!;
    const scheduler = new WatchScheduler({
      clock: STILL_CLOCK,
      runs: () => [{ slug: 'alpha', state: live }],
      probe: async (t: { ref: string }) => ({ ref: t.ref, state: 'landed' as const, detail: 'completed: success' }),
      onLanded: async (sl: string, st: RunState, ph: number, l: { ref: string; state: string }) =>
        await (svc as unknown as {
          onWatchLanded: (sl: string, st: RunState, ph: number, l: unknown) => Promise<'resumed' | 'deferred' | 'done'>;
        }).onWatchLanded(sl, st, ph, l),
      resumeInFlight: (sl: string, ph: number) => svc.watchResumeInFlight(sl, ph),
      save: () => {},
    });
    scheduler.open();
    try {
      for (let i = 0; i < 10; i++) {
        await scheduler.tick();
        await settled();
        for (const row of live.phases['2'].watchState?.refs ?? []) if (row.nextDueAt !== undefined) row.nextDueAt = 0;
      }
      const journal = readFileSync(join(runDir(s.root, 'alpha'), `run-${live.id}.jsonl`), 'utf8')
        .trim().split('\n').map((line) => JSON.parse(line) as { event: string; data?: { ref?: string } });
      const landed = journal.filter((r) => r.event === 'phase.watch-landed').map((r) => r.data?.ref).sort();
      assert.deepEqual(landed, [...refs].sort(), 'two landings, two lines — one string stamp used to flip between them and re-journal both every minute');
      assert.deepEqual([...(live.phases['2'].watchLandedJournalledFor ?? [])].sort(), [...refs].sort(), 'the stamp is a per-ref set');
    } finally { scheduler.close(); }
  } finally { s.cleanup(); }
});

test('a recoverPhase that RESOLVES without launching does not spend the offer for ever', async () => {
  // QA round 3, H1(a) — the B2 shape: an adopt-orphan refusal, a cancelled
  // admission, a superseded gate and a null retry all RESOLVE having started
  // no session. Each was stamped as a delivery, and because no attempt would
  // ever end, the stamp gated the landing for ever — one offer in a simulated
  // week, no errand, the p12 park re-created by the receipt meant to end it.
  // The settlement now reads what the drive left behind (`endedAt` unmoved, no
  // runner driving) and un-charges the delivery.
  const s = scratch();
  try {
    const state = declaredParkRun(s.root);
    const svc = service(s.root);
    let calls = 0;
    (svc as unknown as Record<string, unknown>).recoverPhase = async () => {
      calls += 1;
      return loadRun(s.root, 'alpha', state.id); // resolves; launches nothing
    };

    const live = loadRun(s.root, 'alpha', state.id)!;
    const scheduler = new WatchScheduler({
      clock: STILL_CLOCK,
      runs: () => [{ slug: 'alpha', state: live }],
      probe: async (t: { ref: string }) => ({ ref: t.ref, state: 'landed' as const, detail: 'completed: success' }),
      onLanded: (sl: string, st: RunState, ph: number, l: { ref: string; state: string }) =>
        (svc as unknown as {
          onWatchLanded: (sl: string, st: RunState, ph: number, l: unknown) => Promise<'resumed' | 'deferred' | 'done'>;
        }).onWatchLanded(sl, st, ph, l),
      resumeInFlight: (sl: string, ph: number) => svc.watchResumeInFlight(sl, ph),
      save: () => {},
    });
    scheduler.open();
    try {
      await scheduler.tick();
      await settled();
      assert.equal(calls, 1);
      assert.equal(live.phases['2'].watchResumes, undefined,
        'a drive that launched nothing is un-charged at settlement');
      assert.equal(live.phases['2'].watchState!.refs[0].deliveredAt, undefined,
        'and leaves no stamp behind');

      live.phases['2'].watchState!.refs[0].nextDueAt = 0;
      await scheduler.tick();
      await settled();
      assert.equal(calls, 2, 'the offer is not spent for ever');
    } finally { scheduler.close(); }
  } finally { s.cleanup(); }
});

test('a phase\'s SECOND wait gets its own three offers — the first wait\'s spent count does not survive', async () => {
  // QA round 3, H2 — the D2 shape, end to end. `watchResumes` and
  // `watchLandedErrandFor` were deleted only by `resetForRetry`, so a session
  // that produced work and then declared a NEW wait inherited both: its very
  // first landing went straight to the over-cap branch and wrote an errand
  // reading "3 resumes of this phase produced nothing" — about resumes that
  // never happened, for a declaration one landing old.
  const s = scratch();
  try {
    const state = declaredParkRun(s.root);
    const svc = service(s.root);
    const resumed: number[] = [];
    (svc as unknown as Record<string, unknown>).recoverPhase = async (_slug: string, phase: number) => {
      resumed.push(phase);
      // The resume launches: move `endedAt` as a real attempt's teardown would,
      // or the settlement un-charges the delivery as one that started nothing.
      const fresh = loadRun(s.root, 'alpha', state.id)!;
      fresh.phases['2'].endedAt = new Date().toISOString();
      saveRun(fresh);
      return fresh;
    };

    const live = loadRun(s.root, 'alpha', state.id)!;
    const rec = live.phases['2'];
    // The FIRST wait burned all its offers…
    rec.watchResumes = 4;
    rec.watchLandedErrandFor = OUTAGE_REFS[0];
    // …then the resumed session produced a turn (the one licence the boarding
    // path takes), and declared a brand-new wait on a DIFFERENT ref — exactly
    // what the outcome arms write.
    consumeDeclaration(rec, 'session-productive');
    rec.declared = {
      status: 'needs-human', reason: 'the second wait',
      watch: ['gh:acme/app#run/44444444444'], at: new Date().toISOString(),
    };
    rec.watch = ['gh:acme/app#run/44444444444'];
    saveRun(live);

    await (svc as unknown as {
      onWatchLanded: (sl: string, st: RunState, ph: number, l: unknown) => Promise<'resumed' | 'deferred' | 'done'>;
    }).onWatchLanded('alpha', live, 2, {
      ref: 'gh:acme/app#run/44444444444', state: 'landed', detail: 'completed: success',
    });

    assert.deepEqual(resumed, [2], 'the second wait\'s first landing RESUMES — it does not inherit a spent budget');
    assert.equal(live.phases['2'].watchResumes, 1, 'its count starts at one');
    assert.notEqual(live.phases['2'].watchLandedErrandFor, 'gh:acme/app#run/44444444444',
      'and no over-cap errand is written against it');
  } finally { s.cleanup(); }
});

test('a declared park stands down whatever its refs say — never a resume, never the old session burn', async () => {
  // The `unknown` case used to be reachable here because the healer polled.
  // Now it never resumes on this path at all, whatever the world is doing:
  // the ONLY door to a resume is a `landed` verdict handed in by the watch
  // clock, which is a strictly narrower promise than the one this test made.
  const s = scratch();
  try {
    declaredParkRun(s.root);
    const svc = service(s.root);
    const probes = stubWatch(svc, 'unknown');
    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    assert.match(out.reason ?? '', /declared needs-human/);
    assert.deepEqual(probes, []);
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * The posture sweep (console-parallel-repaint P12): standing errands, one
 * more rung while the work is moving, and the switch an errand names
 * ------------------------------------------------------------------ */

test('a person\'s errand STANDS across sweeps: written once, never rewritten with a fresh clock, one journal line', async () => {
  // Measured before this: one manual gate written 51 times in a day, one
  // declared blocker 16 times in five hours — every five-minute sweep re-ran
  // the exhaustion path, minted a new `at`, and (the announcer keys on `at`)
  // re-pushed the same ask.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = haltedRun(s.root);
    state.recoveries = { 2: { attempts: 5, lastAt: new Date().toISOString() } };
    saveRun(state);

    const first = await svc.maybeAutoRecover('alpha');
    assert.equal(first.launched, false);
    const written = loadRun(s.root, 'alpha', state.id)!.recoveries?.['2']?.errand;
    assert.ok(written, 'the first sweep writes the errand');

    const second = await svc.maybeAutoRecover('alpha');
    assert.equal(second.launched, false);
    assert.match(second.reason ?? '', /has stood since/, 'the pass says it looked and found the ask already standing');
    const after = loadRun(s.root, 'alpha', state.id)!.recoveries?.['2']?.errand;
    assert.equal(after?.at, written!.at, 'the errand keeps the clock it was first written on');
    const journal = readFileSync(join(runDir(s.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string });
    assert.equal(journal.filter((j) => j.event === 'phase.errand').length, 1, 'one journal line, not one per sweep');
  } finally { s.cleanup(); }
});

test('ladderExtendOnProgress: a spent rung count is widened ONCE when the newest settled rung landed commits — off by default, never twice', async () => {
  const s = scratch();
  try {
    // Dated commits, so "since the rung began" is a fact and not a race:
    // the seed predates the rung, the progress commit follows it.
    const dated = (when: string) => ({
      ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
      GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when,
    });
    execFileSync('git', ['init', '-q'], { cwd: s.root, env: dated('2026-01-01T00:00:00Z') });
    execFileSync('git', ['add', '-A'], { cwd: s.root, env: dated('2026-01-01T00:00:00Z') });
    execFileSync('git', ['commit', '-qm', 'seed'], { cwd: s.root, env: dated('2026-01-01T00:00:00Z') });
    const svc = service(s.root);
    stubMint(svc);
    const sessions = stubSession(svc);
    svc.prefs.ladderPerPhaseRungs = 1;
    const state = haltedRun(s.root);
    const rungAt = '2026-06-01T00:00:00.000Z';
    state.recoveries = {
      2: {
        attempts: 1, lastAt: rungAt,
        rungs: [{ situation: 'verify-red', rung: 'resume-own-session', params: { mode: 'fix-verification' }, at: rungAt, outcome: 'failed', costUsd: 2 }],
      },
    };
    saveRun(state);

    // Nothing landed since the rung: the count is the count, whatever the switch says.
    svc.prefs.ladderExtendOnProgress = true;
    const flat = await svc.maybeAutoRecover('alpha');
    assert.equal(flat.launched, false);
    assert.match(flat.reason ?? '', /1 of 1 rungs/);

    // A commit lands after the rung began …
    writeFileSync(join(s.root, 'progress.txt'), 'moved\n', 'utf8');
    execFileSync('git', ['add', '-A'], { cwd: s.root, env: dated('2026-08-01T00:00:00Z') });
    execFileSync('git', ['commit', '-qm', 'progress'], { cwd: s.root, env: dated('2026-08-01T00:00:00Z') });

    // … which changes nothing while the switch is off (the shipped default) …
    svc.prefs.ladderExtendOnProgress = false;
    const off = await svc.maybeAutoRecover('alpha');
    assert.equal(off.launched, false, 'off by default: the errand stands');
    assert.match(off.reason ?? '', /1 of 1 rungs/);

    // … and buys exactly one more rung — the stronger agent — when it is on.
    svc.prefs.ladderExtendOnProgress = true;
    const widened = await svc.maybeAutoRecover('alpha');
    assert.equal(widened.launched, true, widened.reason);
    assert.equal(widened.rung, 'fix-agent');
    assert.equal(sessions.length, 1);
    const after = loadRun(s.root, 'alpha', state.id)!;
    assert.equal(after.recoveries?.['2']?.extended?.commits, 1);
    assert.equal(after.recoveries?.['2']?.extended?.since, rungAt);
    assert.equal(after.recoveries?.['2']?.extended?.situation, 'verify-red');
    const journal = () => readFileSync(join(runDir(s.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string; data: Record<string, unknown> });
    const extended = journal().filter((j) => j.event === 'phase.ladder-extended');
    assert.equal(extended.length, 1);
    assert.equal(extended[0].data.perPhaseRungs, 2);
    assert.equal(extended[0].data.by, 'ladderExtendOnProgress');
    assert.match(String(extended[0].data.was), /1 of 1 rungs/);

    // Once per phase: the extra rung climbed, the count is spent again and the
    // grant is not repeated — the errand, not a third session.
    svc.syncRecoveredRun({ kind: 'fix', slug: 'alpha', phase: 2, runId: state.id }, { fixed: false, headline: '', detail: '' });
    const spent = await svc.maybeAutoRecover('alpha');
    assert.equal(spent.launched, false, spent.reason);
    assert.equal(journal().filter((j) => j.event === 'phase.ladder-extended').length, 1, 'never twice');
    assert.equal(sessions.length, 1);
  } finally { s.cleanup(); }
});

test('an errand whose only rung this console cannot drive names the switch — the flag, or the preference — instead of reading as if no rung existed', async () => {
  const { root, cleanup } = scratch();
  try {
    // Without --allow-writes the free deterministic rung is unavailable and
    // `nextRung` answers "no rung … is available on this console yet"; the
    // card used to carry that sentence and nothing a person could do about it.
    const svc = service(root, { allowWrites: false, allowAgent: false, allowRun: false });
    stubMint(svc, 'no');
    const run = verificationParkedRun(root);
    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false);
    const errand = loadRun(root, 'alpha', run.id, null)?.recoveries?.['1']?.errand;
    assert.ok(errand, result.reason);
    assert.match(errand!.how, /repair-artefacts\.sh alpha --apply/);
    assert.match(errand!.how, /--allow-writes/);
  } finally { cleanup(); }
});

test('ACC-8.12 (TRS-10/LFC-3): on a stopped run the healer offers the widen-rule card for the console\'s own denial — Allow strikes the rule for the plan and resumes the phase\'s own session; Deny settles the rung and the errand names the rule', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const sessions = stubSession(svc);
    const edits: Array<Record<string, unknown>> = [];
    (svc as never as Record<string, unknown>).editPolicy = (edit: Record<string, unknown>) => { edits.push(edit); return {}; };
    const state = haltedRun(s.root);
    // The session declared itself blocked — only "blocked" — and the console
    // had refused `git push` under a deny rule: the denial on the record is
    // what classifies `:permission` (LFC-3), not the prose.
    const record = phaseRecord(state, 2);
    record.status = 'parked';
    record.sessionId = 'sess-p2';
    record.declared = { status: 'blocked', reason: 'blocked — could not proceed', at: new Date().toISOString() };
    record.toolDenied = { tool: 'Bash', rule: 'Bash(git push:*)', command: 'git push origin pe/alpha', at: new Date().toISOString() };
    state.halt = { at: new Date().toISOString(), reason: 'phase 2 declared itself blocked', phase: 2, kind: 'phase-blocked' };
    saveRun(state);
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'phase-02-service.md'),
      '---\nplan: docs/plans/alpha.md\nphase: 2\ntitle: service\nstatus: blocked\n---\n# blocked\n\n## Outstanding / blockers\n\nblocked — could not proceed\n',
      'utf8',
    );

    const first = await svc.maybeAutoRecover('alpha');
    assert.equal(first.launched, true, first.reason);
    assert.equal(first.rung, 'widen-rule');
    assert.equal(first.vehicle, 'card');
    assert.equal(sessions.length, 0, 'nothing spent: the card is the rung');
    const card = svc.approvals.pending().find((a) => a.slug === 'alpha' && a.phase === 2);
    assert.ok(card, 'a standing card is up');
    assert.equal(card!.standing, true);
    assert.equal(card!.kind, 'tool');
    assert.equal(card!.suggestedRule, 'Bash(git push:*)');
    assert.match(card!.title, /widen `Bash\(git push:\*\)`/);
    assert.match(card!.detail, /strikes that ONE rule for this plan/);
    const climbed = loadRun(s.root, 'alpha', state.id, null)!.recoveries?.['2']?.rungs?.at(-1);
    assert.equal(climbed?.rung, 'widen-rule');
    assert.equal(climbed?.outcome, 'running');
    assert.equal(climbed?.cardId, card!.id);
    // The widen rung's ask is ONE permission item (control-tower phase 135):
    // the card is its Grant — the permanent plan strike, labelled as what it is.
    const items = svc.humanStepsNow().open().filter((step) => step.kind === 'permission' && step.slug === 'alpha');
    assert.equal(items.length, 1, 'one permission item');
    assert.equal(items[0]!.permission?.wall, 'deny');
    assert.equal(items[0]!.permission?.rule, 'Bash(git push:*)');
    assert.equal(items[0]!.permission?.command, 'git push origin pe/alpha');
    assert.equal(items[0]!.permission?.grant?.effect, 'strike');
    assert.equal((items[0]!.permission?.grant as { approvalId?: string } | undefined)?.approvalId, card!.id);
    assert.match(items[0]!.permission?.grant?.label ?? '', /revocable from Settings ▸ Permissions/, 'the widen card is the mechanism a grant answers (phase 149)');
    // A second pass while the card is up settles nothing and offers nothing more.
    const again = await svc.maybeAutoRecover('alpha');
    assert.equal(again.launched, false, again.reason);
    assert.equal(loadRun(s.root, 'alpha', state.id, null)!.recoveries?.['2']?.rungs?.at(-1)?.outcome, 'running', 'the rung stays open under its card');
    assert.equal(svc.approvals.pending().length, 1, 'one card, not two');
    // …and a loop ending elsewhere does not answer it for the person.
    svc.approvals.disarm(state.id);
    assert.equal(svc.approvals.pending().length, 1, 'a standing card survives disarm');

    // A person allows: the deny rule is struck for THIS plan, and the phase's
    // own session is resumed through the recover verb — no new boarding.
    assert.equal(svc.decideApproval(card!.id, 'allow', 'operator', undefined).ok, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The widen card's Allow is a GRANT since control-tower phase 149: the
    // engine strikes the rule for this plan with its row — never a policy
    // edit of the healer's own.
    assert.equal(edits.filter((edit) => (edit as { remove?: unknown }).remove).length, 0, 'no policy edit beside the engine');
    const [row] = svc.grantsNow().list();
    assert.ok(row, 'the Allow wrote a grant row');
    assert.deepEqual(
      { scope: row.scope, wall: row.wall, rule: row.rule, card: row.card, by: row.by, slug: row.slug, state: row.state },
      { scope: 'plan', wall: 'deny', rule: 'Bash(git push:*)', card: card!.id, by: 'operator', slug: 'alpha', state: 'live' },
    );
    // Lifting the push wall carves the never list into the same file, in the same row (phase 149).
    assert.deepEqual(
      row.changed.map((change) => `${change.kind}:${(change as { op?: string }).op}:${(change as { rule?: string }).rule}`),
      ['policy:strike:Bash(git push:*)', ...PUSH_DENY_CARVED.map((rule) => `policy:add:${rule}`)],
    );
    svc.grantsNow().revokeAll('test');
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].phase, 2);
    assert.equal(sessions[0].mode, 'resume');
    assert.match(String(sessions[0].opts.instruction), /`Bash\(git push:\*\)` was struck for this plan/);
    assert.match(String(sessions[0].opts.instruction), /Re-run `git push origin pe\/alpha`/);
    assert.equal(sessions[0].opts.by, 'operator');
    const journal = readFileSync(join(runDir(s.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string; data?: Record<string, unknown> });
    const decided = journal.find((e) => e.event === 'phase.widen-decided');
    assert.equal(decided?.data?.decision, 'allow');
    assert.equal(decided?.data?.rule, 'Bash(git push:*)');
    assert.ok(journal.some((e) => e.event === 'policy.edited' && (e.data?.removed as string[] | undefined)?.[0] === 'deny Bash(git push:*)'), 'the strike is on this run\'s journal too');
    assert.ok(journal.some((e) => e.event === 'phase.rung' && e.data?.vehicle === 'card'));
  } finally { s.cleanup(); }
});

test('ACC-8.12 (TRS-10): a denied widen card settles the rung failed, and the next pass writes the errand naming the rule and the command', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const sessions = stubSession(svc);
    const state = haltedRun(s.root);
    const record = phaseRecord(state, 2);
    record.status = 'parked';
    record.declared = { status: 'blocked', reason: 'blocked — could not proceed', at: new Date().toISOString() };
    record.toolDenied = { tool: 'Bash', rule: 'Bash(git push --force-with-lease=*)', command: 'git push --force-with-lease origin pe/alpha', at: new Date().toISOString() };
    state.halt = { at: new Date().toISOString(), reason: 'phase 2 declared itself blocked', phase: 2, kind: 'phase-blocked' };
    saveRun(state);
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'phase-02-service.md'),
      '---\nplan: docs/plans/alpha.md\nphase: 2\ntitle: service\nstatus: blocked\n---\n# blocked\n\n## Outstanding / blockers\n\nblocked — could not proceed\n',
      'utf8',
    );
    const offered = await svc.maybeAutoRecover('alpha');
    assert.equal(offered.rung, 'widen-rule');
    const card = svc.approvals.pending().find((a) => a.slug === 'alpha' && a.phase === 2)!;
    assert.equal(svc.decideApproval(card.id, 'deny', 'operator', 'do it by hand').ok, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(sessions.length, 0, 'a denial resumes nothing');
    const settled = loadRun(s.root, 'alpha', state.id, null)!.recoveries?.['2']?.rungs?.at(-1);
    assert.equal(settled?.outcome, 'failed');
    // The next pass: the one-rung table is spent, the errand names the rule and the command.
    const next = await svc.maybeAutoRecover('alpha');
    assert.equal(next.launched, false, next.reason);
    const errand = loadRun(s.root, 'alpha', state.id, null)!.recoveries?.['2']?.errand;
    assert.ok(errand, next.reason);
    assert.equal(errand!.situation, 'blocked-declared:permission');
    assert.match(errand!.need, /`Bash\(git push --force-with-lease=\*\)`/);
    assert.match(errand!.need, /`git push --force-with-lease origin pe\/alpha`/);
    assert.deepEqual(errand!.tried, ['widen-rule → failed'], 'what was already tried, so nobody repeats it by hand');
  } finally { s.cleanup(); }
});

test('a ladder whose only rung a PREFERENCE switched off names that preference on the errand', async () => {
  // `unblockAttempts` off makes `unblock-session` undrivable, so `nextRung`
  // answers "no rung … is available on this console yet" — a sentence that
  // reached the journal and never the person who could flip the switch.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    stubSession(svc);
    svc.prefs.unblockAttempts = false;
    const state = haltedRun(s.root);
    // A blocked handoff with a blocker no machine category fits.
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'phase-02-service.md'),
      '---\nplan: docs/plans/alpha.md\nphase: 2\ntitle: service\nstatus: blocked\n---\n# blocked\n\n'
        + '## Outstanding / blockers\n\nThe owner has to decide which of the two schemas the service keeps.\n',
      'utf8',
    );
    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false);
    assert.match(result.reason ?? '', /no rung for blocked-declared:unknown is available/);
    const errand = loadRun(s.root, 'alpha', state.id)?.recoveries?.['2']?.errand;
    assert.ok(errand, result.reason);
    assert.equal(errand!.situation, 'blocked-declared:unknown');
    assert.match(errand!.how, /Unblock attempts are off in Settings ▸ Automation/);
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * A QA-pending phase whose own session is gone gets a FRESH review
 * ------------------------------------------------------------------ */

function stubQaRecover(svc: ReturnType<typeof service>): Array<{ phase: number; opts: Record<string, unknown> }> {
  const calls: Array<{ phase: number; opts: Record<string, unknown> }> = [];
  (svc as never as Record<string, unknown>).qaRecover =
    async (_slug: string, phase: number, opts: Record<string, unknown> = {}) => {
      calls.push({ phase, opts });
      return null;
    };
  return calls;
}

test('a qa-pending phase whose own session is gone is reviewed by a fresh session, through the QA loop', async () => {
  // Measured (run 65958e6e, phase 7): the only rung `qa-pending` had resumed a
  // session the CLI could not find, and the errand that followed told the
  // operator to run QA from the phase page — a review the console can board
  // itself from the boot prompt, which is exactly what `qa-rerun` does when
  // no session exists.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const calls = stubQaRecover(svc);
    const state = qaPendingRun(s.root);
    const at = new Date().toISOString();
    state.phases['1'].sessionId = 'sess-p1';
    state.phases['1'].sessionGone = { sessionId: 'sess-p1', at, reason: 'the CLI holds no conversation under that id here' };
    state.recoveries = {
      1: {
        attempts: 1, lastAt: at,
        rungs: [{
          situation: 'qa-pending', rung: 'resume-own-session', at, outcome: 'failed',
          params: { mode: 'qa-verdict' }, note: 'session sess-p1 cannot be resumed under this account',
        }],
      },
    };
    saveRun(state);

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, true, JSON.stringify(result));
    assert.equal(result.rung, 'fix-agent');
    assert.equal(result.vehicle, 'qa-rerun');
    assert.equal(calls.length, 1, 'the healer drives the review through the QA recovery loop');
    assert.equal(calls[0].phase, 1);
    assert.equal(calls[0].opts.verb, 'qa-rerun');
    assert.equal(calls[0].opts.strategy, 'fresh');
    assert.equal(calls[0].opts.qaMaxRounds, 1);
    assert.equal(calls[0].opts.by, 'auto-recovery');
    const rungs = loadRun(s.root, 'alpha', state.id)!.recoveries?.['1']?.rungs ?? [];
    assert.equal(rungs.at(-1)?.rung, 'fix-agent');
    assert.equal(rungs.at(-1)?.params?.mode, 'qa-review');
  } finally { s.cleanup(); }
});

test('a gone session skips the own-session rung outright — the fresh review is the first thing tried', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const calls = stubQaRecover(svc);
    const state = qaPendingRun(s.root);
    state.phases['1'].sessionId = 'sess-p1';
    state.phases['1'].sessionGone = { sessionId: 'sess-p1', at: new Date().toISOString(), reason: 'its transcript is not under the account this run pays with' };
    saveRun(state);

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, true, JSON.stringify(result));
    assert.equal(result.rung, 'fix-agent');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.strategy, 'fresh');
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * #570 — a phase's own QA, and a row nobody filled
 * ------------------------------------------------------------------ */

/**
 * #570's plan: the PLAN's gate is off, and phase 1 carries its own
 * `- **QA:** on` — so phase 1's row alone holds phase 2.
 */
const OWN_QA_PLAN = PLAN
  .replace('## Phases\n', '## Session budget\n\n**QA gate:** off\n\n## Phases\n')
  .replace('### Phase 1 — schema\n- **Size:** S\n', '### Phase 1 — schema\n- **Size:** S\n- **QA:** on\n');

/**
 * The 2026-12-05 shape (run 7c054811a6c7): the watchdog checkpointed phase 1
 * after its handoff read complete, its reviewer died with it, and the record
 * closed `done` with the row reading `row` (`null`: no row at all). The run
 * parked over the dependent the owed review holds.
 */
function reviewOwedRun(root: string, row: string | null): RunState {
  assert.notEqual(OWN_QA_PLAN, PLAN, 'the fixture edits the plan it means to');
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), OWN_QA_PLAN, 'utf8');
  mkdirSync(join(root, 'docs', 'handoffs', 'alpha'), { recursive: true });
  writeFileSync(
    join(root, 'docs', 'handoffs', 'alpha', 'phase-01-schema.md'),
    '---\nplan: docs/plans/alpha.md\nphase: 1\ntitle: schema\nstatus: complete\n---\n# done\n',
    'utf8',
  );
  writeFileSync(
    join(root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
    `# QA\n\n## QA status\n\n| Phase | Result | Report |\n|--:|--|--|\n${row == null ? '' : `| 1 | ${row} | - |\n`}`,
    'utf8',
  );
  const state = newRun({ slug: 'alpha', root, autoRecover: true });
  state.status = 'parked';
  state.stoppedBy = 'system';
  const record = phaseRecord(state, 1);
  record.status = 'done';
  record.sessionId = 'sess-p1';
  record.note = 'closed while checkpointed — the board reads done; not verified by this run';
  state.halt = {
    at: new Date().toISOString(),
    reason: `nothing left to run on its own — phase 1 is done but its QA verdict is ${row ?? 'none'}, which holds phase 2.`,
    phase: 1,
    kind: 'plan-deadlocked',
  };
  saveRun(state);
  return state;
}

test('#570: a phase whose own QA gates, done with no verdict (`-`, no row, `pending`), is climbed by the healer — never "Superseded — nothing to climb"', async () => {
  for (const row of ['-', null, 'pending']) {
    const label = `row ${row ?? '(none)'}`;
    const s = scratch();
    try {
      const state = reviewOwedRun(s.root, row);
      const svc = service(s.root);
      stubMint(svc);
      stubQaRecover(svc);
      // The premise, from the engine: the plan does not gate, phase 1 does,
      // and its owed review holds the dependent.
      assert.notEqual((await svc.qaMode('alpha')).mode, 'on', `${label}: the plan's own gate is off`);
      assert.equal((await svc.qaMode('alpha', 1)).mode, 'on', `${label}: phase 1 gates by its own directive`);
      assert.equal(await svc.qaVerdict('alpha', 1), row ?? 'none', `${label}: the engine answers the row's word`);
      assert.equal((await svc.board('alpha')).states[2], 'waiting', `${label}: the owed review holds phase 2`);

      const result = await svc.maybeAutoRecover('alpha');
      assert.equal(result.launched, true, `${label}: ${JSON.stringify(result)}`);
      assert.doesNotMatch(String(result.reason ?? ''), /Superseded|nothing to climb/i, label);
      assert.match(String(result.situation ?? ''), /^qa-pending/, `${label}: the anchor is the owed review`);
      const rungs = loadRun(s.root, 'alpha', state.id, null)!.recoveries?.['1']?.rungs ?? [];
      assert.equal(rungs[0]?.situation?.split(':')[0], 'qa-pending', `${label}: the first rung climbed is the review's`);
    } finally { s.cleanup(); }
  }
});

test('#570: the open-rung sweep never settles a review rung `fixed` on a `-` row, nor clears its errand as answered', async () => {
  // The sweep's `met` read any word but `pending`/`none` as a verdict, so the
  // review rung that came back with the row still `-` settled `fixed` — and
  // a standing qa-pending errand dissolved as "answered".
  const s = scratch();
  try {
    const state = reviewOwedRun(s.root, '-');
    const at = new Date().toISOString();
    state.recoveries = {
      1: {
        attempts: 1, lastAt: at,
        rungs: [{ situation: 'qa-pending', rung: 'resume-own-session', at, outcome: 'running', params: { mode: 'qa-verdict' }, turns: 12 }],
      },
    };
    saveRun(state);
    const svc = service(s.root);
    stubMint(svc);
    stubQaRecover(svc);

    await svc.maybeAutoRecover('alpha');
    const rung = loadRun(s.root, 'alpha', state.id, null)!.recoveries?.['1']?.rungs?.[0];
    assert.equal(rung?.outcome, 'failed', 'the review ran and recorded no verdict — never `fixed`');
    assert.match(rung?.note ?? '', /still -/, 'the note quotes the row');
  } finally { s.cleanup(); }

  const t = scratch();
  try {
    const state = reviewOwedRun(t.root, '-');
    const at = new Date().toISOString();
    state.recoveries = {
      1: {
        attempts: 2, lastAt: at,
        rungs: [{ situation: 'qa-pending', rung: 'resume-own-session', at, outcome: 'failed', params: { mode: 'qa-verdict' }, turns: 8 }],
        errand: {
          phase: 1, situation: 'qa-pending', tried: ['resume-own-session (qa-verdict) → failed'],
          need: 'A QA verdict for this phase — the plan gates on QA and none is recorded.',
          how: 'Run QA from the phase page.', at,
        },
      },
    };
    saveRun(state);
    const svc = service(t.root);
    stubMint(svc);
    stubQaRecover(svc);

    const result = await svc.maybeAutoRecover('alpha');
    // The sweep reads the row before anything climbs: a `-` answers nothing,
    // so no `phase.errand-cleared` is written on it. (The ladder then takes
    // the ask back by climbing its next rung — a fresh review — which is the
    // ladder's to do, not the verdict's.)
    const journal = readFileSync(join(runDir(t.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string; data?: Record<string, unknown> });
    assert.deepEqual(journal.filter((e) => e.event === 'phase.errand-cleared').map((e) => e.data), [],
      'a `-` row answers nothing — neither the sweep nor the reconcile clears the qa-pending ask on it');
    assert.equal(result.launched, true, JSON.stringify(result));
    assert.equal(result.rung, 'fix-agent', 'the owed review is the next rung');
  } finally { t.cleanup(); }
});

test('#570: the diagnosis panel\'s QA proof reads the phase\'s own regime, not the plan\'s', async () => {
  const s = scratch();
  try {
    reviewOwedRun(s.root, '-');
    const svc = service(s.root);
    const diagnosis = await svc.phaseDiagnosis('alpha', 1);
    assert.equal(diagnosis?.proof?.qa, 'pending', 'phase 1 gates on its own QA and its review is owed');
    const qaWhy = (diagnosis?.proof?.why ?? []).find((w) => w.startsWith('qa:')) ?? '';
    assert.match(qaWhy, /^qa: on\b/, `the proof names phase 1's regime, not the plan's: ${qaWhy}`);
  } finally { s.cleanup(); }
});

test('#570: the reconcile retires no QA ask on a done phase — the phase reading done is not its answer', async () => {
  // `retireSettledErrands` (#43) retired every errand of a phase that reads
  // `done`. A QA ask is about a done phase by nature, so it vanished from
  // Your turn the first time the board was reconciled, and the run parked over
  // an owed review with nobody asked. Its answer is a verdict, read by the
  // healer's sweep; a skipped phase is still owed nothing.
  const { retireSettledErrands } = await import('../server/runner/state.ts');
  const s = scratch();
  try {
    const state = reviewOwedRun(s.root, '-');
    const at = new Date().toISOString();
    const errand = (phase: number, situation: string) => ({ phase, situation, tried: [], need: 'n', how: 'h', at });
    phaseRecord(state, 2).status = 'done';
    phaseRecord(state, 3).status = 'skipped';
    state.recoveries = {
      1: { attempts: 2, lastAt: at, errand: errand(1, 'qa-pending') },
      2: { attempts: 2, lastAt: at, errand: errand(2, 'verify-red') },
      3: { attempts: 2, lastAt: at, errand: errand(3, 'qa-failed') },
    };
    const cleared: Array<Record<string, unknown>> = [];
    const retired = retireSettledErrands(state, (_event: string, data: Record<string, unknown>, phase?: number) => { cleared.push({ ...data, phase }); });
    assert.deepEqual(retired, [2, 3], 'the done phase\'s verify ask and the skipped phase\'s go; the review owed stays');
    assert.equal(state.recoveries?.['1']?.errand?.situation, 'qa-pending');
    assert.deepEqual(cleared.map((c) => [c.phase, c.reason]), [[2, 'done'], [3, 'skipped']]);
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * The record follows the ledger
 * ------------------------------------------------------------------ */

test('the sweep refreshes the record from the ledger: a later pass lands its round and drops the stale situation', async () => {
  // Measured (run 3cd7abf5, phase 8): the ledger held round 1 fail and round 2
  // pass; the record still said `qa: [{round 1, fail}]` and `situation:
  // qa-failed` from an hour earlier, although the healer had cleared the
  // errand on that very verdict. The merge lived only in `climb()`.
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = qaWedgedRun(s.root);
    const at = new Date().toISOString();
    state.phases['1'].qa = [{ round: 1, verdict: 'fail', reportPath: 'reports/phase-01-qa.md', at }];
    state.phases['1'].situation = { key: 'qa-failed', at, why: ['the board reads done', 'QA is on and the recorded verdict is fail'] };
    state.recoveries = {
      1: {
        attempts: 1, lastAt: at,
        rungs: [{ situation: 'qa-failed', rung: 'resume-own-session', at, outcome: 'running', params: { mode: 'qa-fix' }, turns: 40 }],
        errand: { phase: 1, situation: 'qa-failed', tried: [], need: 'A QA verdict', how: 'fix it', at },
      },
    };
    saveRun(state);
    // The resumed session fixed it and recorded round 2: a pass, in the ledger.
    writeFileSync(
      join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
      '# QA\n\n## QA status\n\n| Phase | Result | Report | Round |\n|--:|--|--|--:|\n| 1 | pass | reports/phase-01-qa-round2.md | 2 |\n\n'
      + '## QA rounds\n\n| Phase | Round | Result | Report | Recorded |\n|--:|--:|--|--|--|\n'
      + '| 1 | 1 | fail | reports/phase-01-qa.md | 2026-09-05 |\n| 1 | 2 | pass | reports/phase-01-qa-round2.md | 2026-09-05 |\n',
      'utf8',
    );

    await svc.maybeAutoRecover('alpha');
    const after = loadRun(s.root, 'alpha', state.id)!;
    const record = after.phases['1'];
    assert.deepEqual(record.qa?.map((r) => [r.round, r.verdict]), [[1, 'fail'], [2, 'pass']], 'both rounds, in order, from the file');
    assert.equal(record.qa?.[1]?.reportPath, 'reports/phase-01-qa-round2.md');
    assert.equal(record.situation, undefined, 'a situation the verdict has answered is not left standing');
    assert.equal(after.recoveries?.['1']?.errand, undefined, 'and the errand dissolved with it');
    assert.equal(after.recoveries?.['1']?.rungs?.[0]?.outcome, 'fixed');
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * RCV-9 — who classified, once per evidence, one shell-out per repository
 * ------------------------------------------------------------------ */

const THREE_ROOTS = `---
slug: beta
created: 2026-09-14
status: active
phases: 3
---

# beta

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | one | — | 2, 3 | app | it works |
| 2 | two | — | 1, 3 | app | it works |
| 3 | three | — | 1, 2 | app | it works |

## Phases

### Phase 1 — one
- **Size:** S

### Phase 2 — two
- **Size:** S

### Phase 3 — three
- **Size:** S
`;

/**
 * A halted run of `beta` with three open records, every one a person's — a
 * declared `needs-human` park. Three candidates for one heal pass, none of
 * which the ladder may climb: the pass classifies all three, refuses all
 * three, launches nothing and changes nothing, so a second pass reads the
 * SAME evidence — which is the case the re-journal rule is about.
 */
function threeCandidates(root: string): RunState {
  const state = newRun({ slug: 'beta', root, autoRecover: true });
  state.status = 'halted';
  state.activePhase = 1;
  state.halt = { at: new Date().toISOString(), reason: 'phase 1 asked for a person', phase: 1, kind: 'needs-human' };
  state.finishedReason = state.halt.reason;
  for (const phase of [1, 2, 3]) {
    const record = phaseRecord(state, phase);
    record.status = 'parked';
    record.note = `phase ${phase} asked for a person`;
    record.declared = { status: 'needs-human', reason: 'a person must look', at: new Date().toISOString() };
  }
  saveRun(state);
  return state;
}

function journalOf(root: string, slug: string, runId: string): Array<{ event: string; phase?: number; data: Record<string, unknown> }> {
  const file = join(runDir(root, slug), `run-${runId}.jsonl`);
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string; phase?: number; data: Record<string, unknown> });
}

test('RCV-9: a heal pass signs every phase.situation, a second pass over the same evidence writes none, and one pass asks git once per repository', async () => {
  const { root, cleanup } = scratch();
  try {
    // The plan is on disk BEFORE the console opens the root — the store reads once.
    writeFileSync(join(root, 'docs', 'plans', 'beta.md'), THREE_ROOTS, 'utf8');
    const svc = service(root);
    stubMint(svc);
    stubSession(svc);
    // Count the shell-outs the evidence builder makes, through the seam the
    // builder already has (`EvidenceDeps.git`), answering "clean tree".
    const gitCalls: string[] = [];
    const real = (svc as never as { evidenceDeps: (slug: string) => Record<string, unknown> }).evidenceDeps.bind(svc);
    (svc as never as Record<string, unknown>).evidenceDeps = (slug: string) => ({
      ...real(slug),
      git: async (args: string[]) => { gitCalls.push(args.join(' ')); return ''; },
    });
    const state = threeCandidates(root);

    const first = await svc.maybeAutoRecover('beta', { trigger: 'timer' });
    assert.equal(first.launched, false, 'three declared parks: nothing to climb');
    const situations = journalOf(root, 'beta', state.id).filter((l) => l.event === 'phase.situation');
    assert.deepEqual(situations.map((l) => l.phase).sort(), [1, 2, 3], 'one situation line per candidate');
    for (const line of situations) {
      assert.equal(line.data.by, 'heal', `phase ${line.phase}: signed by the healer`);
      assert.equal(line.data.trigger, 'timer', 'and with the trigger that woke the pass');
      assert.equal(typeof line.data.fingerprint, 'string');
    }
    // One `git status` for the one scope directory, not one per candidate.
    const statuses = gitCalls.filter((c) => c.includes('status --porcelain'));
    assert.equal(statuses.length, 1, `git status once per repository per pass (${gitCalls.join(' | ')})`);
    // The record carries what the journal said, so the next pass can compare.
    const disk = loadRun(root, 'beta', state.id, null)!;
    for (const phase of [1, 2, 3]) {
      assert.equal(disk.phases[String(phase)].situation?.by, 'heal');
      assert.equal(typeof disk.phases[String(phase)].situation?.fingerprint, 'string');
    }

    // The same evidence again: no new situation line for any of the three.
    gitCalls.length = 0;
    await svc.maybeAutoRecover('beta', { trigger: 'timer' });
    const after = journalOf(root, 'beta', state.id).filter((l) => l.event === 'phase.situation');
    assert.equal(after.length, situations.length, 'an unchanged situation is not re-journalled');
    // Since control-tower phase 51 (#84) the second pass reads nothing at all:
    // three standing needs-human declarations whose asks stand, and nothing
    // any of them names has moved — so none is classified, and git is not asked.
    assert.equal(gitCalls.filter((c) => c.includes('status --porcelain')).length, 0, 'and the second pass re-reads no standing declaration');
  } finally { cleanup(); }
});

test('RCV-9: the rung the healer climbs is signed with the classifier and the trigger', async () => {
  const { root, cleanup } = scratch();
  try {
    const svc = service(root);
    stubMint(svc);
    stubSession(svc);
    const run = haltedRun(root);
    const out = await svc.maybeAutoRecover('alpha', { trigger: 'halt' });
    assert.equal(out.launched, true, out.reason);
    const lines = journalOf(root, 'alpha', run.id);
    const situation = lines.filter((l) => l.event === 'phase.situation');
    const rung = lines.filter((l) => l.event === 'phase.rung');
    assert.equal(situation.length, 1);
    assert.equal(situation[0].data.by, 'heal');
    assert.equal(rung.length, 1, 'one rung climbed');
    assert.equal(rung[0].data.by, 'heal', 'phase.rung carries the classifier');
    assert.equal(rung[0].data.trigger, 'halt', 'and the trigger that woke the pass');
  } finally { cleanup(); }
});

/* ------------------------------------------------------------------ *
 * zero-touch-console phase 10: ladder drivability, settlement and the errand's voice
 * ------------------------------------------------------------------ */

function stubStart(svc: ReturnType<typeof service>): Array<Record<string, unknown>> {
  const starts: Array<Record<string, unknown>> = [];
  (svc as never as Record<string, unknown>).startRun = async (_slug: string, opts: Record<string, unknown>) => {
    starts.push(opts);
    return null;
  };
  return starts;
}

/** A run halted on its budget, phase 2 the open record it stopped over. */
function budgetHaltedRun(root: string, over: Partial<RunState> = {}): RunState {
  return haltedRun(root, {
    runBudgetUsd: 20, spentUsd: 20,
    halt: { at: new Date().toISOString(), reason: 'the run budget of $20 is spent', kind: 'budget' },
    finishedReason: 'the run budget of $20 is spent',
    ...over,
  });
}

test('LFC-2: a budget wall with an UNTRIED raise is climbed — the healer raises once and relaunches; a raise already spent ends in an errand naming why, never a deferral', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const starts = stubStart(svc);
    svc.prefs.budgetAutoRaisePct = 25;
    const run = budgetHaltedRun(s.root);
    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, true, result.reason);
    assert.equal(result.rung, 'raise-budget');
    assert.equal(result.vehicle, 'raise-budget');
    const after = loadRun(s.root, 'alpha', run.id, null)!;
    assert.equal(after.runBudgetUsd, 25, '$20 raised by 25 %');
    assert.deepEqual({ from: after.budgetRaise?.from, to: after.budgetRaise?.to, pct: after.budgetRaise?.pct }, { from: 20, to: 25, pct: 25 });
    assert.equal(after.halt, null, 'the budget halt dissolves with the raise');
    assert.equal(after.recoveries?.['2']?.rungs?.at(-1)?.rung, 'raise-budget');
    const events = journalOf(s.root, 'alpha', run.id);
    assert.ok(events.some((e) => e.event === 'phase.rung' && e.data.rung === 'raise-budget' && e.data.vehicle === 'raise-budget'));
    const raised = events.find((e) => e.event === 'run.budget-raised')!;
    assert.deepEqual({ from: raised.data.from, to: raised.data.to, rung: raised.data.rung }, { from: 20, to: 25, rung: 'raise-budget' });
    assert.equal(starts.length, 1, 'the run relaunches under its raised budget');
    assert.equal(starts[0].resumeRunId, run.id);
    assert.ok(!events.some((e) => e.event === 'phase.ladder-deferred'));

    // Already raised once and spent again (the runner's inline try): the rung
    // is refused with the reason, the table is exhausted, and the errand
    // names the vehicle and why — the shape LFC-2 was written for.
    const spent = budgetHaltedRun(s.root, {
      runBudgetUsd: 25, spentUsd: 25,
      budgetRaise: { from: 20, to: 25, pct: 25, at: new Date().toISOString() },
    });
    const again = await svc.maybeAutoRecover('alpha');
    assert.equal(again.launched, false);
    assert.match(again.reason ?? '', /no rung for resource-wall:budget is available on this console yet/);
    const errand = loadRun(s.root, 'alpha', spent.id, null)?.recoveries?.['2']?.errand;
    assert.ok(errand, again.reason);
    assert.equal(errand!.situation, 'resource-wall:budget');
    assert.match(errand!.how, /\*\*Raise the budget once\*\* \(raise-budget, console\): the budget was already raised once, \$20 → \$25 \(25%\)/);
    const events2 = journalOf(s.root, 'alpha', spent.id);
    assert.ok(events2.some((e) => e.event === 'phase.errand' && e.phase === 2));
    assert.ok(!events2.some((e) => e.event === 'phase.ladder-deferred'), 'an undrivable table escalates, never defers');
    assert.equal(starts.length, 1, 'nothing relaunched the second time');
  } finally { s.cleanup(); }
});

test('RCV-6: a history over perPhaseUsd writes a journalled dollar-cap refusal beside the errand, once', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    stubSession(svc);
    const at = new Date(Date.now() - 60_000).toISOString();
    const run = haltedRun(s.root, {
      recoveries: {
        '2': {
          attempts: 1, lastAt: at,
          rungs: [{ situation: 'verify-red', rung: 'resume-own-session', params: { mode: 'fix-verification' }, at, outcome: 'failed', costUsd: 100 }],
        },
      },
    });
    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false);
    assert.match(result.reason ?? '', /phase's ladder budget is spent \(\$100\.00 of \$100\)/);
    const events = journalOf(s.root, 'alpha', run.id);
    const refused = events.filter((e) => e.event === 'phase.ladder-refused');
    assert.equal(refused.length, 1);
    assert.deepEqual(
      { phase: refused[0].phase, cap: refused[0].data.cap, spent: refused[0].data.spent, limit: refused[0].data.limit, situation: refused[0].data.situation, by: refused[0].data.by },
      { phase: 2, cap: 'phase-usd', spent: 100, limit: 100, situation: 'verify-red', by: 'heal' },
    );
    assert.ok(events.some((e) => e.event === 'phase.errand' && e.phase === 2));
    // A second sweep over the same standing errand writes no second line.
    await svc.maybeAutoRecover('alpha');
    assert.equal(journalOf(s.root, 'alpha', run.id).filter((e) => e.event === 'phase.ladder-refused').length, 1);
  } finally { s.cleanup(); }
});

test('RCV-6: the settlement sweep journals each rung with its situation and its OWN cost — two consecutive rungs never share a total', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    stubSession(svc);
    const t0 = new Date(Date.now() - 120_000).toISOString();
    const t1 = new Date(Date.now() - 60_000).toISOString();
    // Phase 2 reads done on the record (the sweep's `fixed` arm) with two open
    // rungs behind it, each charged its own attempt.
    const run = haltedRun(s.root, {
      recoveries: {
        '2': {
          attempts: 2, lastAt: t1,
          rungs: [
            { situation: 'verify-red', rung: 'resume-own-session', params: { mode: 'fix-verification' }, at: t0, outcome: 'running', costUsd: 4 },
            { situation: 'verify-red', rung: 'fix-agent', params: { escalate: 'model' }, at: t1, outcome: 'running', costUsd: 9 },
          ],
        },
      },
    });
    run.phases['2'].status = 'done';
    // …and the attempt each was charged for began after it opened (the
    // evidence a settlement reads first since steady-console phase 3, #553).
    run.phases['2'].attemptStartedAt = new Date(Date.now() - 30_000).toISOString();
    saveRun(run);
    await svc.maybeAutoRecover('alpha');
    const settled = journalOf(s.root, 'alpha', run.id).filter((e) => e.event === 'phase.rung-settled');
    assert.equal(settled.length, 1, 'the sweep settles the NEWEST open rung per pass');
    assert.deepEqual(
      { rung: settled[0].data.rung, situation: settled[0].data.situation, params: settled[0].data.params, costUsd: settled[0].data.costUsd, outcome: settled[0].data.outcome },
      { rung: 'fix-agent', situation: 'verify-red', params: { escalate: 'model' }, costUsd: 9, outcome: 'fixed' },
    );
    await svc.maybeAutoRecover('alpha');
    const both = journalOf(s.root, 'alpha', run.id).filter((e) => e.event === 'phase.rung-settled');
    assert.equal(both.length, 2);
    assert.equal(both[1].data.rung, 'resume-own-session');
    assert.equal(both[1].data.costUsd, 4, 'the older rung keeps the cost its own attempt booked');
    for (const line of both) {
      assert.equal(typeof line.data.costUsd, 'number');
      assert.equal(typeof line.data.situation, 'string');
    }
  } finally { s.cleanup(); }
});

test('RCV-10: mcp-unavailable driven end to end — the wait rung is accounted while the clock runs, and the flip settles it and continues', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const starts = stubStart(svc);
    const parkedAt = new Date().toISOString();
    const run = haltedRun(s.root, {
      status: 'parked',
      halt: { at: parkedAt, reason: 'phase 2 is parked: MCP server gh would not connect', phase: 2, kind: 'mcp-preflight' },
    });
    const record = run.phases['2'];
    record.status = 'parked';
    record.note = 'parked: MCP policy is require and gh would not connect';
    record.mcpPark = { at: parkedAt, degraded: [{ id: 'gh', reason: 'needs-auth' }] } as never;
    saveRun(run);

    const first = await svc.maybeAutoRecover('alpha');
    assert.equal(first.launched, false);
    assert.match(first.reason ?? '', /parked on an MCP server — it continues without it at/);
    let state = loadRun(s.root, 'alpha', run.id, null)!;
    assert.deepEqual(state.recoveries?.['2']?.rungs?.map((r) => `${r.rung}:${r.outcome}`), ['wait-heal:running'], 'the wait rung is climbed once, by the timer');
    const events = journalOf(s.root, 'alpha', run.id);
    const rung = events.find((e) => e.event === 'phase.rung' && e.data.rung === 'wait-heal')!;
    assert.equal(rung.data.vehicle, 'timer');
    assert.equal(rung.data.by, 'heal');
    assert.ok(typeof rung.data.until === 'string');
    // A second pass while the clock runs accounts nothing more.
    await svc.maybeAutoRecover('alpha');
    assert.equal(journalOf(s.root, 'alpha', run.id).filter((e) => e.event === 'phase.rung').length, 1);

    // The clock runs out: the next rung continues without the server.
    state = loadRun(s.root, 'alpha', run.id, null)!;
    state.phases['2'].mcpPark!.at = new Date(Date.now() - 31 * 60_000).toISOString();
    saveRun(state);
    const second = await svc.maybeAutoRecover('alpha');
    assert.equal(second.launched, true, second.reason);
    assert.equal(second.rung, 'mcp-continue');
    await new Promise((resolve) => setTimeout(resolve, 50));
    state = loadRun(s.root, 'alpha', run.id, null)!;
    assert.deepEqual(state.recoveries?.['2']?.rungs?.map((r) => `${r.rung}:${r.outcome}`), ['wait-heal:failed', 'mcp-continue:running']);
    assert.equal(state.phases['2'].status, 'pending');
    assert.equal(state.phases['2'].boardingHint?.rung, 'mcp-continue');
    const settled = journalOf(s.root, 'alpha', run.id).find((e) => e.event === 'phase.rung-settled' && e.data.rung === 'wait-heal')!;
    assert.ok(settled, 'the flip settles the wait rung in place');
    assert.deepEqual({ outcome: settled.data.outcome, situation: settled.data.situation, costUsd: settled.data.costUsd }, { outcome: 'failed', situation: 'mcp-unavailable', costUsd: 0 });
    assert.ok(starts.length >= 1, 'the run relaunches to board the phase without gh');
  } finally { s.cleanup(); }
});

test('RCV-10/ACC-3.2 (N-1): a retired credential with a spare account in headroom — the healer stands down on the credential-refused halt: nothing moves, nothing starts, the wall\'s errand is the one ask', async () => {
  const s = scratch();
  const svc = service(s.root);
  let spare: { id: string } | null = null;
  try {
    stubMint(svc);
    const starts = stubStart(svc);
    const at = new Date().toISOString();
    const said = 'Your organization has disabled Claude subscription access for Claude Code';
    // The run and its handoff BEFORE the accounts move: registering an account
    // wakes the console, which reads (and caches) the board — a handoff written
    // after that read is invisible until the docs watcher's debounce.
    const run = haltedRun(s.root, {
      halt: { at, reason: 'organization policy blocks this credential (account: default)', phase: 2, kind: 'credential-refused' },
    });
    const record = run.phases['2'];
    record.status = 'parked';
    record.said = said;
    record.cause = { kind: 'credential-refused', class: 'org-policy', reason: 'organization policy blocks this credential', at } as never;
    saveRun(run);
    spare = await svc.accounts.addToken('spare', 'token-spare-cccccccccccccccc');
    // The spare's secret is a file in this file's sandbox — no keychain was asked (#200).
    assert.equal(readFileSync(join(ACCOUNTS_DIR, spare.id, 'token'), 'utf8').trim(), 'token-spare-cccccccccccccccc');
    svc.accounts.retire('default', undefined, 'organization policy blocks this credential', 'classifier', 'org-policy');

    // Steady-console phase 5 (N-1): a credential-refused halt is a person's
    // press unless its LOGIN lapsed and works again (KA-5/ID-3). An
    // organisation-policy refusal is not a lapse, so the healer neither
    // classifies nor climbs — the switch to the spare is the person's choice,
    // made from the wall's errand (ACC-3.2 used to move the run by itself).
    const first = await svc.maybeAutoRecover('alpha');
    assert.equal(first.launched, false);
    assert.match(first.reason ?? '', /credential-refused halt is lifted by a person's press/);
    const again = await svc.maybeAutoRecover('alpha');
    assert.equal(again.launched, false);
    const after = loadRun(s.root, 'alpha', run.id, null)!;
    assert.equal(after.accountId ?? 'default', 'default', 'the run did not move by itself');
    assert.equal(after.status, 'halted');
    assert.equal(after.halt?.kind, 'credential-refused');
    assert.equal(after.halt?.at, at, 'the halt stands as the person left it');
    assert.equal(after.recoveries?.['2']?.rungs?.length ?? 0, 0, 'no rung was climbed');
    const events = journalOf(s.root, 'alpha', run.id);
    assert.equal(events.filter((e) => e.event === 'run.account-switched').length, 0);
    assert.equal(events.filter((e) => e.event === 'phase.situation').length, 0, 'the healer did not classify');
    const refused = events.filter((e) => e.event === 'run.heal-refused');
    assert.equal(refused.length, 1, 'one heal-refused per halt, however many passes');
    assert.deepEqual({ kind: refused[0].data.kind, why: refused[0].data.why, haltAt: refused[0].data.haltAt },
      { kind: 'credential-refused', why: 'press-only', haltAt: at });
    assert.equal(starts.length, 0);
  } finally {
    svc.accounts.clearRetired('default');
    if (spare) await svc.accounts.remove(spare.id);
    s.cleanup();
  }
});

test('RCV-10: a declared blocker on the outside world with no ref parks on the ladder\'s clock — the phase waits, the resume is armed, its own session re-checks', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const run = haltedRun(s.root, {
      halt: { at: new Date().toISOString(), reason: 'phase 2 declared itself blocked: the deploy window opens tonight', phase: 2, kind: 'phase-blocked' },
    });
    const record = run.phases['2'];
    record.status = 'failed';
    record.sessionId = 'sess-external';
    record.note = 'the deploy window opens tonight';
    // A `--needs external` declaration with no `--watch` ref: the console
    // stands nothing down (no ref to watch), so the ladder climbs.
    record.declared = { status: 'blocked', reason: 'the deploy window opens tonight', watch: [], needs: 'external', requested: new Date().toISOString(), by: 'session' } as never;
    saveRun(run);
    const before = Date.now();
    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, true, result.reason);
    assert.equal(result.situation, 'blocked-declared:external');
    assert.equal(result.rung, 'timed-park', 'no ref, so poll-park is refused and the timed park is the first drivable rung');
    assert.equal(result.vehicle, 'timed-park');
    const after = loadRun(s.root, 'alpha', run.id, null)!;
    const rec = after.phases['2'];
    assert.equal(rec.status, 'waiting');
    const until = Date.parse(rec.parkedUntil ?? '');
    assert.ok(until >= before + 29 * 60_000 && until <= before + 31 * 60_000, `parked for the ladder's window: ${rec.parkedUntil}`);
    assert.equal(rec.boardingHint?.rung, 'timed-park');
    assert.equal(rec.boardingHint?.brief, 'continue');
    assert.equal(rec.boardingHint?.sessionId, 'sess-external');
    assert.match(rec.boardingHint?.instruction ?? '', /Re-check that blocker now/);
    assert.equal(rec.waitHistory?.at(-1)?.by, 'ladder');
    // `waiting` as written; a run nobody drives reads `paused` off the read
    // path (`reconcileRun`, the clock intact) — both mean "resume me at the clock".
    assert.ok(after.status === 'waiting' || after.status === 'paused', after.status);
    assert.equal(after.waitUntil, rec.parkedUntil);
    assert.equal(after.stoppedBy, 'system');
    const events = journalOf(s.root, 'alpha', run.id);
    const waiting = events.find((e) => e.event === 'phase.waiting')!;
    assert.deepEqual({ by: waiting.data.by, rung: waiting.data.rung, wait: waiting.data.wait }, { by: 'ladder', rung: 'timed-park', wait: 'external' });
    assert.ok(events.some((e) => e.event === 'phase.rung' && e.data.rung === 'timed-park' && e.data.vehicle === 'timed-park'));
  } finally { s.cleanup(); }
});


test('RCV-10 (N-36): the timed park never clears a halt only a person lifts — the run stays down, its phase waits on the ladder\'s clock', async () => {
  for (const shape of ['spent streak under a phase-blocked halt', 'failure-streak halt on a parked run'] as const) {
    const s = scratch();
    try {
      const svc = service(s.root);
      stubMint(svc);
      const spent = shape === 'spent streak under a phase-blocked halt';
      const run = haltedRun(s.root, {
        ...(spent ? {} : { status: 'parked' as const }),
        halt: {
          at: new Date().toISOString(), reason: spent ? 'phase 2 declared itself blocked: the deploy window opens tonight' : '2 phases failed in a row',
          phase: 2, kind: spent ? 'phase-blocked' : 'failure-streak',
        },
      });
      run.maxConsecutiveFailures = 2;
      run.consecutiveFailures = spent ? 2 : 0;
      const record = run.phases['2'];
      record.status = 'failed';
      record.sessionId = 'sess-external';
      record.note = 'the deploy window opens tonight';
      record.declared = { status: 'blocked', reason: 'the deploy window opens tonight', watch: [], needs: 'external', requested: new Date().toISOString(), by: 'session' } as never;
      saveRun(run);
      const result = await svc.maybeAutoRecover('alpha');
      assert.equal(result.vehicle, 'timed-park', `${shape}: ${result.reason}`);
      const after = loadRun(s.root, 'alpha', run.id, null)!;
      assert.equal(after.phases['2'].status, 'waiting', `${shape}: the phase waits on its clock`);
      assert.equal(after.halt?.kind, run.halt!.kind, `${shape}: the halt stands`);
      assert.equal(after.status, run.status, `${shape}: the run stays down — never \`waiting\` on a clock that would relaunch it`);
      assert.equal(after.waitUntil ?? null, null, `${shape}: no run clock is armed`);
    } finally { s.cleanup(); }
  }
});

/* ── G-PIN12 — the seven mutation-proved pins from the phase-12 QA report ─────
 * `console-parallel-repaint` phase 12's QA round found five arms the phase had
 * changed with no test that bites: reverting each left the phase's own suites
 * green. QA wrote the pins, mutation-proved every one of them RED against the
 * committed code — and did not commit them, because a QA round's job is the
 * verdict. They have sat in an appendix ever since, which is the same as not
 * existing: the arms are unguarded and the next refactor takes them silently.
 * Adopted here verbatim in intent, adjusted only where this tree's helpers
 * have moved on. */
test('P12-QA anchor arm (true): a run with NO candidate whose halt phase reads a person\'s or machine\'s situation writes the errand once and lets it stand', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    // No candidate: the only record is phase 3, which the board reads `waiting`
    // (2 is not done) and no child is driving — `classifyOpenPhases` skips it
    // and the healer falls to the anchor arm on `halt.phase`.
    const state = haltedRun(s.root);
    delete state.phases['2'];
    const rec = phaseRecord(state, 3);
    rec.status = 'failed';
    state.activePhase = 3;
    state.halt = { at: new Date().toISOString(), reason: 'phase 3 did not verify: 1 of 2 command(s) failed — npm test', phase: 3, kind: 'verify-failed' };
    saveRun(state);
    const announced: unknown[] = [];
    (svc as never as Record<string, unknown>).announceErrand = (d: unknown) => { announced.push(d); };

    const first = await svc.maybeAutoRecover('alpha');
    assert.equal(first.launched, false, first.reason);
    assert.match(first.reason ?? '', /is a person's to settle$/, 'the anchor arm, not the exhaustion path');
    const written = loadRun(s.root, 'alpha', state.id)!.recoveries?.['3']?.errand;
    assert.ok(written, 'the anchor arm writes the errand');
    assert.equal(announced.length, 1);

    const second = await svc.maybeAutoRecover('alpha');
    assert.match(second.reason ?? '', /is a person's to settle \(the errand has stood since/);
    const after = loadRun(s.root, 'alpha', state.id)!.recoveries?.['3']?.errand;
    assert.equal(after?.at, written!.at, 'the clock survives');
    assert.equal(announced.length, 1, 'no second push');
    const journal = readFileSync(join(runDir(s.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string });
    assert.equal(journal.filter((j) => j.event === 'phase.errand').length, 1, 'one journal line');
  } finally { s.cleanup(); }
});

test('P12-QA exhaustion arm: a CHANGED ask is news — a rung climbed since is written again with a fresh clock, a second line and a second push', async () => {
  const s = scratch();
  try {
    const svc = service(s.root);
    stubMint(svc);
    const state = haltedRun(s.root);
    state.recoveries = { 2: { attempts: 5, lastAt: new Date().toISOString() } };
    saveRun(state);
    const announced: unknown[] = [];
    (svc as never as Record<string, unknown>).announceErrand = (d: unknown) => { announced.push(d); };

    const first = await svc.maybeAutoRecover('alpha');
    assert.equal(first.launched, false, first.reason);
    const written = loadRun(s.root, 'alpha', state.id)!.recoveries?.['2']?.errand;
    assert.ok(written);
    assert.deepEqual(written!.tried, []);
    assert.equal(announced.length, 1);

    // Between sweeps a rung lands on the record: the ask's `tried` changes.
    (svc as never as { editStoredRunById: (slug: string, id: string, f: (st: RunState) => void) => unknown })
      .editStoredRunById('alpha', state.id, (stored) => {
        stored.recoveries!['2'].rungs = [{ situation: 'verify-red', rung: 'fix-agent', at: new Date(Date.now() - 1000).toISOString(), outcome: 'failed' }];
      });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await svc.maybeAutoRecover('alpha');
    assert.equal(second.launched, false, second.reason);
    assert.doesNotMatch(second.reason ?? '', /has stood since/, 'a changed ask is not a standing one');
    const after = loadRun(s.root, 'alpha', state.id)!.recoveries?.['2']?.errand;
    assert.deepEqual(after!.tried, ['fix-agent → failed'], 'the new tried list is on the card');
    assert.notEqual(after!.at, written!.at, 'with a fresh clock');
    assert.equal(announced.length, 2, 'and a second push');
    const journal = readFileSync(join(runDir(s.root, 'alpha'), `run-${state.id}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event: string });
    assert.equal(journal.filter((j) => j.event === 'phase.errand').length, 2);
  } finally { s.cleanup(); }
});

test('P12-QA healer: a declared needs-human whose reason is the console\'s own wall heals its errand with the policy remedy — no refs, no watch note', async () => {
  const s = scratch();
  try {
    const WALL = "Edit/Write on .claude/** is permission-denied in this unattended session ('sensitive file'); run the edits by hand.";
    const state = declaredParkRun(s.root);
    const record = state.phases['2'];
    record.note = WALL;
    delete record.watch;
    record.declared = { status: 'needs-human', reason: WALL, at: new Date().toISOString() };
    state.halt = { ...state.halt!, reason: `phase 2 needs a person: ${WALL}` };
    saveRun(state);
    const svc = service(s.root);
    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false, out.reason);
    assert.match(out.reason ?? '', /declared needs-human/);
    assert.match(out.reason ?? '', /a person's to settle/);
    const slot = loadRun(s.root, 'alpha', state.id)!.recoveries!['2']!;
    // #43: `.claude/**` is the CLI's own wall, not this console's — no rule
    // here was recorded and none could widen it, so the remedy is a person's
    // edit, never Settings ▸ Permissions (control-tower phase 39).
    assert.equal(slot.errand!.situation, 'blocked-declared:protected-path');
    assert.match(slot.errand!.need, /\.claude\/\*\*/, 'the errand names the path the session declared');
    assert.match(slot.errand!.how, /Make that edit by hand/);
    assert.doesNotMatch(slot.errand!.how, /Settings ▸ Permissions/);
    assert.doesNotMatch(slot.errand!.how, /watching its refs/);
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * control-tower phase 81 (#105): a fixed rung continues a keep-going run
 * ------------------------------------------------------------------ */

/**
 * Measured on hub 4123, 2026-09-24 17:09–17:34Z: a 72-phase run (`24fcba33`,
 * `keep-going`) had its halt answered by a `plan-repair-agent` rung on P33 —
 * the session closed P33 properly, declared `complete`, the rung settled
 * `fixed`, `run.recovered` — and the run went to `parked` with "phase 33 was
 * repaired by auto-recovery. Continue to carry on through the rest of the
 * plan", three phases ready and the account in headroom. Nothing boarded until
 * a person pressed Recover. The healer's continue was there all along; it read
 * the run the moment `recoverPhase` RESOLVED — which is the moment the recovery
 * was ARMED, the run reading `running` — so it never saw the end it waits for.
 *
 * RR-6: the continue waits for the recovery to settle, and then a fixed rung
 * with the board done continues a keep-going run through `startRun({resumeRunId})`
 * with the run's own settings, journalled; a `halt-on-everything` run parks,
 * and says why.
 * RR-7: a stale halt is cleared once the run drives: a recovery whose board
 * read answers is not driving under "the engine could not read the plan".
 */

/**
 * The pooled runner's recovery, faked the way the real one behaves: `recover()`
 * answers the moment it is ARMED (the run reads `running`), and the recovery
 * ends later — `finish` writes the run as the recovery left it. `end` waits for
 * the arming, as a real recovery's ending does: `maybeAutoRecover` returns
 * before `recoverPhase` has reached `recover()`, and an ending written first
 * would be overwritten by the arming it preceded.
 */
function slowRecovery(svc: ReturnType<typeof service>, root: string, runId: string) {
  const pooled = svc.runnerFor('alpha') as unknown as {
    recover: (o: unknown) => Promise<unknown>; current: () => unknown; wait: () => Promise<void>;
  };
  let live: RunState | null = null;
  let finish!: () => void;
  const ended = new Promise<void>((resolve) => { finish = resolve; });
  let armed!: () => void;
  const arming = new Promise<void>((resolve) => { armed = resolve; });
  pooled.recover = async () => {
    live = { ...loadRun(root, 'alpha', runId)!, status: 'running' };
    armed();
    return live;
  };
  pooled.current = () => live;
  pooled.wait = async () => { await ended; };
  return {
    end: (apply: (state: RunState) => void) => {
      void arming.then(() => {
        const state = loadRun(root, 'alpha', runId, null)!;
        apply(state);
        saveRun(state);
        live = state;
        finish();
      });
    },
  };
}

/** What a successful recovery of phase 2 leaves: the phase closed, the stop retired, `parked` with the Continue sentence. */
function fixedPhase2(root: string) {
  return (state: RunState) => {
    writeFileSync(join(root, 'docs', 'handoffs', 'alpha', 'phase-02-cart-api-endpoint.md'),
      '---\nplan: docs/plans/alpha.md\nphase: 2\ntitle: cart api endpoint\nstatus: complete\n---\n# done\n', 'utf8');
    state.status = 'parked';
    state.halt = null;
    state.resolved = null;
    state.phases['2'].status = 'done';
    state.finishedReason = 'phase 2 was closed by auto-recovery. Continue to carry on through the rest of the plan.';
  };
}

async function until(check: () => boolean, ms = 4_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return check();
}

test('RR-6: a rung that FIXED its phase continues a keep-going run by itself — once the recovery has settled, through startRun({resumeRunId}), journalled', async () => {
  const { root, cleanup } = scratch();
  try {
    const state = haltedRun(root);
    state.phases['2'].sessionId = 'sess-p2';
    state.phases['2'].resumeSessionId = 'sess-p2';
    saveRun(state);
    const svc = service(root);
    stubMint(svc);
    const recovery = slowRecovery(svc, root, state.id);
    const starts = stubStart(svc);

    const out = await svc.maybeAutoRecover('alpha', { trigger: 'halt' });
    assert.equal(out.launched, true, out.reason);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(starts.length, 0, 'nothing continues while the recovery is still driving');

    recovery.end(fixedPhase2(root));
    assert.ok(await until(() => starts.length === 1), 'the run carried on by itself once the rung settled fixed');
    assert.equal(starts[0].resumeRunId, state.id, 'as the run it was — its own settings stand');
    assert.equal((starts[0].actor as { door?: string }).door, 'recovery-continue');
    const line = journalOf(root, 'alpha', state.id).find((l) => l.event === 'run.recovery-continue');
    assert.ok(line, 'the continue is on the run\'s record, not only in the console log');
    assert.equal(line.phase, 2);
  } finally { cleanup(); }
});

test('RR-6: under halt-on-everything the fixed run PARKS — the operator asked to be the one who continues — and the journal says why', async () => {
  const { root, cleanup } = scratch();
  try {
    const state = haltedRun(root, { autonomy: 'halt-on-everything' });
    state.phases['2'].sessionId = 'sess-p2';
    state.phases['2'].resumeSessionId = 'sess-p2';
    saveRun(state);
    const svc = service(root);
    stubMint(svc);
    const recovery = slowRecovery(svc, root, state.id);
    const starts = stubStart(svc);

    const out = await svc.maybeAutoRecover('alpha', { trigger: 'halt' });
    assert.equal(out.launched, true, out.reason);
    recovery.end(fixedPhase2(root));
    assert.ok(await until(() => journalOf(root, 'alpha', state.id).some((l) => l.event === 'run.recovery-parked')),
      'the park is a decision on the record');
    assert.equal(starts.length, 0);
    const line = journalOf(root, 'alpha', state.id).find((l) => l.event === 'run.recovery-parked')!;
    assert.match(String(line.data.why), /halt-on-everything/);
  } finally { cleanup(); }
});

test('RR-7: a recovery whose board read answers clears the stale plan-unreadable halt before its session drives — journalled', async () => {
  const { chmodSync } = await import('node:fs');
  const { Runner } = await import('../server/runner/runner.ts');
  const root = mkdtempSync(join(tmpdir(), 'pc-stale-halt-'));
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  const exe = (path: string, body: string) => { writeFileSync(path, body, 'utf8'); chmodSync(path, 0o755); };
  exe(join(scripts, 'phase-graph.sh'), `#!/usr/bin/env bash
mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block) echo "done: "; echo "ready: 1"; echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`);
  exe(join(scripts, 'phase-lock.sh'), '#!/usr/bin/env bash\n[ "${2:-}" = "status" ] && echo "phase ${3:-?}: free"\nexit 0\n');
  exe(join(scripts, 'validate.sh'), '#!/usr/bin/env bash\necho "VALIDATE OK"\n');
  try {
    const state = newRun({ slug: 'demo', root });
    state.status = 'halted';
    state.stoppedBy = 'system';
    state.halt = { at: new Date().toISOString(), reason: 'the engine could not read the plan: the engine timed out reading this plan', kind: 'plan-unreadable' };
    state.finishedReason = state.halt.reason;
    const one = phaseRecord(state, 1);
    one.status = 'interrupted';
    one.attempts = 1;
    saveRun(state);

    let haltWhileDriving: unknown = 'never spawned';
    let statusWhileDriving: string | undefined;
    const journal: Array<{ event: string; data: Record<string, unknown> }> = [];
    const instance: InstanceType<typeof Runner> = new Runner({
      scriptsDir: scripts, verificationText: () => '`true`',
      onEvent: (event, data) => {
        if (event === 'run:journal') journal.push({ event: String(data.event), data: (data.data ?? {}) as Record<string, unknown> });
      },
      spawn: async () => {
        haltWhileDriving = instance.current()?.halt ?? null;
        statusWhileDriving = instance.current()?.status;
        return {
          signal: { subtype: 'success', code: 0, text: '' },
          sessionId: 'sess-repair', costUsd: 0.01, turns: 2, resultText: 'repaired', durationMs: 5, argv: [], injected: 0,
        };
      },
    });
    await instance.recover({ slug: 'demo', root, runId: state.id, phase: 1, mode: 'repair', instruction: 'repair the plan', by: 'auto-recovery' });
    await instance.wait();

    assert.equal(statusWhileDriving, 'running');
    assert.equal(haltWhileDriving, null, 'the run drove with no halt the board had just contradicted');
    const cleared = journal.find((line) => line.event === 'run.halt-cleared');
    assert.ok(cleared, 'what was cleared is on the record');
    assert.equal(cleared.data.kind, 'plan-unreadable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('RR-6: a fixed rung whose phase the board does NOT read done parks — the continue asks the board, not the rung\'s word — and says so', async () => {
  const { root, cleanup } = scratch();
  try {
    const state = haltedRun(root);
    state.phases['2'].sessionId = 'sess-p2';
    state.phases['2'].resumeSessionId = 'sess-p2';
    saveRun(state);
    const svc = service(root);
    stubMint(svc);
    const recovery = slowRecovery(svc, root, state.id);
    const starts = stubStart(svc);

    const out = await svc.maybeAutoRecover('alpha', { trigger: 'halt' });
    assert.equal(out.launched, true, out.reason);
    // The recovery says it closed phase 2 — and wrote no handoff, so the board
    // still reads it open.
    recovery.end((after) => {
      after.status = 'parked';
      after.halt = null;
      after.phases['2'].status = 'done';
      after.finishedReason = 'phase 2 was closed by auto-recovery. Continue to carry on through the rest of the plan.';
    });
    assert.ok(await until(() => journalOf(root, 'alpha', state.id).some((l) => l.event === 'run.recovery-parked')),
      'the park is on the record');
    assert.equal(starts.length, 0, 'nothing continues on a fix the board cannot see');
    const line = journalOf(root, 'alpha', state.id).find((l) => l.event === 'run.recovery-parked')!;
    assert.match(String(line.data.why), /board reads phase 2 ready, not done/);
  } finally { cleanup(); }
});

test('KA-5/ID-3 (#131 #147): an expired-login stop resumes in place once the login answers again on the identity the run started on — on another identity the heal parks it for a person', async () => {
  const s = scratch();
  const svc = service(s.root);
  const real = (svc as unknown as { accounts: Record<string, unknown> }).accounts;
  try {
    stubMint(svc);
    const starts = stubStart(svc);
    const at = new Date(Date.now() - 60_000).toISOString();
    const bound = { account: 'default', key: 'k-admin', email: 'admin@example.com', org: 'The Market' };
    let who = { ...bound };
    // The facade, stubbed where it would read this machine's keychain: the
    // login was renewed (keep-alive) and proved (a read, `auth status`), so the
    // auth retirement it was stopped on has been answered since the wall.
    (svc as unknown as { accounts: unknown }).accounts = Object.assign(Object.create(Object.getPrototypeOf(real)), real, {
      entitlementOf: () => ({ state: 'entitled', via: 'credential', at: new Date().toISOString() }),
      roomOf: () => ({ ok: true, headroomPct: 80, resetsAt: null }),
      switchCandidates: () => ({ ranked: [], declined: [], wake: null }),
      identityOf: () => who,
      loginRestored: () => true,
    });
    const run = haltedRun(s.root, {
      halt: { at, reason: 'the API refused the login (account: the machine login)', phase: 2, kind: 'credential-refused' },
      identity: { ...bound, at },
    } as never);
    const record = run.phases['2'];
    record.status = 'parked';
    record.cause = { kind: 'credential-refused', class: 'auth', reason: 'the API refused the login', at } as never;
    saveRun(run);

    // Somebody else's login on the slot: nothing resumes, and the stop says why.
    who = { account: 'default', key: 'k-info', email: 'info@example.com', org: 'The Market' };
    const refused = await svc.maybeAutoRecover('alpha');
    assert.equal(refused.launched, false, 'never on a changed identity');
    assert.equal(starts.length, 0);
    const parked = loadRun(s.root, 'alpha', run.id, null)!;
    assert.equal(parked.halt?.kind, 'identity-changed', 'the stop is re-said as what it is');

    // The same person's login, renewed: the run resumes where it is, with no press.
    const again = haltedRun(s.root, {
      halt: { at, reason: 'the API refused the login (account: the machine login)', phase: 2, kind: 'credential-refused' },
      identity: { ...bound, at },
    } as never);
    again.phases['2'].status = 'parked';
    again.phases['2'].cause = { kind: 'credential-refused', class: 'auth', reason: 'the API refused the login', at } as never;
    saveRun(again);
    who = { ...bound };
    const resumed = await svc.maybeAutoRecover('alpha');
    assert.equal(resumed.launched, true, resumed.reason);
    assert.equal(resumed.rung, 'switch-account');
    assert.equal(starts.length, 1);
    assert.equal(starts[0].resumeRunId, again.id);
  } finally {
    (svc as unknown as { accounts: unknown }).accounts = real;
    s.cleanup();
  }
});

/* ------------------------------------------------------------------ *
 * AP-5 — a timed-out card's park lifts with its phase (control-tower phase 97, #140)
 *
 * vca P22's card auto-denied at 21:09Z and parked the run while P22's own
 * session was still working; P22 completed at 23:29 with §Verification green,
 * and the run sat parked with P10 ready until a watchdog retried it at 02:15.
 * The park was about ONE call of ONE phase: when that phase completes, the
 * question it stood for is gone. A park no card raised is untouched.
 * ------------------------------------------------------------------ */

test('AP-5: a park a timed-out approval card raised LIFTS when its phase completes — the run boards the next ready phase', async () => {
  // Imported here, not at the file head: the harness brings its own state
  // sandbox, and every test above runs on this file's.
  const { boardHarness, journalled } = await import('./lane-harness.ts');
  const h = boardHarness({
    states: { 1: 'ready', 2: 'waiting' },
    blocked: { 2: [1] },
    onSpawn: (phase, _request, harness) => {
      // The card times out while the phase's own session is still working.
      if (phase === 1) {
        assert.equal(harness.runner.park(
          'an approval went unanswered: Bash — git push origin main', 1, 'awaiting-person', { approvalId: 'card-p1' },
        ), true);
      }
      return undefined;
    },
  });
  await h.runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await h.runner.wait();
  const state = h.runner.current()!;
  assert.deepEqual(h.spawned, [1, 2], 'phase 2 boarded once phase 1 completed');
  assert.equal(state.halt, null, 'nothing is left of the park');
  assert.notEqual(state.status, 'parked');
  const lifted = journalled(h, 'run.park-lifted');
  assert.equal(lifted.length, 1, 'journalled once');
  assert.equal(lifted[0].phase, 1);
  assert.equal(lifted[0].approvalId, 'card-p1');
});

test('AP-5: a park NO card raised is not lifted by its phase completing — the run stays parked', async () => {
  const { boardHarness, journalled } = await import('./lane-harness.ts');
  const h = boardHarness({
    states: { 1: 'ready', 2: 'waiting' },
    blocked: { 2: [1] },
    onSpawn: (phase, _request, harness) => {
      if (phase === 1) assert.equal(harness.runner.park('a person must look first', 1, 'awaiting-person'), true);
      return undefined;
    },
  });
  await h.runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await h.runner.wait();
  const state = h.runner.current()!;
  assert.deepEqual(h.spawned, [1], 'nothing boarded past the park');
  assert.equal(state.status, 'parked');
  assert.equal(state.halt?.kind, 'awaiting-person');
  assert.equal(journalled(h, 'run.park-lifted').length, 0);
});

/* ------------------------------------------------------------------ *
 * Steady-console phase 5 — N-34 (withdrawal streaks count, counters print
 * counted rungs) and #514 (guards settle `withdrawn`, live phases are not
 * judged)
 * ------------------------------------------------------------------ */

/** Phase 1 never started under a kindless park — `reboard-fresh` through the `retry` vehicle. */
function neverStartedRun(root: string, rungs: Array<Record<string, unknown>> = []): RunState {
  const state = newRun({ slug: 'alpha', root, autoRecover: true });
  state.status = 'parked';
  state.activePhase = null;
  state.halt = { at: new Date().toISOString(), reason: 'nothing left to run on its own — phase 1 is interrupted (stopped by the operator)' };
  state.finishedReason = state.halt.reason;
  const record = phaseRecord(state, 1);
  record.status = 'interrupted';
  record.note = 'stopped by the operator';
  record.startedAt = new Date(Date.now() + 5_000).toISOString();
  if (rungs.length) state.recoveries = { 1: { attempts: rungs.length, lastAt: String(rungs.at(-1)?.at), rungs } } as never;
  saveRun(state);
  return state;
}

const withdrawnBy = (haltKind: string | null, minutesAgo: number[]) => minutesAgo.map((m) => ({
  situation: 'never-started', rung: 'reboard-fresh', at: new Date(Date.now() - m * 60_000).toISOString(),
  outcome: 'withdrawn', cause: 'never-ran', note: 'the lane never spawned — no attempt began after the rung opened',
  ...(haltKind ? { haltKind } : {}),
}));

test('N-34: three re-boards withdrawn under one run-level halt count — the next climb is refused ladder-budget-spent with the phase\'s errand', async () => {
  const { root, cleanup } = scratch();
  try {
    gitInit(root);
    const svc = service(root, { allowAgent: false });
    stubMint(svc);
    const retried: number[] = [];
    (svc as never as { retryPhase: (slug: string, phase: number) => Promise<null> }).retryPhase = async (_slug, phase) => { retried.push(phase); return null; };
    const state = neverStartedRun(root, withdrawnBy('plan-unreadable', [30, 20, 10]));
    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    assert.match(out.reason ?? '', /phase's ladder budget is spent \(3 of 3 rungs\)/);
    assert.deepEqual(retried, [], 'nothing re-boarded');
    const events = journalOf(root, 'alpha', state.id);
    const refused = events.filter((e) => e.event === 'phase.ladder-refused');
    assert.equal(refused.length, 1);
    assert.deepEqual({ cap: refused[0].data.cap, spent: refused[0].data.spent, limit: refused[0].data.limit }, { cap: 'phase-rungs', spent: 3, limit: 3 });
    assert.ok(events.some((e) => e.event === 'phase.errand' && e.phase === 1), 'the phase\'s errand is the ask');
    // A second pass neither clears that errand nor climbs.
    await svc.maybeAutoRecover('alpha');
    const again = journalOf(root, 'alpha', state.id);
    assert.equal(again.filter((e) => e.event === 'phase.errand-cleared').length, 0, 'the errand stands on counted evidence');
    assert.deepEqual(retried, []);
  } finally { cleanup(); }
});

test('N-34: withdrawals with no halt behind them count nothing — and the climb prints COUNTED rungs on phase.rung, the run.start counter and the push, never N > M', async () => {
  const { root, cleanup } = scratch();
  try {
    gitInit(root);
    const svc = service(root, { allowAgent: false });
    stubMint(svc);
    const pushed: Array<{ body?: string }> = [];
    svc.push.announce = ((_category: string, message: { body?: string }) => { pushed.push(message); return null; }) as never;
    const actors: Array<Record<string, unknown>> = [];
    (svc as never as { retryPhase: (slug: string, phase: number, n: unknown, actor: Record<string, unknown>) => Promise<null> })
      .retryPhase = async (_slug, _phase, _n, actor) => { actors.push(actor); return null; };
    // Five withdrawn re-boards: the legacy counter reads 5; none of them counts.
    const state = neverStartedRun(root, withdrawnBy(null, [50, 40, 30, 20, 10]));
    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, true, out.reason ?? '');
    assert.equal(out.rung, 'reboard-fresh');
    const rung = journalOf(root, 'alpha', state.id).filter((e) => e.event === 'phase.rung').at(-1)!;
    assert.equal(rung.data.attempt, 1, 'the first COUNTED rung — not the sixth climb');
    assert.equal(actors.length, 1);
    assert.equal(actors[0].counter, 'ladderPerPhaseRungs:1/3', 'the run.start counter reads counted rungs');
    assert.ok(pushed.some((m) => /\(rung 1 of 3\)/.test(m.body ?? '')), `the push says rung 1 of 3: ${pushed.map((m) => m.body).join(' | ')}`);
    assert.equal(loadRun(root, 'alpha', state.id, null)!.recoveries!['1']!.attempts, 6, 'the legacy launch counter still moves — it is not what is printed');
  } finally { cleanup(); }
});

test('#514: a re-board a guard refuses — the live-session sentence, the lease, RunBusyError, RecoveryBusyError — settles withdrawn with cause guard, and the phase\'s counted rungs stay where they were', async () => {
  const { RunBusyError, RecoveryBusyError } = await import('../server/service-core.ts');
  const { countedRungs } = await import('../shared/ladder-model.js');
  const { guardRefusal } = await import('../server/service-recovery.ts');
  const guards: Array<[string, () => Error]> = [
    ['live-session', () => new Error('alpha phase 1 is still being worked by a live session (pid 30742, run 5b1d0212ea16) that this console is not driving. Stop it — or wait for it — before starting another run: two sessions on one working tree is what this refuses.')],
    ['lease', () => new PhaseClaimedError('alpha', 1, { owner: 'autopilot/5b1d0212ea16', leaseUntil: Date.now() + 3_600_000 } as never)],
    ['run-busy', () => new RunBusyError('alpha')],
    ['recovery-busy', () => new RecoveryBusyError('alpha phase 1 is being edited by a recovery session', 'sess-r')],
  ];
  for (const [word, make] of guards) {
    assert.equal(guardRefusal(make()), word, `${word}: read as a guard`);
    const { root, cleanup } = scratch();
    try {
      gitInit(root);
      const svc = service(root, { allowAgent: false });
      stubMint(svc);
      (svc as never as { retryPhase: () => Promise<null> }).retryPhase = async () => { throw make(); };
      const state = neverStartedRun(root);
      const out = await svc.maybeAutoRecover('alpha');
      assert.equal(out.launched, true, `${word}: ${out.reason}`);
      assert.ok(await until(() => {
        const rungs = loadRun(root, 'alpha', state.id, null)?.recoveries?.['1']?.rungs ?? [];
        return rungs.length > 0 && rungs.every((r) => r.outcome !== 'running');
      }), `${word}: the rung settles`);
      const slot = loadRun(root, 'alpha', state.id, null)!.recoveries!['1']!;
      assert.deepEqual(slot.rungs!.map((r) => [r.outcome, r.cause]), [['withdrawn', 'guard']], word);
      assert.equal(countedRungs(slot.rungs!).length, 0, `${word}: nothing counted`);
      const settled = journalOf(root, 'alpha', state.id).filter((e) => e.event === 'phase.rung-settled');
      assert.equal(settled.at(-1)?.data.cause, 'guard');
    } finally { cleanup(); }
  }
  // Any other error still settles failed, on merit.
  assert.equal(guardRefusal(new Error('spawn claude ENOENT')), null);
});

test('#514: a phase whose own session is live under this run draws no phase.situation and no rung', async () => {
  const { root, cleanup } = scratch();
  try {
    gitInit(root);
    const svc = service(root, { allowAgent: false });
    stubMint(svc);
    const retried: number[] = [];
    (svc as never as { retryPhase: (slug: string, phase: number) => Promise<null> }).retryPhase = async (_slug, phase) => { retried.push(phase); return null; };
    const state = neverStartedRun(root);
    // Its lock, owned by this run's autopilot, held by a session the registry reads live.
    (svc as never as { allLocks: () => unknown[] }).allLocks = () => [{ slug: 'alpha', phase: 1, owner: `autopilot/${state.id}`, session: 'sess-live', host: 'here', leaseUntil: Date.now() + 3_600_000 }];
    (svc as never as { lockPresenceFor: () => string }).lockPresenceFor = () => 'live';
    const out = await svc.maybeAutoRecover('alpha');
    assert.equal(out.launched, false);
    assert.match(out.reason ?? '', /phase 1 is being worked by its own live session under this run/);
    // Nothing was said about the run at all — its journal may not even exist.
    let events: ReturnType<typeof journalOf> = [];
    try { events = journalOf(root, 'alpha', state.id); } catch { events = []; }
    assert.equal(events.filter((e) => e.event === 'phase.situation').length, 0);
    assert.equal(events.filter((e) => e.event === 'phase.rung').length, 0);
    assert.deepEqual(retried, []);
  } finally { cleanup(); }
});
