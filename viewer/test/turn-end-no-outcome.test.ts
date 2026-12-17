/**
 * A turn that ends with a `result` closes the session's input — even when a
 * message the console wrote mid-turn was folded into that turn without an echo
 * (one-pool phase 24, #259).
 *
 * The close rule waits for every tagged operator message to be echoed back
 * (`unecho`). Three sightings showed a message that never is: a steer written
 * while the session was mid-turn — the console's own 60 % wrap-up notice, a
 * watchdog steer — is READ, answered by the turn, and never replayed as a user
 * line. Its tag stayed in `unecho`, so no later `result` could close stdin, and
 * every such turn end cost its lane the idle closer's ten minutes:
 *
 *   ai-builder-v8 P31 (hub, 2026-10-07)          9.5 min idle after "Phase 31 is done"
 *   control-tower P134 (pe-hub, 2026-10-07)      a watchdog steer answered, never echoed
 *   quiet-console P5 / P17 (pe-hub, 2026-10-09/10)  the wrap-up steer, 10 min each
 *
 * The measured CLI says what it did with them: the turn's `result` carries
 * `queued_turn_count`, and `0` means nothing written before it is still
 * waiting. Those tags are drained, and stdin closes at the turn's end — the
 * runner's exit path then reads the outcome file, or its absence.
 *
 *   TE-1  a steer folded into the turn, then `result {queued_turn_count: 0}`:
 *         stdin closes `turn-end` at once, not at the idle closer;
 *   TE-2  `queued_turn_count: 1`: the CLI still holds the message as a turn, so
 *         its tag stays — the input waits for that turn (here, the idle close);
 *   TE-3  a message written AFTER the result was printed is not drained by it.
 *
 * Steady-console phase 15 (#452, N-13) made the rule one pure function,
 * `closeDecision`, and gave it two more inputs:
 *
 *   TE-4  the table — an untagged write older than the grace is drained by
 *         `queued_turn_count: 0` as a mark is; a recorded outcome with `0` closes
 *         over anything still un-echoed; a waker of the session's own holds the
 *         input whatever was recorded, until its ceiling; every deferral names
 *         why (`spawn.close-deferred`'s fields);
 *   TE-5  the baseline note is an operator mark (`markFor('baseline', …)`):
 *         folded into the turn, the result drains it and closes `turn-end`.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { spawnClaude, markFor, closeDecision, structuredDeclares, OPERATOR_MARK, FOLDED_MARK_GRACE_MS } = await import('../server/runner/spawn.ts');
const { frameSteer } = await import('../server/runner/runner-core.ts');
const { frameBaselineNote } = await import('../server/runner/runner-attempt.ts');
import type { CloseInput, SpawnHandle, StreamEvent } from '../server/runner/spawn.ts';

/**
 * A `claude` that answers its boot turn after `PC_RESULT_AFTER_MS`, reads (and
 * never echoes) whatever arrives meanwhile, and reports `PC_QUEUED` as the
 * result's `queued_turn_count`. It ends when its input does.
 */
const STUB = `#!/usr/bin/env node
'use strict';
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sid = '11111111-2222-3333-4444-555555555555';
say({ type: 'system', subtype: 'init', session_id: sid, model: 'stub-1', tools: [] });
let lines = 0;
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    lines += 1;
    if (lines !== 1) continue;
    setTimeout(() => {
      say({ type: 'assistant', session_id: sid, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'Phase 31 is done: every Verification line passed.' }] } });
      say({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', num_turns: 4, total_cost_usd: 0.01,
            queued_turn_count: Number(process.env.PC_QUEUED || 0), session_id: sid, result: 'done' });
    }, Number(process.env.PC_RESULT_AFTER_MS || 800));
  }
});
process.stdin.on('end', () => process.exit(0));
setInterval(() => {}, 1000);
`;

