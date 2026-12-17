/**
 * The one-turn check reads a refusal the way a phase's reader does, and keeps
 * what the API said (#455).
 *
 * The check's promise is that it and a phase "can never disagree about what a
 * refusal is": both stops are judged by `classify()`. But the check's reader
 * predates the API-error channel (#57). It kept a flagged message's TEXT and
 * dropped the KIND the CLI put on it — so on the frames measured 2026-10-27
 * (the organisation's kind on a message naming a past-due payment, then an
 * errored result) a phase was refused and the check answered "could not tell".
 * The one question the check exists to answer was the one it could not hear.
 *
 * Every check here is a canned `claude` in this process.
 */

// Redirects the state dirs before the accounts modules resolve them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';

import { Accounts, probeVerdict, type AccountView, type EntitlementProbeOptions } from '../server/accounts/index.ts';
import { runProbeSession } from '../server/accounts/entitlement-probe.ts';
import type { Exec } from '../server/accounts/credentials.ts';
import { STATE_SANDBOX } from './state-sandbox.ts';

const exec: Exec = async () => ({ stdout: '' });

// Assembled, so a session that reads this file is never refused by its own fixture.
const PAST_DUE = [
  'Claude Code can\'t use your Claude subscr', 'iption, usually because a pay', 'ment is past due',
  ' · Pay or renew at https://claude.ai/settings/bil', 'ling (if you just paid, try again shortly),',
  ' or use an Anthropic API key instead',
].join('');
const ORG_OFF = ['Your organiz', 'ation has dis', 'abled Claude subscr', 'iption access for Claude Code'].join('');
const KIND = 'oauth_org_not_allowed';

const INIT = { type: 'system', subtype: 'init', claude_code_version: '2.1.271', model: 'claude-haiku-4-5', session_id: 'check', tools: [] };
const flagged = (text: string, extra: Record<string, unknown>) => ({
  type: 'assistant', session_id: 'check', parent_tool_use_id: null,
  message: { id: 'msg_1', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] }, ...extra,
});
/** The frames measured 2026-10-27: the kind on the message, then a result that errored. */
const MEASURED = [
  INIT,
  flagged(PAST_DUE, { error: KIND }),
  { type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', num_turns: 1, total_cost_usd: 0, result: PAST_DUE },
];
const RETRIED = [
  INIT,
  { type: 'system', subtype: 'api_retry', error: KIND, attempt: 1, max_retries: 1, error_status: 403, message: ORG_OFF },
];
const ANSWERED = [
  INIT,
  { type: 'assistant', session_id: 'check', message: { id: 'msg_2', role: 'assistant', model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'ok' }] } },
  { type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0.0021, result: 'ok' },
];

/** A `claude` that prints the frames and, unless the check ends it first, closes. */
function canned(frames: unknown[], close = true) {
  return (() => {
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill(): void };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      for (const frame of frames) child.stdout.emit('data', Buffer.from(`${JSON.stringify(frame)}\n`));
      if (close) child.emit('close', 0);
    });
    return child;
  }) as unknown as NonNullable<EntitlementProbeOptions['spawnFn']>;
}

const ask = (frames: unknown[], close = true) =>
  runProbeSession({ env: {}, cwd: STATE_SANDBOX, spawnFn: canned(frames, close), timeoutMs: 4_000 });

test('#455: the check hears the kind the CLI puts on a flagged message — the measured frames are a refusal, with what the API said', async () => {
  const session = await ask(MEASURED);
  assert.deepEqual(session.signal.apiErrors, [KIND], 'the kind, as a phase\'s reader keeps it');
  assert.deepEqual(session.signal.apiSaid, { [KIND]: PAST_DUE });
  assert.match(session.signal.apiText ?? '', /past due/);

  const verdict = probeVerdict(session);
  assert.equal(verdict.status, 'fail', 'never "could not tell": the API answered');
  assert.equal(verdict.class, 'billing', 'and what it answered was the bill');
  assert.equal(verdict.reason, 'billing or credit balance needs attention');
  assert.deepEqual(verdict.evidence, { source: 'api', matched: KIND, said: PAST_DUE });
});

test('#455: a refusal announced on the retry stream keeps the event\'s own message; an answered check carries no kind at all', async () => {
  const refused = await ask(RETRIED, false);
  assert.equal(refused.ending, 'refused-early');
  assert.deepEqual(refused.signal.apiSaid, { [KIND]: ORG_OFF });
  const verdict = probeVerdict(refused);
  assert.equal(verdict.status, 'fail');
  assert.equal(verdict.class, 'org-policy', 'a policy refusal stays a policy refusal');
  assert.deepEqual(verdict.evidence, { source: 'api', matched: KIND, said: ORG_OFF });

  const answered = await ask(ANSWERED);
  assert.equal(answered.signal.apiErrors, undefined);
  assert.equal(answered.signal.apiSaid, undefined);
  assert.equal(answered.signal.apiText, undefined, 'the model\'s own answer is never the API channel');
  const ok = probeVerdict(answered);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.evidence, undefined);
});

function facade(name: string) {
  return new Accounts({
    platform: 'linux', exec, usageBase: 'http://usage.invalid',
    fetchFn: (async () => new Response('nope', { status: 500 })) as typeof fetch,
    learnedFile: join(STATE_SANDBOX, `learned-check-kind-${name}.json`),
    instanceId: `check-kind-${name}`,
  });
}

async function viewOf(accounts: Accounts, id: string): Promise<AccountView> {
  const view = (await accounts.list()).find((a) => a.id === id);
  assert.ok(view, `the view of ${id}`);
  return view;
}

test('#455: a refused check retires the credential WITH its evidence — the row says what the API said, and a restart still does', async () => {
  const accounts = facade('evidence');
  const token = await accounts.addToken('Unbilled', 'sk-ant-oat01-unbilled000000000000000');
  let second: Accounts | null = null;
  try {
    const out = await accounts.probeEntitlement(token.id, {
      actor: { by: 'operator' }, spawnFn: canned(MEASURED), cwd: join(STATE_SANDBOX, 'check-kind'),
    });
    assert.equal(out?.probe.status, 'fail');
    assert.equal(out?.probe.class, 'billing');

    const want = { source: 'api', matched: KIND, said: PAST_DUE, session: 'check' };
    const held = (await viewOf(accounts, token.id)).entitlement;
    assert.equal(held.state, 'retired');
    assert.equal(held.by, 'probe');
    assert.equal(held.class, 'billing');
    assert.equal(held.reason, 'a one-turn check was refused: billing or credit balance needs attention');
    assert.deepEqual(held.evidence, want);
    assert.equal(held.via, 'credential', 'a check speaks for the one credential it ran under, never its organisation');

    // Another console on this machine, or this one after a restart, reads the store from disk.
    second = facade('evidence');
    assert.deepEqual((await viewOf(second, token.id)).entitlement.evidence, want);
  } finally {
    second?.stop();
    await accounts.remove(token.id);
    accounts.stop();
  }
});
