/**
 * An answered needs-human step lifts its park at once (steady-console phase
 * 22, #576).
 *
 * The hub's `catalog-autopilot-and-ui-fixes` run `d11854dba028`: phase 3
 * declared `needs-human` at 13:47:56Z while phase 1's verification was live,
 * so the run parked and read `halting`. The owner answered at 14:12:36Z —
 * `phase.human-step-answered`, `phase.resume-pressed`,
 * `phase.declaration-consumed`, `phase.board-at-boundary` — and the run stayed
 * `halting` until phase 1 ended at 15:04:47Z; phase 3 boarded 52 minutes after
 * the answer, on disjoint scopes. The second time the run was still `halting`
 * when the issue was filed, and `resume` refused it.
 *
 * AL-1  the road back's board-at-boundary on a live run lifts the park the
 *       answered phase raised: the run reads `running` at once, journals
 *       `run.park-lifted {why}`, and the answered phase re-boards while its
 *       sibling is still live — carrying the person's answer in its prompt
 * AL-2  a park another phase raised is not lifted by a press on this one
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { tempDir } from './verb-harness.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { Runner } = await import('../server/runner/runner.ts');
const { Scheduler } = await import('../server/runner/scheduler.ts');
const { journalFile } = await import('../server/runner/run-paths.ts');
const { rememberAnsweredStep } = await import('../server/runner/state.ts');
const { pressActor } = await import('../server/actor.ts');
type SpawnFn = import('../server/runner/spawn.ts').SpawnFn;

const SLUG = 'demo';

/** Phases 1 and 3 on disjoint scopes, each ready until its line is in done.txt. */
function library() {
  const root = tempDir('al-root');
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', SLUG), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', `${SLUG}.md`), `---\nslug: ${SLUG}\n---\n# ${SLUG}\n`);
  writeFileSync(join(root, '.gitignore'), 'done.txt\n');
  const doneFile = join(root, 'done.txt');
  writeFileSync(doneFile, '');
  const scripts = join(root, 'scripts');
  mkdirSync(scripts);
  const script = (name: string, body: string) => { writeFileSync(join(scripts, name), body, 'utf8'); chmodSync(join(scripts, name), 0o755); };
  script('phase-graph.sh', `#!/usr/bin/env bash
set -u
shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    done=""; ready=""
    for p in 1 3; do
      if grep -qx "$p" "${doneFile}"; then done="$done,$p"; else ready="$ready,$p"; fi
    done
    echo "done: \${done#,}"; echo "ready: \${ready#,}"; echo "waiting:" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) echo "clear" ;;
  *) echo "" ;;
esac
`);
  script('phase-lock.sh', '#!/bin/bash\necho free\nexit 0\n');
  for (const name of ['next-phase-prompt.sh', 'new-handoff.sh']) script(name, '#!/usr/bin/env bash\nexit 0\n');
  script('validate.sh', '#!/bin/bash\necho ok\nexit 0\n');
  const git = (args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, encoding: 'utf8' });
  git(['init', '-q']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
  return { root, scripts, doneFile };
}

type Line = { event: string; phase?: number; data: Record<string, unknown> };
const journal = (root: string, runId: string): Line[] => readFileSync(journalFile(root, SLUG, runId), 'utf8')
  .split('\n').filter(Boolean).map((line) => JSON.parse(line));

