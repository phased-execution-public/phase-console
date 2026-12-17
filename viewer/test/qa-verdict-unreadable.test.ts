/**
 * A QA read nobody answered spends no QA round (#535, steady-console phase 3).
 *
 * Measured on hub 4123 (run cf8f2712ffc5, phase 16): `test-status.md` had held
 * `| 16 | pass |` for an hour when the phase finished, and `maybeQaVerdict`
 * boarded a fresh reviewer anyway — its brief opening "your phase has NO
 * recorded verdict" — which claimed the lock, made a QA lane and started a
 * thirty-minute suite while three ready phases waited. The engine call never
 * throws: a dead `--qa-result` came back as `''`, and `''` read as "owed".
 *
 *  - QV-1 a `--qa-result` read that dies (exit 139, no output, both of the
 *    wrapper's tries) boards nothing and journals `phase.qa-session-skipped`
 *    with the read (`unreadable.why: crash-exit`), answering `null`.
 *  - QV-2 one that exits 0 having said nothing — a word `qa_result` never
 *    prints — is the same no round (`why: no-answer`).
 *  - QV-3 a recorded `pass` boards none and skips nothing.
 *  - QV-4 the verdict is read once more immediately before a round boards: a
 *    `pending` that reads `pass` a moment later boards none.
 *  - QV-5 a round that does board carries the word it boarded on:
 *    `phase.qa-session {verdictRead: 'pending'}`.
 *  - QV-6 a regime read that DIES (`--qa-mode`, exit 139) is no round, said
 *    so; one that answers `off` is simply not owed one, and says nothing.
 */

import './state-sandbox.ts';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { setEngineRetryBackoff } from '../server/engine.ts';
import { Runner } from '../server/runner/runner.ts';
import type { SpawnFn, SpawnOutcome } from '../server/runner/spawn.ts';
import { stubRepo, VALIDATE_OK_SH, FREE_LOCK_SH, type StubRepo } from './fixtures/repo.ts';

let restoreRetry = 0;
before(() => { restoreRetry = setEngineRetryBackoff(1); });
after(() => { setEngineRetryBackoff(restoreRetry); });

/**
 * A one-phase plan whose regime is `$S/qamode` and whose `--qa-result` answers
 * the first line of `$S/qa-seq` (consumed), else `$S/qa`: `die` exits 139 with
 * no output, `blank` exits 0 with none, any other word is printed. Every
 * `--qa-result` call is counted in `$S/qa-calls`.
 */
function stubbedPlan(): StubRepo {
  return stubRepo({
    prefix: 'pc-qa-unreadable-',
    state: { qamode: 'on (phase directive: QA: on)', qa: 'pass', 'qa-seq': '', 'qa-calls': '' },
    scripts: ({ state: stub }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
S="${stub}"; mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done"; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --qa-mode)
    m="$(cat "$S/qamode")"
    [ "$m" = die ] && exit 139
    echo "$m" ;;
  --qa-result)
    echo x >> "$S/qa-calls"
    if [ -s "$S/qa-seq" ]; then
      w="$(head -n 1 "$S/qa-seq")"; tail -n +2 "$S/qa-seq" > "$S/qa-seq.next"; mv "$S/qa-seq.next" "$S/qa-seq"
    else w="$(cat "$S/qa")"; fi
    case "$w" in
      die) exit 139 ;;
      blank) exit 0 ;;
      *) echo "$w" ;;
    esac ;;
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

type Spawned = { name?: string; resume?: string; prompt: string };

/** Phase 1 runs to `done` with a recorded `pass` (so the finish's own chase boards nothing), then the test drives the chase. */
async function finishedPhase() {
  const r = stubbedPlan();
  const spawns: Spawned[] = [];
  const spawn: SpawnFn = async (request) => {
    spawns.push({ name: request.name, resume: request.resume, prompt: request.prompt });
    const boot = /BOOT phase (\d+)/.exec(request.prompt);
    if (boot && !/qa-verdict$/.test(request.name ?? '')) { r.markDone(Number(boot[1])); return ok(`sess-p${boot[1]}`); }
    return ok('sess-qa');
  };
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const instance = new Runner({
    scriptsDir: r.scripts, spawn, verificationText: () => '`true`',
    onEvent: (event, data) => events.push({ event, data: data as Record<string, unknown> }),
  });
  await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going' } as never);
  await instance.wait();
  assert.equal(instance.current()?.phases['1']?.status, 'done', 'the fixture: phase 1 finished');
  const set = (name: 'qa' | 'qa-seq' | 'qamode' | 'qa-calls', text: string) => writeFileSync(join(r.state, name), text);
  set('qa-calls', '');
  const chase = () => (instance as unknown as { maybeQaVerdict(phase: number): Promise<string | null> }).maybeQaVerdict(1);
  const journalled = (name: string) => events
    .filter((e) => e.event === 'run:journal' && e.data.event === name)
    .map((e) => (e.data.data ?? {}) as Record<string, unknown>);
  const qaCalls = () => readFileSync(join(r.state, 'qa-calls'), 'utf8').split('\n').filter(Boolean).length;
  return { spawns, chase, journalled, set, qaCalls, cleanup: () => r.cleanup() };
}

