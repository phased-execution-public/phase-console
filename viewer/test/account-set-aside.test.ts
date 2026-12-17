/**
 * A set-aside account says when it clears by itself, and that a check of it is
 * running (#541).
 *
 * A `suspect` — a classifier's retirement a later read contradicts — clears
 * once the contradiction has stood for `SUSPECT_CLEAR_MS`. The store knew that
 * clock and the view did not carry it, so the row said `unusable` with no end
 * in sight. And a one-turn check takes seconds: for those seconds the row kept
 * the word the check was about to change, with nothing saying one was running.
 *
 * Every check here is a canned `claude` in this process.
 */

// Redirects the state dirs before the accounts modules resolve them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';

import { Accounts, type AccountView, type EntitlementProbeOptions } from '../server/accounts/index.ts';
import { SUSPECT_CLEAR_MS } from '../server/accounts/learned.ts';
import type { Exec } from '../server/accounts/credentials.ts';
import { STATE_SANDBOX } from './state-sandbox.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const exec: Exec = async () => ({ stdout: '' });
const POLICY = 'organization policy blocks this credential';

const INIT = JSON.stringify({ type: 'system', subtype: 'init', claude_code_version: '2.1.271', model: 'claude-haiku-4-5', session_id: 'check', tools: [] });
const ANSWER = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0.0021 });

/** A `claude` that answers when `release()` is called — so a test can look while the check runs. */
function heldCheck() {
  let release = () => {};
  const spawnFn = (() => {
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill(): void };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    release = () => {
      for (const line of [INIT, ANSWER]) child.stdout.emit('data', Buffer.from(`${line}\n`));
      child.emit('close', 0);
    };
    return child;
  }) as unknown as NonNullable<EntitlementProbeOptions['spawnFn']>;
  return { spawnFn, release: () => release() };
}

function facade(name: string, changes: { n: number } = { n: 0 }) {
  return new Accounts({
    platform: 'linux', exec, usageBase: 'http://usage.invalid',
    fetchFn: (async () => new Response('nope', { status: 500 })) as typeof fetch,
    learnedFile: join(STATE_SANDBOX, `learned-set-aside-${name}.json`),
    instanceId: `set-aside-${name}`,
    onChange: () => { changes.n += 1; },
  });
}

async function viewOf(accounts: Accounts, id: string): Promise<AccountView> {
  const view = (await accounts.list()).find((a) => a.id === id);
  assert.ok(view, `the view of ${id}`);
  return view;
}

test('#541: a suspect says when it clears by itself — its own time plus the suspect clock; no other word carries one', async () => {
  const accounts = facade('clears');
  const token = await accounts.addToken('Clears', 'sk-ant-oat01-clears0000000000000000');
  try {
    assert.equal((await viewOf(accounts, token.id)).entitlement.clearsAt, undefined, 'an account nothing holds has no such clock');

    accounts.retire(token.id, undefined, POLICY, 'classifier', 'org-policy');
    const retired = await viewOf(accounts, token.id);
    assert.equal(retired.entitlement.state, 'retired');
    assert.equal(retired.entitlement.clearsAt, undefined, 'a retirement does not clear by itself');

    // A usage read lands after the retirement: the breaker demotes it.
    await sleep(5);
    const readAt = new Date().toISOString();
    const inner = accounts as unknown as { learned: { noteRead(fingerprint: string, read: { successAt: string }): void } };
    inner.learned.noteRead(accounts.fingerprintOf(token.id), { successAt: readAt });

    const suspect = await viewOf(accounts, token.id);
    assert.equal(suspect.entitlement.state, 'suspect');
    assert.equal(suspect.entitlement.clearsAt, new Date(Date.parse(readAt) + SUSPECT_CLEAR_MS).toISOString());
    assert.equal(suspect.entitlement.retired?.by, 'classifier', 'and still names the retirement it demoted');
    assert.ok(suspect.entitlement.retired?.at, 'with when that was written');
    assert.equal(accounts.entitlementOf(token.id).clearsAt, suspect.entitlement.clearsAt, 'the facade\'s own reader agrees');
  } finally {
    await accounts.remove(token.id);
    accounts.stop();
  }
});

test('#541: a running check is on the view while it runs — the page hears when it starts — and gone when it answers', async () => {
  const changes = { n: 0 };
  const accounts = facade('checking', changes);
  const token = await accounts.addToken('Checking', 'sk-ant-oat01-checking00000000000000');
  try {
    assert.equal((await viewOf(accounts, token.id)).checking, undefined);

    const check = heldCheck();
    const before = changes.n;
    const running = accounts.probeEntitlement(token.id, {
      actor: { by: 'operator' }, spawnFn: check.spawnFn, cwd: join(STATE_SANDBOX, 'set-aside-check'),
    });
    assert.equal(changes.n, before + 1, 'the start of a check is a change the page is told of');
    assert.equal((await viewOf(accounts, token.id)).checking, true);
    assert.equal((await viewOf(accounts, 'default')).checking, undefined, 'and only that account');

    // Let the session start before it answers.
    await sleep(30);
    check.release();
    const out = await running;
    assert.equal(out?.probe.status, 'ok');
    assert.equal(out?.account.checking, undefined, 'the answer itself no longer says "checking"');
    assert.equal((await viewOf(accounts, token.id)).checking, undefined);
  } finally {
    await accounts.remove(token.id);
    accounts.stop();
  }
});
