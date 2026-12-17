/**
 * The Stop hook's handoff lint (steady-console phase 4, #496).
 *
 * A session leaving a handoff was let go whatever the handoff read: the
 * console's post-finish lint found the missing boot section after the session
 * had gone, halted the run `plan-lint`, and the fix took a new session. The
 * Stop hook now runs `validate.sh <slug> --phase N` — the phase's own handoff,
 * never the whole plan's lint — on every exit that leaves a handoff (the board
 * done with no QA owed, or a declared `complete`, `partial`,
 * `waiting-external`, `blocked` or `needs-human`), and holds the session ONCE
 * with the failing lines: after `refuseExit` and the fast gate, never under
 * `stop_hook_active`, and never on a check that could not run.
 *
 * The runner is real and so is `validate.sh`, over a two-phase plan in a temp
 * root; the service is real; only the board and the QA regime are stubbed, as
 * `hook-decisions.test.ts` stubs them.
 */

import './state-sandbox.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { SKILL_DIR } from '../server/config.ts';
import { recent } from '../server/log.ts';
import { Runner } from '../server/runner/runner.ts';
import { outcomeFileFor } from '../server/runner/outcome.ts';
import { handoffLintFix, handoffLintRefusal } from '../server/runner/runner-core.ts';
import { Service } from '../server/service.ts';

const flags = {
  port: 0, host: '127.0.0.1', open: false, allowWrites: false,
  scriptsDir: join(SKILL_DIR, 'scripts'),
  logFile: null,
};

type Journalled = { event: string; phase?: number; data?: Record<string, unknown> };
type Decision = { decision?: string; reason?: string };

/** Phase 2's handoff — `depends_on: [1]` agrees with the plan — with or without its boot section. */
function writeHandoff(root: string, opts: { status?: string; boot?: boolean } = {}): void {
  const dir = join(root, 'docs', 'handoffs', 'demo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'phase-02-beta.md'), [
    '---', 'plan: docs/plans/demo.md', 'phase: 2', 'title: beta', `status: ${opts.status ?? 'in-progress'}`,
    'depends_on: [1]', '---', '', '# Phase 2 — Beta', '', '## What this phase did', 'Half of the work.', '',
    ...(opts.boot ? ['## ▶ Start next phase(s)', '', 'Phase 3: the prompt goes here.', ''] : []),
  ].join('\n'), 'utf8');
}

/**
 * A console driving phase 2 of `demo` (the linear fixture, three phases), its
 * session `sess-1` live: a real runner for the handoff lint, the real
 * service's Stop decision over it.
 */
function stage(opts: { scriptsDir?: string; board?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pc-stop-lint-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  copyFileSync(join(SKILL_DIR, 'tests', 'fixtures', 'plans', 'linear.md'), join(root, 'docs', 'plans', 'demo.md'));
  const journal: Journalled[] = [];
  const runner = new Runner({
    scriptsDir: opts.scriptsDir ?? join(SKILL_DIR, 'scripts'),
    spawn: async () => { throw new Error('no session is spawned here'); },
    verificationText: () => '',
    onEvent: (event, data) => { if (event === 'run:journal') journal.push(data as Journalled); },
  });
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  const state = {
    id: 'r-hl', slug: 'demo', root, activePhase: 2,
    phases: { 2: { phase: 2, status: 'running', sessionId: 'sess-1', startedAt, attempts: 1, costUsd: 0 } },
  };
  (runner as unknown as { state: unknown }).state = state;
  const service = new Service(flags as never);
  let lints = 0;
  (service as unknown as { runners: Map<string, unknown> }).runners.set('demo', {
    busy: () => true, current: () => state, note: () => {}, isSpending: () => false,
    stopHandoffLint: (phase: number) => { lints += 1; return runner.stopHandoffLint(phase); },
  });
  (service as unknown as { root: unknown }).root = { ok: true, path: root };
  let board = opts.board ?? 'in-progress';
  (service as unknown as { board: () => Promise<unknown> }).board = async () => ({
    phased: true, states: { 2: board }, done: [], inProgress: [], stuck: [], ready: [], waiting: [], blockedBy: {}, qa: {},
  });
  (service as unknown as { qaMode: () => Promise<{ mode: string }> }).qaMode = async () => ({ mode: 'off' });
  return {
    root, journal, service,
    lints: () => lints,
    board: (word: string) => { board = word; },
    /** Phase 2's session is now `session`. */
    as: (session: string) => { state.phases[2].sessionId = session; },
    /** The session `session` (now phase 2's) declares `status`, as `phase-outcome.sh` writes it. */
    declare: (status: string, session = 'sess-1') => {
      state.phases[2].sessionId = session;
      const file = outcomeFileFor(root, 'demo', state.id, 2);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({
        version: 1, slug: 'demo', phase: 2, status, reason: 'other', written_at: new Date().toISOString(),
      }), 'utf8');
    },
    stop: async (session = 'sess-1', active = false) =>
      await service.decideStop({ session_id: session, stop_hook_active: active }, state.id) as Decision,
    linted: () => journal.filter((line) => line.event === 'phase.handoff-lint').map((line) => line.data ?? {}),
    held: () => recent(400).filter((line) => line.event === 'hook.stop-handoff-lint').length,
  };
}

