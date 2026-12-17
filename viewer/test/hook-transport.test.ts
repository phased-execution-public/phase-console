/**
 * A hook the console serves, failing in transit (steady-console phase 9, #536).
 *
 * Seven tool calls in five runs were refused with the CLI's
 * `PreToolUse:Edit hook error: [http://127.0.0.1:4123/hooks/pre-tool-use]:
 * failed; blocking because onFailure is "block" read ECONNRESET` — each in
 * 0–27 ms, the shape of a client reusing a kept-alive socket this server had
 * just closed (Node's default `keepAliveTimeout` is 5 s). The console then
 * recorded each one as a DENIAL: `phase.hook` `error`, and from the turn's
 * ledger a `phase.permission-denied` and an `allow-list` wall (run
 * `cf8f2712ffc5` seq 16624–16625; run `31dff96739aa` seq 1215).
 *
 *   HK-1 a spawned console answers every `/hooks/*` request — a 401, a
 *        refusal at the gate, a path nothing serves — with `connection:
 *        close`, so a hook's socket is never reused; every other client keeps
 *        its socket for 65 s (`keep-alive: timeout=65`), `headersTimeout` above it.
 *   HK-2 the lane: a call the transport failure blocked journals
 *        `phase.hook-transport-error {tool, hook, error, toolUseId}`, and no
 *        `phase.tool-refused`, no `phase.permission-denied` (though the ledger
 *        lists it), no wall, and no `phase.hook` `error`; a hook's own refusal
 *        is still its `error`.
 *   HK-3 the reader's reading: both spellings the CLI has used (the error after
 *        a space, after a newline), and never a guard's own block.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { Agent, request, type IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { VIEWER_DIR } from '../server/config.ts';
import { hookTransportOf } from '../server/runner/spawn.ts';
import { frames, journalled, scriptedLane, until } from './scripted-lane.ts';
import { endConsoles, spawnConsole } from './spawn-console.ts';

type Reply = { status: number; headers: IncomingHttpHeaders; reused: boolean };

/** One request over `agent`: its status, its headers, and whether it rode a socket an earlier one used. */
function ask(
  port: number, path: string, agent: Agent,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers ?? {}, agent }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, reused: req.reusedSocket }));
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`${path} did not answer in 10 s`)));
    req.end(opts.body);
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

async function up(port: number, agent: Agent, tries = 1200): Promise<boolean> { // ~60 s, as access.test.ts waits
  for (let i = 0; i < tries; i++) {
    try { if ((await ask(port, '/api/state', agent)).status === 200) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * HK-1 — the listener: a hook's socket is never reused
 * ------------------------------------------------------------------ */

test('HK-1 (#536): every /hooks/* answer of a spawned console closes its socket, and every other client keeps one for 65 s', async (t) => {
  const port = await freePort();
  const { child, box } = spawnConsole(VIEWER_DIR, port);
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(async () => { agent.destroy(); await endConsoles(box, [child]); });
  if (!await up(port, agent)) assert.fail('the console did not come up');

  // Any other client: its socket kept, for 65 s.
  const first = await ask(port, '/api/state', agent);
  const again = await ask(port, '/api/state', agent);
  assert.equal(first.status, 200);
  assert.equal(String(first.headers.connection).toLowerCase(), 'keep-alive');
  assert.equal(first.headers['keep-alive'], 'timeout=65', 'keepAliveTimeout is 65 s');
  assert.equal(again.reused, true, 'and a second request rides the same socket');

  const hooks: [what: string, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string }][] = [
    ['a pre-tool-use call with no run armed', '/hooks/pre-tool-use', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer nope' }, body: '{}',
    }],
    ['a declaration probe that names nothing', '/hooks/declaration', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }],
    ['a hook path nothing serves', '/hooks/nothing-here', { method: 'POST', body: '{}' }],
    ['a refusal at the gate', '/hooks/pre-tool-use', { method: 'POST', headers: { Host: 'attacker.example' }, body: '{}' }],
  ];
  for (const [what, path, opts] of hooks) {
    const answer = await ask(port, path, agent, opts);
    assert.ok(answer.status >= 200, `${what}: answered`);
    assert.equal(String(answer.headers.connection).toLowerCase(), 'close', `${what}: connection: close (${answer.status})`);
    assert.equal(answer.headers['keep-alive'], undefined, `${what}: no keep-alive offered`);
    const next = await ask(port, path, agent, opts);
    assert.equal(next.reused, false, `${what}: the next hook call opens a fresh socket`);
  }

  // `headersTimeout` stays above `keepAliveTimeout` — what the listener is
  // built with, since no request can show it without waiting 66 s.
  const index = readFileSync(join(VIEWER_DIR, 'server', 'index.ts'), 'utf8');
  assert.match(index, /^server\.keepAliveTimeout = 65_000;$/m);
  assert.match(index, /^server\.headersTimeout = 66_000;$/m);
});

/* ------------------------------------------------------------------ *
 * HK-2 — the lane: a transport failure is not a denial
 * ------------------------------------------------------------------ */

