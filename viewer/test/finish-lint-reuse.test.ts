/**
 * The plan lint a finished phase runs once (steady-console phase 48, #685).
 *
 * A phase whose verification passed runs the whole-plan lint (`validate.sh`)
 * before it is done. On a large plan — this one: 48 phases, a 780 KB plan —
 * that lint ran for minutes under load, and the phase's own session had as a
 * rule just run the same lint, on the same plan, at the same engine. #685
 * measured what that cost: a lint killed at its load-scaled ceiling was asked
 * again at once by the engine and twice more by the finish — four 6-minute
 * runs, fifteen minutes of a verified phase in `verifying`, and nothing on the
 * page to say why.
 *
 * Three facts, each held here:
 *  FL-1 a session lint recorded at the key the plan and the engine still
 *       have IS the finish's lint: `validate.sh` is asked for its key, and
 *       nothing else.
 *  FL-2 a key that moved, or no record at all, and the finish lints itself.
 *  FL-3 a lint killed at its limit raises ONE item while the phase reads
 *       `verifying`, waits for the load guard, and is asked once more —
 *       twice in all, never four times.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import './state-sandbox.ts';

const {
  setEngineTimeouts, setEngineLoadProbe, setEngineRetryBackoff, ENGINE_RETRY_BACKOFF_MS,
} = await import('../server/engine.ts');
const { Runner } = await import('../server/runner/runner.ts');
const { buildInbox } = await import('../server/inbox.ts');
import { inboxItemId } from '../shared/attention-model.js';
import type { SpawnFn, SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';
import { stubRepo } from './fixtures/repo.ts';

const PLAN = 'a'.repeat(64);
const ENGINE = 'b'.repeat(64);

/**
 * One phase, a board that reads it done once the session says so, and a
 * `validate.sh` that logs every call, answers `--key` with the plan's key
 * (`state/key`), and — while `state/slow-lint` exists — outlives any ceiling.
 */