test('SH-1: a `partial` over a handoff with no boot section is held ONCE with the line, and stops once the section is there', async () => {
  const s = stage();
  try {
    writeHandoff(s.root);
    s.declare('partial');
    const heldBefore = s.held();
    const first = await s.stop();
    assert.equal(first.decision, 'block');
    assert.match(first.reason ?? '', /phase-02-beta\.md: missing the '▶ Start next phase\(s\)' boot section/);
    assert.match(first.reason ?? '', /next-phase-prompt\.sh demo 2/, 'the edit that clears it');
    assert.match(first.reason ?? '', /validate\.sh demo --phase 2/, 'and how to read it again');
    assert.equal(s.held(), heldBefore + 1, '`hook.stop-handoff-lint` is logged');
    const linted = s.linted();
    assert.equal(linted.length, 1);
    assert.equal(linted[0]!.ok, false);
    assert.deepEqual(linted[0]!.lines, ['✗ phase-02-beta.md: missing the \'▶ Start next phase(s)\' boot section']);
    assert.match(String(linted[0]!.summary), /^VALIDATE FAIL: demo phase 2 — 1 handoff problem/);

    // The same session again: let go whatever the handoff reads, and not linted again.
    assert.deepEqual(await s.stop(), {});
    assert.equal(s.lints(), 1, 'the hold comes once per session');

    // The section written, a new session's Stop reads it green and goes.
    writeHandoff(s.root, { boot: true });
    s.declare('partial', 'sess-2');
    assert.deepEqual(await s.stop('sess-2'), {});
    assert.equal(s.linted().at(-1)!.ok, true);
    assert.deepEqual(s.linted().at(-1)!.lines, []);
  } finally { s.service.close(); }
});

test('SH-2: a `complete` exit and a `waiting-external` exit over an in-progress handoff are held the same way, and so is a done board', async () => {
  const s = stage();
  try {
    writeHandoff(s.root, { status: 'in-progress' });
    for (const [status, session] of [['complete', 'sess-c'], ['waiting-external', 'sess-w'], ['blocked', 'sess-b'], ['needs-human', 'sess-n']] as const) {
      s.declare(status, session);
      const held = await s.stop(session);
      assert.equal(held.decision, 'block', `${status} is held`);
      assert.match(held.reason ?? '', /missing the '▶ Start next phase\(s\)' boot section/);
    }
    // The board done (it is read before any declaration): the same hold.
    s.board('done');
    s.as('sess-d');
    const done = await s.stop('sess-d');
    assert.equal(done.decision, 'block', 'a done board leaves a handoff too');
    assert.match(done.reason ?? '', /validate\.sh demo --phase 2/);
  } finally { s.service.close(); }
});

test('SH-3: `no-defect` leaves no handoff, so the lint never runs', async () => {
  const s = stage();
  try {
    writeHandoff(s.root);
    s.declare('no-defect');
    assert.deepEqual(await s.stop(), {});
    assert.equal(s.lints(), 0);
  } finally { s.service.close(); }
});

test('SH-4: `stop_hook_active`, and a check that could not run, let the session go', async () => {
  const s = stage();
  try {
    writeHandoff(s.root);
    s.declare('partial');
    assert.deepEqual(await s.stop('sess-1', true), {}, 'already continuing for a Stop hook');
    assert.equal(s.lints(), 0, 'and the check is not even run');
  } finally { s.service.close(); }

  // validate.sh dies on a signal: no verdict, so no hold.
  const dead = mkdtempSync(join(tmpdir(), 'pc-stop-lint-scripts-'));
  writeFileSync(join(dead, 'validate.sh'), '#!/usr/bin/env bash\nkill -TRAP $$\n', 'utf8');
  chmodSync(join(dead, 'validate.sh'), 0o755);
  const c = stage({ scriptsDir: dead });
  try {
    writeHandoff(c.root);
    c.declare('partial');
    assert.deepEqual(await c.stop(), {}, 'a check that could not run is no evidence');
    const linted = c.linted();
    assert.equal(linted.length, 1);
    assert.equal(linted[0]!.ok, null);
    assert.equal(linted[0]!.why, 'crashed');
  } finally { c.service.close(); }
});

test('SH-5: each handoff-lint line carries the one edit that clears it', () => {
  assert.match(handoffLintFix('✗ phase-02-beta.md: invalid/missing status: \'done\'', 2, 'demo')!, /set `status:` .*complete, in-progress, blocked or pending/);
  assert.match(handoffLintFix('✗ phase-02-beta.md: missing the \'▶ Start next phase(s)\' boot section', 2, 'demo')!, /next-phase-prompt\.sh demo 2/);
  assert.equal(handoffLintFix('✗ phase-02-beta.md: depends_on [3] disagrees with plan graph [1 4]', 2, 'demo'), 'set `depends_on: [1, 4]` in its frontmatter');
  assert.equal(handoffLintFix('✗ phase-02-beta.md: something new', 2, 'demo'), null);
  const reason = handoffLintRefusal(2, 'demo', Array.from({ length: 7 }, (_, i) => `✗ phase-02-beta.md: problem ${i}`));
  assert.match(reason, /problem 0; phase-02-beta\.md: problem 1/);
  assert.match(reason, /problem 4 and 2 more\./);
  assert.match(reason, /This hold comes once/);
});