test('QV-1: a --qa-result read that dies boards no round and journals the skip with the read', async () => {
  const h = await finishedPhase();
  try {
    const before = h.spawns.length;
    const skippedBefore = h.journalled('phase.qa-session-skipped').length;
    h.set('qa', 'die');
    const answer = await h.chase();
    assert.equal(answer, null, 'a read nobody answered is no verdict — not `pending`, not owed');
    assert.equal(h.spawns.length, before, 'no QA round was boarded on a dead read');
    assert.equal(h.journalled('phase.qa-session').length, 0);
    const skipped = h.journalled('phase.qa-session-skipped').slice(skippedBefore);
    assert.equal(skipped.length, 1, 'the skip is journalled once');
    const unreadable = skipped[0].unreadable as { why?: string; mode?: string; attempts?: number };
    assert.equal(unreadable?.why, 'crash-exit');
    assert.equal(unreadable?.mode, '--qa-result');
    assert.equal(unreadable?.attempts, 2, 'the wrapper tried the dead read twice');
    assert.match(String(skipped[0].reason), /did not answer for --qa-result on phase 1/);
  } finally { h.cleanup(); }
});

test('QV-2: a --qa-result read that exits 0 having said nothing is no round either', async () => {
  const h = await finishedPhase();
  try {
    const before = h.spawns.length;
    h.set('qa', 'blank');
    assert.equal(await h.chase(), null);
    assert.equal(h.spawns.length, before, 'an empty answer is not "owed"');
    const skipped = h.journalled('phase.qa-session-skipped');
    assert.equal((skipped.at(-1)?.unreadable as { why?: string } | undefined)?.why, 'no-answer');
  } finally { h.cleanup(); }
});

test('QV-3: a recorded pass boards no round and skips nothing', async () => {
  const h = await finishedPhase();
  try {
    const before = h.spawns.length;
    const skippedBefore = h.journalled('phase.qa-session-skipped').length;
    h.set('qa', 'pass');
    assert.equal(await h.chase(), 'pass');
    assert.equal(h.spawns.length, before);
    assert.equal(h.journalled('phase.qa-session-skipped').length, skippedBefore);
    assert.equal(h.qaCalls(), 1, 'one read answers it');
  } finally { h.cleanup(); }
});

test('QV-4: the verdict is read again immediately before a round boards — a pass recorded meanwhile boards none', async () => {
  const h = await finishedPhase();
  try {
    const before = h.spawns.length;
    h.set('qa-seq', 'pending\npass\n');
    h.set('qa', 'pass');
    assert.equal(await h.chase(), 'pass');
    assert.equal(h.spawns.length, before, 'the second read saw the pass, so nothing boarded');
    assert.equal(h.qaCalls(), 2);
  } finally { h.cleanup(); }
});

test('QV-5: a round that boards carries the word it boarded on (verdictRead)', async () => {
  const h = await finishedPhase();
  try {
    const before = h.spawns.length;
    h.set('qa', 'pending');
    await h.chase();
    assert.equal(h.spawns.length, before + 1, 'an owed verdict is chased');
    assert.match(h.spawns.at(-1)?.name ?? '', /qa-verdict$/);
    const session = h.journalled('phase.qa-session').at(-1);
    assert.equal(session?.verdictRead, 'pending');
  } finally { h.cleanup(); }
});

test('QV-6: a regime read that dies is no round, said so; a regime of off is not owed one and says nothing', async () => {
  const h = await finishedPhase();
  try {
    const before = h.spawns.length;
    h.set('qa', 'pending');
    h.set('qamode', 'die');
    assert.equal(await h.chase(), null);
    assert.equal(h.spawns.length, before);
    const skipped = h.journalled('phase.qa-session-skipped');
    assert.equal((skipped.at(-1)?.unreadable as { mode?: string } | undefined)?.mode, '--qa-mode');
    assert.equal(h.qaCalls(), 0, 'the verdict is not read when the regime was not');

    const skippedNow = skipped.length;
    h.set('qamode', 'off');
    assert.equal(await h.chase(), null);
    assert.equal(h.spawns.length, before);
    assert.equal(h.journalled('phase.qa-session-skipped').length, skippedNow, 'QA off owes nothing and journals nothing');
  } finally { h.cleanup(); }
});

test('QV-7 (#570): a row reading `-` or `none` is a review owed — the chase boards it, never returns it as the verdict', async () => {
  // `-` is the row nobody filled: its reviewer died with a checkpointed
  // session. The chase read every word but `pending` as "a verdict exists —
  // nothing owed", so the phase finished with no review and nothing asked for one.
  for (const word of ['-', 'none']) {
    const h = await finishedPhase();
    try {
      const before = h.spawns.length;
      h.set('qa', word);
      await h.chase();
      assert.equal(h.spawns.length, before + 1, `a row reading ${word} is chased`);
      assert.match(h.spawns.at(-1)?.name ?? '', /qa-verdict$/);
      assert.equal(h.journalled('phase.qa-session').at(-1)?.verdictRead, word, 'the round carries the word it boarded on');
    } finally { h.cleanup(); }
  }
});