function stubbedPlan(): { root: string; scripts: string; state: string } {
  return stubRepo({
    prefix: 'pc-lintreuse-',
    state: { key: `plan=${PLAN} engine=${ENGINE}\n` },
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
set -u
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done" 2>/dev/null; then
      echo "done: 1"; echo "in-progress: "; echo "stuck: "; echo "ready: "; echo "waiting: "
    else
      echo "done: "; echo "in-progress: "; echo "stuck: "; echo "ready: 1"; echo "waiting: "
    fi ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg of $slug" ;;
  --size) echo S ;;
  *) echo "unsupported stub mode: $mode" >&2; exit 2 ;;
esac
`,
      'phase-lock.sh': `#!/usr/bin/env bash
set -u
[ "\${2:-}" = "status" ] && { echo "phase \${3:-?}: free"; exit 0; }
exit 0
`,
      'validate.sh': `#!/usr/bin/env bash
set -u
S="${state}"
echo "$*" >> "$S/validate-calls"
if [ "\${2:-}" = "--key" ]; then cat "$S/key"; exit 0; fi
[ -f "$S/slow-lint" ] && exec sleep 30
echo "VALIDATE OK: $1"
`,
    }),
  });
}

const SESSION_ENDED = '-- the session ended';

/**
 * A session that finishes its phase. With `lint`, it ran the plan lint the way
 * `validate.sh` records one under a console: `VALIDATE OK` at that key, in the
 * file beside the session's outcome file. With `slow`, the lints after it
 * outlive their ceiling — a busy machine, from the finish on.
 */
function session(r: { state: string }, opts: { lint?: { plan: string; engine: string }; slow?: boolean } = {}): SpawnFn {
  return async (request: SpawnRequest): Promise<SpawnOutcome> => {
    writeFileSync(join(r.state, 'done'), '1\n', 'utf8');
    const outcome = request.env?.PE_OUTCOME_FILE;
    if (opts.lint && outcome) {
      const record = outcome.replace(/-outcome\.json$/, '-lint.json');
      mkdirSync(dirname(record), { recursive: true });
      writeFileSync(record, JSON.stringify({
        v: 1, slug: 'demo', ...opts.lint, ok: true, summary: 'VALIDATE OK: demo', at: new Date().toISOString(),
      }), 'utf8');
    }
    if (opts.slow) writeFileSync(join(r.state, 'slow-lint'), '', 'utf8');
    appendFileSync(join(r.state, 'validate-calls'), `${SESSION_ENDED}\n`, 'utf8');
    return {
      signal: { subtype: 'success', code: 0, text: '' },
      sessionId: 'sess-fl', costUsd: 0.01, turns: 2, resultText: 'done',
      durationMs: 10, argv: ['-p', '<prompt>'], injected: 0,
    };
  };
}

/** Every `validate.sh` call the finish made — the ones after the session ended. */
function finishCalls(r: { state: string }): string[] {
  const lines = readFileSync(join(r.state, 'validate-calls'), 'utf8').split('\n').filter(Boolean);
  return lines.slice(lines.lastIndexOf(SESSION_ENDED) + 1);
}

type Events = { event: string; data: Record<string, unknown> }[];

/** The payloads of every journal line with this name — `emit` nests them one deep. */
const journalled = (events: Events, name: string) => events
  .filter((e) => e.event === 'run:journal' && e.data.event === name)
  .map((e) => (e.data.data ?? {}) as Record<string, unknown>);

/** The run's `lint-unfinished` items — a draft's subject never reaches the wire, but its id is minted from it. */
const lintItems = (run: { id: string }) => {
  const id = inboxItemId({ kind: 'stall', slug: 'demo', phase: 1, runId: run.id, subject: 'lint-unfinished' });
  return buildInbox({ runs: [run as never] }).items.filter((item) => item.id === id);
};

test('FL-1: a verified phase whose session linted the same plan at the same engine finishes without a second lint (#685)', async () => {
  const r = stubbedPlan();
  const events: Events = [];
  const instance = new Runner({
    scriptsDir: r.scripts,
    spawn: session(r, { lint: { plan: PLAN, engine: ENGINE } }),
    verificationText: () => '`true`',
    onEvent: (event, data) => events.push({ event, data }),
  });
  await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going' } as never);
  await instance.wait();

  const state = instance.current()!;
  assert.equal(state.phases['1'].status, 'done');
  assert.ok(!state.halt);
  assert.deepEqual(finishCalls(r), ['demo --key'], 'the finish asked validate.sh for its key and ran no lint');
  const reused = journalled(events, 'phase.lint-reused');
  assert.equal(reused.length, 1, 'and says it reused the session\'s');
  assert.equal(reused[0].summary, 'VALIDATE OK: demo');
  assert.equal(reused[0].plan, PLAN.slice(0, 12));
  assert.equal(reused[0].engine, ENGINE.slice(0, 12));
  assert.equal(state.phases['1'].lint?.ok, true);
  assert.equal(state.phases['1'].lint?.reused, true, 'the record keeps where its verdict came from');
  assert.equal(journalled(events, 'phase.lint-unrun').length, 0);
});

test('FL-2: a key that moved since the session linted — the plan, a handoff, the engine — and the finish lints itself', async () => {
  for (const [label, lint] of [
    ['the plan moved', { plan: 'c'.repeat(64), engine: ENGINE }],
    ['the engine moved', { plan: PLAN, engine: 'd'.repeat(64) }],
  ] as const) {
    const r = stubbedPlan();
    const events: Events = [];
    const instance = new Runner({
      scriptsDir: r.scripts,
      spawn: session(r, { lint }),
      verificationText: () => '`true`',
      onEvent: (event, data) => events.push({ event, data }),
    });
    await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going' } as never);
    await instance.wait();

    const state = instance.current()!;
    assert.equal(state.phases['1'].status, 'done', label);
    assert.deepEqual(finishCalls(r), ['demo --key', 'demo'], `${label}: the key read, then the lint`);
    assert.equal(journalled(events, 'phase.lint-reused').length, 0, label);
    assert.equal(state.phases['1'].lint?.reused, undefined, label);
  }
});

test('FL-2: a session that left no lint record — and the finish lints, as it always did', async () => {
  const r = stubbedPlan();
  const events: Events = [];
  const instance = new Runner({
    scriptsDir: r.scripts,
    spawn: session(r),
    verificationText: () => '`true`',
    onEvent: (event, data) => events.push({ event, data }),
  });
  await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going' } as never);
  await instance.wait();

  assert.equal(instance.current()!.phases['1'].status, 'done');
  assert.deepEqual(finishCalls(r), ['demo'], 'no record, no key read: the lint');
  assert.equal(journalled(events, 'phase.lint-reused').length, 0);
});

test('FL-3: a lint killed at its limit raises one item while the phase reads verifying, waits for the load guard, and is asked once more — twice in all (#685)', async () => {
  // A ceiling the stub outlives, at a load that does not stretch it, and no
  // engine back-off to wait through if anything asked again at once.
  const timeouts = setEngineTimeouts({ lint: 1500 });
  const probe = setEngineLoadProbe(() => 0);
  setEngineRetryBackoff(10);
  const r = stubbedPlan();
  const events: Events = [];
  let instance: InstanceType<typeof Runner> | undefined;
  let released = false;
  // The machine is loaded for as long as the lint is held — until the test,
  // having read the page, lets the load fall.
  const holding = (): boolean => !released && Boolean(instance?.current()?.phases['1']?.lintHeld);
  try {
    instance = new Runner({
      scriptsDir: r.scripts,
      spawn: session(r, { slow: true }),
      verificationText: () => '`true`',
      onEvent: (event, data) => events.push({ event, data }),
      machineLoad: () => ({ holding: holding(), reason: 'load 30 on 14 cores' }),
      baselineLoadPollMs: 20,
    });
    await instance.start({ slug: 'demo', root: r.root, autonomy: 'keep-going' } as never);

    const deadline = Date.now() + 60_000;
    while (!instance.current()?.phases['1']?.lintHeld && Date.now() < deadline) await sleep(20);
    const held = instance.current()!;
    const record = held.phases['1'];
    assert.ok(record.lintHeld, 'a killed lint is held for the load, never asked again at once');
    assert.equal(record.status, 'verifying', 'the phase reads verifying while it waits');
    const items = lintItems(held);
    assert.equal(items.length, 1, '…with ONE item that says why — never unseen');
    assert.match(items[0].title, /^demo phase 1 — the plan lint could not finish in \d+ s at load [\d.]+$/i);
    assert.deepEqual(finishCalls(r), ['demo'], 'killed once, and not asked again while the load holds');
    assert.equal(journalled(events, 'phase.lint-held').length, 1);

    rmSync(join(r.state, 'slow-lint'));
    released = true;
    await instance.wait();

    const state = instance.current()!;
    assert.equal(state.phases['1'].status, 'done', 'the retry answered, and the phase finished on it');
    assert.equal(state.phases['1'].lintHeld, undefined, 'the item is withdrawn with the hold');
    assert.equal(lintItems(state).length, 0);
    assert.deepEqual(finishCalls(r), ['demo', 'demo'], 'asked twice in all — never four times');
    const retried = journalled(events, 'phase.lint-retried');
    assert.equal(retried.length, 1);
    assert.equal(retried[0].retried, true);
    assert.equal(retried[0].ok, true);
    assert.equal(retried[0].timedOut, false);
    assert.equal(state.phases['1'].lint?.ok, true);
  } finally {
    released = true;
    setEngineTimeouts(timeouts);
    setEngineLoadProbe(probe);
    setEngineRetryBackoff(ENGINE_RETRY_BACKOFF_MS);
  }
});
