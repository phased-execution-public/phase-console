/**
 * #539 — the healer boarded a fix session for a phase whose QA budget was
 * spent, and the console's own context wrap-up walked the healed session into
 * the declarations cap it then refused (steady-console phase 5).
 *
 * Measured on the hub, run cf8f2712ffc5, phase 17,
 * 2026-11-04: QA round 3 recorded `fail` with the default `qaMaxRounds` (3);
 * session 5's fifth `partial` refused at the cap (`unknown:declaration-cap`,
 * `run.parked`); then the heal read the handoff's Outstanding line as
 * `blocked-declared`, climbed `unblock-session` and re-boarded the phase with
 * its ledger still full — and an hour later the context watchdog's wrap-up
 * steer asked that very session for `partial --reason context`, which the
 * console refused at the cap and parked again.
 *
 *  - QB-1 a phase parked at its declarations cap draws no rung and no start
 *    from the healer; its errand stands.
 *  - QB-2 a phase whose QA has failed the run's `qaMaxRounds`, reading any
 *    other situation (the #539 shape: a declared block after the last fail),
 *    draws no rung and no start — the QA decision is a person's.
 *  - QB-3 the same budget binds the healer's own `qa-failed` climb: spent, it
 *    exhausts into the QA errand (an owner policy keeps it a person's), the way
 *    the runner's climb always did.
 *  - QB-4 a `partial --reason context` from the session the wrap-up steer was
 *    delivered to is acted on uncounted (`phase.declaration-uncounted`), even
 *    with the ledger at its cap; the same partial with no delivered steer —
 *    or from another session — is counted and refused at the cap.
 */