function bench(): { env: NodeJS.ProcessEnv; dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'pc-turn-end-'));
  writeFileSync(join(dir, 'claude'), STUB, 'utf8');
  chmodSync(join(dir, 'claude'), 0o755);
  return { dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` }, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const steer = (id: string) => frameSteer('your context is 601k tokens of a 1M window (60 %) — wrap up now', markFor('steer', id));
const baselineNote = (id: string) => frameBaselineNote({
  at: new Date().toISOString(), tree: null, head: null, concurrent: true,
  commands: [{ command: 'npm test', ok: false, code: 1, failures: ['suite › test A'] }],
} as never, markFor('baseline', id));

async function session(opts: { queued: number; idleCloseMs: number; sendAt: 'mid-turn' | 'after-result'; note?: (id: string) => string }) {
  const note = opts.note ?? steer;
  const b = bench();
  const events: StreamEvent[] = [];
  let handle: SpawnHandle | null = null;
  const started = Date.now();
  try {
    await spawnClaude({
      prompt: 'BOOT phase 31',
      cwd: b.dir,
      env: { ...b.env, PC_QUEUED: String(opts.queued), PC_RESULT_AFTER_MS: String(FOLDED_MARK_GRACE_MS + 600) },
      idleCloseMs: opts.idleCloseMs,
      onHandle: (h) => {
        handle = h;
        if (opts.sendAt === 'mid-turn') setTimeout(() => handle!.send(note('d38ec662')), 50);
      },
      onEvent: (event) => {
        events.push(event);
        if (event.kind === 'result' && opts.sendAt === 'after-result') handle!.send(note('bf454714'));
      },
    });
  } finally {
    b.cleanup();
  }
  const closed = events.find((e) => e.kind === 'input-closed') as { cause: string } | undefined;
  return { cause: closed?.cause ?? null, ms: Date.now() - started };
}

test('TE-1: a steer folded into the turn does not hold the input open — the result closes it at once (#259)', async () => {
  const { cause, ms } = await session({ queued: 0, idleCloseMs: 60_000, sendAt: 'mid-turn' });
  assert.equal(cause, 'turn-end', 'closed by the turn’s end, not the idle closer');
  assert.ok(ms < 20_000, `closed in ${ms} ms — the idle closer would have waited a minute`);
});

test('TE-2: a message the CLI still holds queued keeps its tag — the input waits for that turn', async () => {
  const { cause } = await session({ queued: 1, idleCloseMs: 400, sendAt: 'mid-turn' });
  assert.equal(cause, 'idle', 'nothing drained: only the idle closer ends it here');
});

test('TE-3: a message written after the result was printed is not drained by that result', async () => {
  const { cause } = await session({ queued: 0, idleCloseMs: 400, sendAt: 'after-result' });
  assert.equal(cause, 'idle');
});

/* ------------------------------------------------------------------ *
 * TE-4 — the close rule, one pure function (steady-console phase 15)
 * ------------------------------------------------------------------ */

const AGED = FOLDED_MARK_GRACE_MS + 100;
const YOUNG = FOLDED_MARK_GRACE_MS - 100;
const input = (over: Partial<CloseInput>): CloseInput => ({
  newTurn: true, queuedTurns: 0, unecho: [], holding: false, holdExpired: false, declared: false, ...over,
});

test('TE-4: closeDecision — an untagged write older than the grace is drained by queued 0, as a mark is (#452)', () => {
  const drained = closeDecision(input({ untaggedAgeMs: AGED }));
  assert.equal(drained.cause, 'turn-end');
  assert.equal(drained.untaggedDrained, true);
  // Too young to have been read before the result: held, and the deferral says why.
  const young = closeDecision(input({ untaggedAgeMs: YOUNG }));
  assert.equal(young.cause, 'idle');
  assert.equal(young.deferred?.wroteUntagged, true);
  // The CLI still holds a turn: nothing it read is vouched for.
  const queued = closeDecision(input({ queuedTurns: 1, untaggedAgeMs: AGED }));
  assert.deepEqual([queued.cause, queued.untaggedDrained, queued.deferred?.queuedTurns], ['idle', false, 1]);
  // No count at all: the same — and the deferral reads `null`.
  const unsaid = closeDecision(input({ queuedTurns: undefined, untaggedAgeMs: AGED }));
  assert.deepEqual([unsaid.cause, unsaid.deferred?.queuedTurns], ['idle', null]);
  // An aborted turn only stopped.
  assert.equal(closeDecision(input({ aborted: true, untaggedAgeMs: AGED })).cause, 'idle');
});

test('TE-4: closeDecision — marks drain on age, and every deferral names what held it', () => {
  const both = closeDecision(input({ unecho: [{ mark: 'steer:aaaa1111', ageMs: AGED }, { mark: 'msg:bbbb2222', ageMs: YOUNG }] }));
  assert.deepEqual(both.drained, ['steer:aaaa1111']);
  assert.equal(both.cause, 'idle');
  assert.deepEqual(both.deferred, { wroteUntagged: false, unecho: ['msg:bbbb2222'], holding: false, queuedTurns: 0, declared: false });
  assert.equal(closeDecision(input({ unecho: [{ mark: 'steer:aaaa1111', ageMs: AGED }] })).cause, 'turn-end');
});

test('TE-4: closeDecision — a recorded outcome with queued 0 closes over anything un-echoed; without the count it does not (N-13)', () => {
  const said = closeDecision(input({ declared: true, untaggedAgeMs: YOUNG, unecho: [{ mark: 'relay:cccc3333', ageMs: YOUNG }] }));
  assert.equal(said.cause, 'turn-end', 'the phase said its word and the CLI holds no turn');
  assert.equal(said.deferred, undefined);
  const unvouched = closeDecision(input({ declared: true, queuedTurns: undefined, unecho: [{ mark: 'relay:cccc3333', ageMs: AGED }] }));
  assert.equal(unvouched.cause, 'idle', 'a write the CLI may still answer keeps the input');
  assert.equal(unvouched.deferred?.declared, true);
});

test('TE-4: closeDecision — a waker of the session\'s own holds the input, recorded outcome or not, until its ceiling', () => {
  for (const declared of [false, true]) {
    const held = closeDecision(input({ holding: true, declared }));
    assert.deepEqual([held.cause, held.hold, held.deferred?.holding], ['idle', true, true], `declared ${declared}`);
  }
  assert.equal(closeDecision(input({ holding: true, holdExpired: true })).cause, 'background-ceiling');
  assert.equal(closeDecision(input({ holding: false, holdExpired: true })).cause, 'turn-end');
});

test('TE-4: closeDecision — a repeated result and a conversation decide no close, but still drain', () => {
  const repeat = closeDecision(input({ newTurn: false, unecho: [{ mark: 'steer:aaaa1111', ageMs: AGED }], untaggedAgeMs: AGED }));
  assert.deepEqual([repeat.cause, repeat.drained, repeat.untaggedDrained], [null, ['steer:aaaa1111'], true]);
  assert.equal(closeDecision(input({ conversation: true, declared: true })).cause, null);
});

test('TE-4: structuredDeclares — a status other than none is a recorded outcome', () => {
  assert.equal(structuredDeclares({ status: 'waiting-external' }), true);
  assert.equal(structuredDeclares({ status: 'none' }), false);
  assert.equal(structuredDeclares({ status: '' }), false);
  assert.equal(structuredDeclares(undefined), false);
  assert.equal(structuredDeclares('complete'), false);
});

/* ------------------------------------------------------------------ *
 * TE-5 — the baseline note is an operator mark (#452)
 * ------------------------------------------------------------------ */

test('TE-5: the baseline note carries a baseline mark the close rule knows', () => {
  const note = baselineNote('0a1b2c3d');
  assert.match(note, /^\[\[baseline:0a1b2c3d\]\]/);
  assert.deepEqual(OPERATOR_MARK.exec(note)?.slice(1, 3), ['baseline', '0a1b2c3d']);
});

test('TE-5: a baseline note folded into the turn does not hold the input open — the result closes it at once', async () => {
  const { cause, ms } = await session({ queued: 0, idleCloseMs: 60_000, sendAt: 'mid-turn', note: baselineNote });
  assert.equal(cause, 'turn-end', 'closed by the turn’s end, not the idle closer');
  assert.ok(ms < 20_000, `closed in ${ms} ms`);
});