const EDIT_INPUT = { file_path: '/abs/repo/src/a.ts', old_string: 'a', new_string: 'b' };
/** CLI 2.1.339's spelling — the error after a newline (run `31dff96739aa`, 2026-12-08). */
const RESET = 'PreToolUse:Edit hook error: [http://127.0.0.1:4123/hooks/pre-tool-use]: failed; blocking because onFailure is "block"\nread ECONNRESET';
/** A hook's OWN refusal: the guard said no, in its words. */
const GUARD_BLOCK = 'PreToolUse:Bash hook error: [bash /abs/repo/scripts/guard-hook.sh]: BLOCKED: --no-verify is not allowed.';

test('HK-2 (#536): a call the hook transport failed is journalled phase.hook-transport-error — never a refusal, a denial, a wall or a hook error — and a hook\'s own block still is its error', async () => {
  const lane = await scriptedLane();
  const { child, sessionId, runner, request, events } = lane;
  try {
    const hookError = (name: string) => ({
      type: 'system', subtype: 'hook_response', session_id: sessionId,
      hook_name: name, hook_event: 'PreToolUse', outcome: 'error', exit_code: 1, output: '', stdout: '', stderr: '',
    });
    const hookSuccess = (name: string) => ({ ...hookError(name), outcome: 'success', exit_code: 0 });

    // The measured order (run cf8f2712ffc5, seq 88444–88448): the guard's
    // success, the console's hook's error, the blocked result.
    child.say(frames.call(sessionId, 'toolu_reset', 'Edit', EDIT_INPUT));
    child.say(hookSuccess('PreToolUse:Edit'));
    child.say(hookError('PreToolUse:Edit'));
    child.say(frames.result(sessionId, 'toolu_reset', RESET));
    // A hook's own refusal, for contrast: its error stands.
    child.say(frames.call(sessionId, 'toolu_guard', 'Bash', { command: 'git commit --no-verify -m x' }));
    child.say(hookError('PreToolUse:Bash'));
    child.say(frames.result(sessionId, 'toolu_guard', GUARD_BLOCK));
    await until('the runner never read both results', () => lane.read('tool-result').length === 2);

    // The turn's ledger lists the blocked call, as the CLI does (run 31dff96739aa seq 1215).
    const outcome = request.env!.PE_OUTCOME_FILE!;
    writeFileSync(outcome, JSON.stringify({
      version: 1, slug: 'demo', phase: 1, status: 'blocked', needs: 'external', reason: 'the test ends the lane here',
      watch: [], written_at: new Date().toISOString(), session_id: sessionId,
    }));
    child.say(frames.turnEnd(sessionId, {
      permission_denials: [{ tool_name: 'Edit', tool_use_id: 'toolu_reset', tool_input: EDIT_INPUT }],
    }));
    child.end(0);
    await runner.wait();

    assert.deepEqual(journalled(events, 'phase.hook-transport-error').map(({ phase: _phase, ...row }) => row), [{
      tool: 'Edit', hook: 'PreToolUse:Edit', error: 'ECONNRESET', toolUseId: 'toolu_reset',
    }], 'the transport failure, journalled as one');
    assert.deepEqual(journalled(events, 'phase.tool-refused'), [], 'not a refusal');
    assert.deepEqual(journalled(events, 'phase.permission-denied'), [], 'not a denial, though the ledger listed it');
    assert.deepEqual(runner.current()!.phases['1']!.walls ?? [], [], 'not a wall');
    const hooks = journalled(events, 'phase.hook').map((row) => `${row.name} ${row.outcome}`);
    assert.ok(!hooks.includes('PreToolUse:Edit error'), `the transport's error is not phase.hook's: ${hooks.join(', ')}`);
    assert.ok(hooks.includes('PreToolUse:Edit success'));
    assert.ok(hooks.includes('PreToolUse:Bash error'), 'a hook\'s own refusal is still its error');
  } finally {
    lane.close();
  }
});

/* ------------------------------------------------------------------ *
 * HK-3 — the reader's reading
 * ------------------------------------------------------------------ */

test('HK-3 (#536): the reader knows a hook\'s transport failure in both spellings, and never takes a guard\'s block for one', () => {
  assert.deepEqual(hookTransportOf(RESET), { hook: 'PreToolUse:Edit', url: 'http://127.0.0.1:4123/hooks/pre-tool-use', error: 'ECONNRESET' });
  assert.deepEqual(
    hookTransportOf('PreToolUse:Bash hook error: [http://127.0.0.1:4130/hooks/pre-tool-use]: failed; blocking because onFailure is "block" read ECONNRESET'),
    { hook: 'PreToolUse:Bash', url: 'http://127.0.0.1:4130/hooks/pre-tool-use', error: 'ECONNRESET' },
    'the error after a space (CLI 2.1.2xx, the hub\'s seven)');
  assert.equal(hookTransportOf('PreToolUse:Edit hook error: [http://127.0.0.1:4123/hooks/pre-tool-use]: failed; blocking because onFailure is "block" socket hang up')?.error,
    'socket hang up', 'an error with no code is kept in its words');
  assert.equal(hookTransportOf(GUARD_BLOCK), null, 'a guard\'s block is its answer');
  assert.equal(hookTransportOf('Claude requested permissions to use Bash, but you haven\'t granted it yet.'), null);
});