async function until(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  for (let waited = 0; !ok(); waited += 20) {
    if (waited > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const success = (sessionId: string) => ({
  signal: { subtype: 'success' as const, code: 0, text: '' }, sessionId, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] as string[],
});

test('AL-1 (#576): the answer lifts the park the answered phase raised — the run drives at once and the phase re-boards beside its live sibling', async () => {
  const { root, scripts, doneFile } = library();
  const order: number[] = [];
  const prompts: string[] = [];
  let releaseSibling: () => void = () => {};
  const sibling = new Promise<void>((resolve) => { releaseSibling = resolve; });
  const scheduler = new Scheduler({ max: 4, locks: () => [] });
  const spawn = async (request: Parameters<SpawnFn>[0]) => {
    const phase = Number(request.env?.PE_PHASE ?? /BOOT phase (\d+)/.exec(request.prompt)?.[1] ?? 0);
    order.push(phase);
    if (phase === 1) {
      // Phase 1's long verification — the live sibling the park drained behind.
      await sibling;
    } else if (phase === 3 && order.filter((p) => p === 3).length === 1) {
      prompts.push(request.prompt);
      const file = request.env!.PE_OUTCOME_FILE!;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({
        version: 1, slug: SLUG, phase: 3, status: 'needs-human', needs: 'permission',
        reason: 'a force-with-lease push of its own web-console branch needs a person', written_at: new Date().toISOString(), session_id: 'sid-3a',
      }));
      return success('sid-3a');
    } else if (phase === 3) {
      prompts.push(request.prompt);
    }
    writeFileSync(doneFile, `${phase}\n`, { flag: 'a' });
    return success(`sid-${phase}-${order.length}`);
  };
  const runner = new Runner({
    scriptsDir: scripts, spawn, scheduler,
    phaseScope: (_slug: string, phase: number) => (phase === 1 ? ['trade'] : ['web-console']),
    verificationText: () => '- `true`',
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
  } as never);
  try {
    const state = await runner.start({ slug: SLUG, root, autonomy: 'keep-going', maxParallel: 2 } as never);
    // The park: phase 3 asked a person while phase 1 is live, so the run drains.
    // …and phase 3's lane has left, as the road back waits for it (`laneHeld`).
    await until('the run to park behind its live sibling', () => runner.current()?.status === 'halting' && !runner.laneHeld(3));
    assert.equal(runner.current()?.halt?.kind, 'needs-human');
    assert.equal(runner.current()?.halt?.phase, 3);
    // The person answers: the service keeps the answer on the phase (#578)
    // and the road back presses board-at-boundary on the live run.
    rememberAnsweredStep(runner.current()!.phases['3']!, {
      id: 'step-2e179edc41ac', title: 'Push web-console with --force-with-lease', option: 'allow', label: 'Allow it',
      note: 'push it — the branch is yours', at: new Date().toISOString(), by: 'owner',
    });
    const actor = pressActor({ by: 'owner', via: 'api', origin: 'local', remoteUser: null });
    const out = await runner.boardAtBoundary(3, { instruction: 'The owner answered: Allow it — push it.', actor });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(runner.current()?.status, 'running', 'the run drives again the moment the step is answered');
    assert.equal(runner.current()?.halt ?? null, null);
    const lifted = journal(root, state.id).find((line) => line.event === 'run.park-lifted');
    assert.ok(lifted, 'run.park-lifted is journalled');
    assert.equal(lifted!.phase, 3);
    assert.equal(lifted!.data.kind, 'needs-human');
    assert.equal(lifted!.data.why, 'the step that parked it was answered');
    // Phase 3 re-boards while phase 1 is STILL live — never after it.
    await until('phase 3 to re-board beside its live sibling', () => order.filter((p) => p === 3).length === 2);
    assert.deepEqual(order.filter((p) => p === 1), [1], 'phase 1 never settled before phase 3 re-boarded');
    assert.match(prompts[1] ?? '', /ANSWERS A PERSON GAVE THIS PHASE/);
    assert.match(prompts[1] ?? '', /“Push web-console with --force-with-lease” \(step step-2e179edc41ac\) — they chose Allow it · owner, .*their words: “push it — the branch is yours”/);
    assert.doesNotMatch(prompts[0] ?? '', /ANSWERS A PERSON GAVE THIS PHASE/, 'no answers, no block');
    releaseSibling();
    await runner.wait();
    assert.equal(runner.current()?.status, 'finished', JSON.stringify({ status: runner.current()?.status, halt: runner.current()?.halt }));
  } finally {
    releaseSibling();
    runner.stop?.();
    scheduler.close();
  }
});

test('AL-2 (#576): a press on another phase leaves a park it did not raise standing', async () => {
  const { root, scripts, doneFile } = library();
  let releaseSibling: () => void = () => {};
  const sibling = new Promise<void>((resolve) => { releaseSibling = resolve; });
  const scheduler = new Scheduler({ max: 4, locks: () => [] });
  let threes = 0;
  const spawn = async (request: Parameters<SpawnFn>[0]) => {
    const phase = Number(request.env?.PE_PHASE ?? /BOOT phase (\d+)/.exec(request.prompt)?.[1] ?? 0);
    if (phase === 1) {
      await sibling;
      writeFileSync(doneFile, '1\n', { flag: 'a' });
      return success('sid-1');
    }
    threes += 1;
    const file = request.env!.PE_OUTCOME_FILE!;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({
      version: 1, slug: SLUG, phase: 3, status: 'needs-human', needs: 'permission', reason: 'a person must say',
      written_at: new Date().toISOString(), session_id: 'sid-3',
    }));
    return success('sid-3');
  };
  const runner = new Runner({
    scriptsDir: scripts, spawn, scheduler,
    phaseScope: (_slug: string, phase: number) => (phase === 1 ? ['trade'] : ['web-console']),
    verificationText: () => '- `true`',
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
  } as never);
  try {
    await runner.start({ slug: SLUG, root, autonomy: 'keep-going', maxParallel: 2 } as never);
    await until('the park', () => runner.current()?.status === 'halting' && !runner.laneHeld(3));
    const lift = (runner as unknown as { liftAnsweredPark(phase: number, by?: string): boolean }).liftAnsweredPark(1, 'owner');
    assert.equal(lift, false, 'phase 1 did not raise the park');
    assert.equal(runner.current()?.status, 'halting');
    assert.equal(runner.current()?.halt?.phase, 3);
    assert.equal(threes, 1);
  } finally {
    releaseSibling();
    await runner.wait();
    runner.stop?.();
    scheduler.close();
  }
});