import './state-sandbox.ts';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { setEngineRetryBackoff } from '../server/engine.ts';
import { Runner } from '../server/runner/runner.ts';
import type { SpawnFn, SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';
import { stubRepo, VALIDATE_OK_SH, FREE_LOCK_SH, type StubRepo } from './fixtures/repo.ts';

const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { loadRun, newRun, phaseRecord, runDir, saveRun } = await import('../server/runner/state.ts');
/** The errand the cap parks on (`DECLARATION_CAP_SITUATION`), spelled out so the file runs against the code before it. */
const DECLARATION_CAP_SITUATION = 'unknown:declaration-cap';
const { DECLARATIONS_MAX_PER_PHASE } = await import('../server/runner/wait-budget.ts');
const { Credentials } = await import('../server/accounts/credentials.ts');
const { ACCOUNTS_DIR } = await import('../server/accounts/store.ts');
type RunState = import('../server/runner/state.ts').RunState;
type Exec = import('../server/accounts/credentials.ts').Exec;

let restoreRetry = 0;
before(() => { restoreRetry = setEngineRetryBackoff(1); });
after(() => { setEngineRetryBackoff(restoreRetry); });

/* ------------------------------------------------------------------ *
 * The healer's half — a real Service over a real engine
 * ------------------------------------------------------------------ */

const PLAN = `---
slug: alpha
created: 2026-11-04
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

function scratch(): { root: string; cleanup: () => void; services: Array<{ close: () => void }> } {
  const root = mkdtempSync(join(tmpdir(), 'pc-qa-budget-heal-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', 'alpha'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
  const services: Array<{ close: () => void }> = [];
  return {
    root, services,
    cleanup: () => {
      for (const svc of services) svc.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function service(s: ReturnType<typeof scratch>) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  // Secrets in the sandbox, never the operator's keychain (control-tower phase 116, #200).
  const accounts = svc.accounts as unknown as Record<string, unknown>;
  assert.ok(accounts.creds instanceof Credentials, 'Accounts keeps its backend in `creds`');
  const noProcess: Exec = async (file) => { throw new Error(`qa-budget-heal.test.ts starts no ${file}`); };
  accounts.creds = new Credentials(noProcess, 'linux', join(process.env.XDG_STATE_HOME!, 'home'), ACCOUNTS_DIR);
  assert.equal(svc.open(s.root).ok, true);
  s.services.push(svc);
  return svc;
}

/** Every door the healer could start something through, recorded instead. */
function stubDoors(svc: ReturnType<typeof service>) {
  const starts: Array<Record<string, unknown>> = [];
  const sessions: Array<Record<string, unknown>> = [];
  const minted: Array<Record<string, unknown>> = [];
  const loose = svc as never as Record<string, unknown>;
  loose.startRun = async (_slug: string, opts: Record<string, unknown>) => { starts.push(opts); return null; };
  loose.recoverPhase = async (_slug: string, phase: number, mode: string) => { sessions.push({ phase, mode }); return null; };
  loose.qaRecover = async (_slug: string, phase: number, opts: Record<string, unknown> = {}) => { sessions.push({ phase, ...opts }); return null; };
  const t = svc.terminals as never as Record<string, unknown>;
  t.availability = () => 'yes';
  t.mint = async (_sid: unknown, _size: unknown, launch: Record<string, unknown>) => {
    minted.push(launch);
    return { ok: true, sessionId: 'sess-auto', token: 'tok' };
  };
  return { starts, sessions, minted, launched: () => starts.length + sessions.length + minted.length };
}

type Line = { event: string; phase?: number; data?: Record<string, unknown> };
function journalOf(root: string, id: string): Line[] {
  try {
    return readFileSync(join(runDir(root, 'alpha'), `run-${id}.jsonl`), 'utf8')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line);
  } catch { return []; }
}

const QA_ROUNDS_SPENT = '# QA\n\n## QA status\n\n| Phase | Result | Report | Round |\n|--:|--|--|--:|\n'
  + '| 1 | fail | reports/phase-01-qa-round3.md | 3 |\n\n'
  + '## QA rounds\n\n| Phase | Round | Result | Report | Recorded |\n|--:|--:|--|--|--|\n'
  + '| 1 | 1 | fail | reports/phase-01-qa.md | 2026-11-04 |\n'
  + '| 1 | 2 | fail | reports/phase-01-qa-round2.md | 2026-11-04 |\n'
  + '| 1 | 3 | fail | reports/phase-01-qa-round3.md | 2026-11-04 |\n';

/**
 * Phase 17's shape on phase 1: its session declared a block after the last
 * round (no ref a clock could watch, so the ladder's one-shot unblock rung is
 * what the healer would climb), and the run parked.
 */
function blockedRun(root: string): RunState {
  const state = newRun({ slug: 'alpha', root, autoRecover: true });
  state.status = 'parked';
  state.stoppedBy = 'system';
  const at = new Date().toISOString();
  const record = phaseRecord(state, 1);
  record.status = 'parked';
  record.sessionId = 'sess-p1';
  record.declared = { status: 'blocked', reason: 'Blocked on QA\'s round budget — round 3 failed and the next round is a person\'s', at };
  record.note = 'declared blocked: Blocked on QA\'s round budget';
  state.halt = { at, reason: 'phase 1 declared blocked', phase: 1, kind: 'needs-human' };
  saveRun(state);
  return state;
}

test('QB-1: a phase parked at its declarations cap draws no rung and no start from the healer — its errand stands', async () => {
  const s = scratch();
  try {
    const svc = service(s);
    const doors = stubDoors(svc);
    const state = blockedRun(s.root);
    const at = new Date().toISOString();
    const record = state.phases['1'];
    record.declarations = { partial: { count: DECLARATIONS_MAX_PER_PHASE, lastAt: at, refused: 1 } };
    record.note = `declared partial for the 5th time — ${DECLARATIONS_MAX_PER_PHASE} were acted on; recorded, not acted on. Retry the phase to clear the count.`;
    state.recoveries = {
      1: {
        attempts: 0, lastAt: at,
        errand: {
          phase: 1, situation: DECLARATION_CAP_SITUATION, at, tried: [],
          need: 'a person to decide about phase 1: its sessions keep declaring partial (4 acted on, 1 refused)',
          how: 'Retry the phase — an operator\'s Retry clears the declarations ledger.',
        },
      },
    };
    state.halt = { at, reason: 'phase 1 declared partial past its cap', phase: 1, kind: 'needs-human' };
    saveRun(state);

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false, JSON.stringify(result));
    assert.match(result.reason ?? '', /declarations cap/);
    assert.equal(doors.launched(), 0, 'nothing started: no run, no session, no terminal');
    const journal = journalOf(s.root, state.id);
    assert.deepEqual(journal.filter((l) => l.event === 'phase.rung'), [], 'no rung climbed');
    assert.deepEqual(journal.filter((l) => l.event === 'run.start'), []);
    assert.equal(loadRun(s.root, 'alpha', state.id, null)!.recoveries?.['1']?.errand?.situation, DECLARATION_CAP_SITUATION,
      'the errand a person\'s Retry answers stands');
  } finally { s.cleanup(); }
});

test('QB-2: a phase whose QA has failed the run\'s qaMaxRounds draws no rung and no start under any other situation — the QA decision is a person\'s', async () => {
  const s = scratch();
  try {
    writeFileSync(join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'), QA_ROUNDS_SPENT, 'utf8');
    const svc = service(s);
    const doors = stubDoors(svc);
    const state = blockedRun(s.root);
    assert.equal(await svc.qaVerdict('alpha', 1), 'fail', 'the premise: the gating verdict is fail');

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false, JSON.stringify(result));
    assert.match(result.reason ?? '', /QA has failed 3 of the 3 rounds/);
    assert.match(result.reason ?? '', /Fix & re-QA, Re-run QA or Waive/);
    assert.equal(doors.launched(), 0, 'no fix session boarded past the spent budget');
    const journal = journalOf(s.root, state.id);
    assert.deepEqual(journal.filter((l) => l.event === 'phase.rung'), []);
    assert.deepEqual(journal.filter((l) => l.event === 'run.start'), []);
    assert.equal(loadRun(s.root, 'alpha', state.id, null)!.recoveries?.['1']?.errand, undefined,
      'the healer writes no errand over it — the QA card (the plan\'s fail row) is the ask that stands');

    // Under the budget, the same phase is the ladder's as before.
    writeFileSync(join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'),
      QA_ROUNDS_SPENT.replace('| 1 | 3 | fail | reports/phase-01-qa-round3.md | 2026-11-04 |\n', ''), 'utf8');
    state.qaMaxRounds = 3;
    saveRun(state);
    const again = await svc.maybeAutoRecover('alpha');
    assert.equal(again.launched, true, `two of three rounds spent leaves the ladder its rung: ${JSON.stringify(again)}`);
  } finally { s.cleanup(); }
});

test('QB-3: the QA budget binds the healer\'s own qa-failed climb — spent, it exhausts into the QA errand, as the runner\'s always did', async () => {
  const s = scratch();
  try {
    writeFileSync(join(s.root, 'docs', 'handoffs', 'alpha', 'phase-01-schema.md'),
      '---\nplan: docs/plans/alpha.md\nphase: 1\ntitle: schema\nstatus: complete\n---\n# done\n', 'utf8');
    writeFileSync(join(s.root, 'docs', 'handoffs', 'alpha', 'test-status.md'), QA_ROUNDS_SPENT, 'utf8');
    const svc = service(s);
    const doors = stubDoors(svc);
    // An owner word keeps an exhausted QA verdict a person's (the shipped
    // default waives it by policy — `auto-recovery.test.ts` pins that road).
    svc.prefs.policy = { 'qa.exhausted': 'operator' };
    const state = newRun({ slug: 'alpha', root: s.root, autoRecover: true });
    state.status = 'parked';
    state.stoppedBy = 'system';
    const record = phaseRecord(state, 1);
    record.status = 'done';
    record.sessionId = 'sess-p1';
    record.note = 'closed outside this run (the board reads done)';
    state.halt = {
      at: new Date().toISOString(), phase: 1, kind: 'plan-deadlocked',
      reason: 'nothing left to run on its own — phase 1 is done but its QA verdict is fail, which holds phases 2, 3.',
    };
    saveRun(state);

    const result = await svc.maybeAutoRecover('alpha');
    assert.equal(result.launched, false, JSON.stringify(result));
    assert.equal(doors.launched(), 0, 'no qa-fix resume, no fix agent');
    const journal = journalOf(s.root, state.id);
    assert.deepEqual(journal.filter((l) => l.event === 'phase.rung'), [], 'three failed rounds of three: no rung');
    const errand = loadRun(s.root, 'alpha', state.id, null)!.recoveries?.['1']?.errand;
    assert.equal(errand?.situation, 'qa-failed', 'the QA errand stands for a person');
    assert.match(errand?.need ?? '', /QA/);
  } finally { s.cleanup(); }
});

/* ------------------------------------------------------------------ *
 * The runner's half — the wrap-up steer's own `partial`
 * ------------------------------------------------------------------ */

/** A one-phase plan with QA off: a session's outcome file is the whole story. */
function stubbedPlan(): StubRepo {
  return stubRepo({
    prefix: 'pc-qa-budget-heal-',
    scripts: ({ state: stub }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${stub}"; mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done"; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --qa-mode) echo "off" ;;
  --qa-result) echo "none" ;;
  --qa-history) exit 0 ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': VALIDATE_OK_SH,
    }),
  });
}

function ok(sessionId: string): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId, costUsd: 0.02, turns: 3, resultText: 'done', durationMs: 10, argv: [], injected: 0,
  };
}

function fileOutcome(request: SpawnRequest, body: Record<string, unknown>): void {
  const path = request.env?.PE_OUTCOME_FILE;
  assert.ok(typeof path === 'string' && path, 'the runner must inject PE_OUTCOME_FILE');
  writeFileSync(path as string, JSON.stringify({
    version: 1, slug: 'demo', written_at: new Date().toISOString(), watch: [], ...body,
  }));
}

/**
 * Phase 1's first session arrives with the ledger already at its cap (four
 * `partial`s acted on), is told by the console to wrap up — or not — and
 * declares `partial --reason context`. The second session finishes the phase.
 */
async function wrapUpAtTheCap(steer: 'delivered' | 'not-delivered' | 'another-session') {
  const r = stubbedPlan();
  const events: { event: string; data: Record<string, unknown> }[] = [];
  let calls = 0;
  const spawn: SpawnFn = async (request) => {
    calls += 1;
    if (calls === 1) {
      const record = instance.current()!.phases['1'];
      const at = new Date().toISOString();
      record.declarations = { partial: { count: DECLARATIONS_MAX_PER_PHASE, lastAt: at } };
      record.contextWrapup = {
        sessionId: steer === 'another-session' ? 'sess-earlier' : 'sess-p',
        at, context: 610_000, window: 1_000_000, delivered: steer !== 'not-delivered', attempts: 5,
      };
      fileOutcome(request, { phase: 1, status: 'partial', reason: 'context', session_id: 'sess-p' });
      return ok('sess-p');
    }
    r.markDone(1);
    return ok('sess-q');
  };
  const instance = new Runner({
    scriptsDir: r.scripts, spawn, verificationText: () => '`true`',
    onEvent: (event, data) => events.push({ event, data: data as Record<string, unknown> }),
  });
  await instance.start({ slug: 'demo', root: r.root, onlyPhases: [1], autoRecover: true } as never);
  await instance.wait();
  const journalled = (name: string) => events
    .filter((e) => e.event === 'run:journal' && e.data.event === name)
    .map((e) => (e.data.data ?? {}) as Record<string, unknown>);
  return { r, instance, calls: () => calls, journalled };
}

test('QB-4: the wrap-up steer\'s own `partial --reason context` is acted on uncounted, even at the cap', async () => {
  const h = await wrapUpAtTheCap('delivered');
  try {
    assert.deepEqual(h.journalled('phase.declaration-uncounted'),
      [{ status: 'partial', why: 'console-asked', sessionId: 'sess-p' }]);
    assert.deepEqual(h.journalled('phase.declaration-refused'), [], 'the console asked for it — it is never refused');
    const record = h.instance.current()!.phases['1'];
    assert.equal(record.declarations?.partial?.count, DECLARATIONS_MAX_PER_PHASE, 'the ledger did not move');
    assert.ok(record.contextWrapup?.answeredAt, 'one steer buys one uncounted partial');
    assert.equal(h.calls(), 2, 'the partial was acted on: the phase boarded again');
    assert.equal(record.status, 'done');
  } finally { h.r.cleanup(); }
});

test('QB-4: the same partial with no delivered steer — or from a session the steer never reached — is counted, and refused at the cap', async () => {
  for (const steer of ['not-delivered', 'another-session'] as const) {
    const h = await wrapUpAtTheCap(steer);
    try {
      assert.deepEqual(h.journalled('phase.declaration-uncounted'), [], steer);
      const refused = h.journalled('phase.declaration-refused');
      assert.equal(refused.length, 1, steer);
      assert.equal(refused[0].why, 'cap', steer);
      assert.equal(h.calls(), 1, `${steer}: nothing boarded on a refused word`);
      const state = h.instance.current()!;
      assert.equal(state.phases['1'].status, 'parked', steer);
      assert.equal(state.recoveries?.['1']?.errand?.situation, DECLARATION_CAP_SITUATION, steer);
    } finally { h.r.cleanup(); }
  }
});
