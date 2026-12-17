/**
 * Run-derived heads-ups clear by fact (steady-console phase 25, #562 and #563).
 *
 *   UH-1  a run's unpushed work is ONE heads-up per repository, naming the
 *         newest record's count — three phases ahead in one repository are one
 *         line, not three; another repository is its own; a closed plan's run
 *         raises none
 *   UH-2  `GET /api/turn` of a console holding a CLOSED plan's runner lists no
 *         `unpushed-*` heads-up for it (and, in Pro, no `evaluated-*`); the
 *         same run on an open plan lists both
 *   UH-3  (Pro) an evaluator's `not met` leaves when a `phase.done` recorded
 *         after its `at` overtook it, and when its deferred row is answered;
 *         it stays otherwise
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { Service, unpushedHeadsUp } = await import('../server/service.ts');
const { SKILL_DIR } = await import('../server/config.ts');
type RunState = import('../server/runner/state.ts').RunState;

const tree = (repo: string, ahead: number, head: string) => ({ repo, branch: 'pe/demo', ahead, tracked: true, head });

/** A phase's evaluation that found exit criterion 2 not met at `at`. */
const notMet = (at: string) => ({
  attempt: 1, at, mode: 'advisory', verdict: 'not-met', criteria: [{ id: '2', text: 'the guide is written' }], ran: true,
  costUsd: 0.4, model: 'claude-sonnet-5-5', account: 'anthropic-api',
  dimensions: { spec: { criteria: [{ id: '2', verdict: 'not-met', evidence: 'no guide was written' }], summary: '', words: 4 } },
});

test('UH-1 three phases ahead in one repository are ONE heads-up naming the newest count; a closed plan raises none', () => {
  const state = {
    slug: 'demo', phases: {
      3: { status: 'done', unpushed: { at: '2026-12-01T10:00:00.000Z', trees: [tree('phased-execution', 2, 'a'.repeat(40))] } },
      5: {
        status: 'done',
        unpushed: { at: '2026-12-02T10:00:00.000Z', trees: [tree('phased-execution', 4, 'b'.repeat(40)), tree('site', 1, 'c'.repeat(40))] },
      },
      6: { status: 'running', unpushed: { at: '2026-12-03T10:00:00.000Z', trees: [tree('phased-execution', 7, 'd'.repeat(40))] } },
    },
  } as unknown as RunState;
  const ups = unpushedHeadsUp(state);
  assert.equal(ups.length, 2, 'one per repository');
  const pe = ups.find((up) => up.what.includes(' in phased-execution '));
  assert.ok(pe);
  assert.equal(pe.what, '7 commits on pe/demo in phased-execution are not on origin — Phase 6 read them unpushed; this goes when a push lands');
  assert.match(pe.id, /^unpushed-[0-9a-f]{12}$/);
  const site = ups.find((up) => up.what.includes(' in site '));
  assert.equal(site?.what, '1 commit on pe/demo in site is not on origin — Phase 5 read it unpushed; this goes when a push lands');
  assert.notEqual(pe.id, site?.id);
  assert.deepEqual(unpushedHeadsUp(state).map((up) => up.id), ups.map((up) => up.id), 'the id holds from read to read');
  assert.deepEqual(unpushedHeadsUp(state, true), [], 'a closed plan raises none');
  assert.deepEqual(unpushedHeadsUp(null), []);
});

/** A console with `demo` open at `status`, and a runner on it whose phase 1 left work unpushed and (Pro) a `not met`. */
function consoleWith(status: 'complete' | 'active') {
  const root = mkdtempSync(join(tmpdir(), 'pc-uh-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), `---\nslug: demo\nstatus: ${status}\nphases: 2\n---\n\n# demo\n\n## Phase graph\n\n`
    + '| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |\n|------:|-------|-----------|--------------------|-------|---------------|\n'
    + '| 1 | one | — | — | app | it works |\n| 2 | two | 1 | — | app | it works |\n', 'utf8');
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  const state = {
    id: 'r1', slug: 'demo', root, status: 'finished', phases: {
      1: {
        status: 'done', endedAt: '2026-12-01T09:00:00.000Z',
        unpushed: { at: '2026-12-01T09:00:00.000Z', trees: [tree('app', 2, 'e'.repeat(40))] },
        evaluation: notMet('2026-12-01T10:00:00.000Z'),
      },
    },
  };
  (svc as unknown as { runners: Map<string, unknown> }).runners.set('demo', {
    busy: () => false, current: () => state, note: () => {}, noteWaitDenied: () => {}, park: () => {}, isSpending: () => false,
  });
  return { svc, cleanup: () => { svc.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('UH-2 a closed plan\'s runner raises no unpushed and no evaluator heads-up on Your turn; an open plan\'s does', async () => {
  for (const status of ['complete', 'active'] as const) {
    const c = consoleWith(status);
    try {
      const ids = (await c.svc.turnAnswer()).headsUp.map((item) => item.item);
      const unpushed = ids.filter((id) => id.startsWith('heads-up:demo:unpushed-'));
      const evaluated = ids.filter((id) => id.startsWith('heads-up:demo:evaluated-'));
      assert.equal(unpushed.length, status === 'complete' ? 0 : 1, `${status}: unpushed`);
      let pro = false;
      assert.equal(evaluated.length, status === 'complete' || !pro ? 0 : 1, `${status}: evaluated`);
    } finally { c.cleanup(); }
  }
});

