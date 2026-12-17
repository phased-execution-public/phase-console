/**
 * Your turn's account items (steady-console phase 27, #546, N-26): one item per account AND cause
 * while the cause stands — signed out, its login ended or ending, retired, quarantined — with the
 * row's verbs, in Now when a live or waiting run needs the account and under Coming up when none
 * does; none for an account or a server a person marked *Not used here*; and the stale pass closes an
 * MCP sign-in nobody needs any more.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildInbox, type InboxAccount, type InboxFacts, type InboxItem, type InboxMcpServer } from '../server/inbox.ts';
import { stalePass, type StaleFacts, type StaleItem } from '../server/turn/stale.ts';
import { accountCauses, ACCOUNT_ITEM_CAUSES } from '../shared/account-standing.js';
import type { RunState } from '../server/runner/state.ts';

const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');

const NOW = Date.parse('2026-12-14T12:00:00Z');
const DAY = 86_400_000;
const FLAGS = { allowAccounts: true, allowRun: true, allowMcp: true };

const build = (accounts: InboxAccount[], mcp: InboxMcpServer[] = []): InboxItem[] =>
  buildInbox({ accounts, mcp, flags: FLAGS } as InboxFacts, NOW).items;
const rowsOf = (items: InboxItem[], kind: string) => items.filter((item) => item.kind === kind);

test('AI-1: one sign-in item per account AND cause — its id names both — and none for a login nobody read (Rule 1)', () => {
  const items = build([
    { id: 'out', name: 'Out', authState: 'signed-out', loginState: 'signed-out', need: 'live' },
    { id: 'ended', name: 'Ended', loginState: 'ok', loginEndsAt: new Date(NOW - DAY).toISOString(), need: 'live' },
    { id: 'ending', name: 'Ending', loginState: 'ok', loginEndsAt: new Date(NOW + 2 * DAY).toISOString(), need: 'live' },
    { id: 'unread', name: 'Unread', authState: 'unknown' },
    { id: 'fine', name: 'Fine', loginState: 'ok', loginEndsAt: new Date(NOW + 20 * DAY).toISOString(), need: 'live' },
  ]);
  const signIns = rowsOf(items, 'sign-in');
  const byTitle = new Map(signIns.map((item) => [item.title, item]));
  assert.deepEqual([...byTitle.keys()].sort(), [
    'Ended has a login that ended Dec 13', 'Ending has a login that ends Dec 16', 'Out is signed out',
  ]);
  for (const [title, cause] of [['Out is signed out', 'out:signed-out'], ['Ended has a login that ended Dec 13', 'ended:login-ended'], ['Ending has a login that ends Dec 16', 'ending:login-ending']] as const) {
    const item = byTitle.get(title)!;
    assert.ok(item.id.endsWith(encodeURIComponent(cause)), `${item.id} names the account and the cause`);
    assert.deepEqual(item.actions.map((action) => action.verb), ['login', 'recheck', 'not-used']);
  }
  const notUsed = byTitle.get('Out is signed out')!.actions.find((action) => action.verb === 'not-used')!;
  assert.equal(notUsed.endpoint, '/api/accounts/out/not-used');
  assert.deepEqual(notUsed.body, { notUsed: true });
  assert.deepEqual([...ACCOUNT_ITEM_CAUSES], ['signed-out', 'login-ended', 'login-ending', 'retired', 'quarantined']);
});

test('AI-2: a retired and a quarantined account each raise an `account` item with the row\'s verbs; a retired one whose login also ended raises two', () => {
  const items = build([
    { id: 'ret', name: 'Ret', loginState: 'ok', entitlement: { state: 'retired', reason: 'the API said this organisation is disabled' }, need: 'live' },
    { id: 'quar', name: 'Quar', loginState: 'ok', entitlement: { state: 'retired', quarantine: { at: '2026-12-14T09:00:00Z', strikes: 2, reason: 'refused twice' } }, need: 'live' },
    { id: 'both', name: 'Both', loginState: 'expired', entitlement: { state: 'retired' }, need: 'live' },
  ]);
  const accounts = rowsOf(items, 'account');
  assert.deepEqual(accounts.map((item) => item.title).sort(), ['Both is retired', 'Quar is quarantined after 2 credential refusals in a day', 'Ret is retired']);
  for (const item of accounts) {
    assert.deepEqual(item.actions.map((action) => action.label), ['Probe entitlement', 'Clear retired', 'Not used here']);
    assert.equal(item.turn?.kind, 'operator-act');
    assert.equal(item.turn?.source, 'sign-in');
  }
  assert.ok(rowsOf(items, 'sign-in').some((item) => item.title === 'Both has a login that expired'), 'its login cause is its own item');
  assert.match(accounts.find((item) => item.title.startsWith('Ret'))!.humanStep!.lines.join(' '), /organisation is disabled/);
});

test('AI-3: Now while a live or waiting run needs the account, Coming up (NOT YET) when none does — and an ending login nobody needs raises nothing', () => {
  const [now] = rowsOf(build([{ id: 'a', name: 'A', loginState: 'signed-out', need: 'live' }]), 'sign-in');
  assert.equal(now!.turn?.group, 'now');
  assert.equal(now!.turn?.readiness, 'now');
  assert.equal(now!.severity, 'needs-you');
  const [later] = rowsOf(build([{ id: 'a', name: 'A', loginState: 'signed-out', need: 'none' }]), 'sign-in');
  assert.equal(later!.turn?.group, 'upcoming');
  assert.equal(later!.turn?.readiness, 'not-yet');
  assert.equal(later!.severity, 'fyi');
  const [retired] = rowsOf(build([{ id: 'r', name: 'R', loginState: 'ok', entitlement: { state: 'retired' }, need: 'none' }]), 'account');
  assert.equal(retired!.turn?.group, 'upcoming');
  const ending = build([{ id: 'e', name: 'E', loginState: 'ok', loginEndsAt: new Date(NOW + DAY).toISOString(), need: 'none' }]);
  assert.equal(rowsOf(ending, 'sign-in').length, 0, 'an ending login is raised only when needed');
});

test('AI-4: an account or a server marked *Not used here* raises nothing, and an item leaves by itself when its cause goes (N-26)', () => {
  const mark = { at: '2026-12-14T10:00:00Z', by: 'operator' };
  const marked = build(
    [
      { id: 'out', name: 'Out', loginState: 'signed-out', need: 'live', notUsed: mark },
      { id: 'ret', name: 'Ret', loginState: 'ok', entitlement: { state: 'retired' }, need: 'live', notUsed: mark },
    ],
    [{ id: 'docs', label: 'Docs', enabled: true, status: 'needs-auth', notUsed: mark, need: 'live' }],
  );
  assert.deepEqual(marked.filter((item) => ['sign-in', 'account', 'mcp-auth'].includes(item.kind)), []);
  assert.deepEqual(accountCauses({ id: 'out', loginState: 'signed-out', notUsed: mark }), []);
  // The cause goes: signed in again, the retirement cleared — the item is gone with no ack.
  const back = build([{ id: 'out', name: 'Out', loginState: 'ok', need: 'live' }, { id: 'ret', name: 'Ret', loginState: 'ok', entitlement: { state: 'ok' }, need: 'live' }]);
  assert.deepEqual(back.filter((item) => ['sign-in', 'account'].includes(item.kind)), []);
});

test('AI-5: an MCP server no live or waiting run\'s plan names sits under Coming up; one a run needs is in Now', () => {
  const server = { id: 'docs', label: 'Docs', enabled: true, status: 'needs-auth' };
  const [later] = rowsOf(build([], [{ ...server, need: 'none' }]), 'mcp-auth');
  assert.equal(later!.turn?.group, 'upcoming');
  assert.equal(later!.turn?.readiness, 'not-yet');
  const [now] = rowsOf(build([], [{ ...server, need: 'live' }]), 'mcp-auth');
  assert.equal(now!.turn?.group, 'now');
  const [unknown] = rowsOf(build([], [server]), 'mcp-auth');
  assert.equal(unknown!.turn?.group, 'now', 'a need nobody computed is now, as before');
});

test('AI-6: the stale pass closes an MCP sign-in whose server is marked not used, or whose run is neither live nor waiting — and keeps one its parked run waits on', () => {
  const declaredAt = new Date(NOW - 3_600_000).toISOString();
  // Each run its own plan, so no run supersedes another.
  const item = (id: string, runId: string): StaleItem => ({
    id, kind: 'mcp-login', title: 'Sign the MCP server docs in', state: 'notified', birth: 'console',
    slug: `p-${runId}`, phase: 3, runId, declaredAt, source: { kind: 'preflight', ref: 'mcp:docs' },
  });
  const runs: Record<string, Partial<RunState>> = {
    live: { id: 'live', slug: 'p-live', status: 'running', phases: {} },
    halted: { id: 'halted', slug: 'p-halted', status: 'halted', phases: {} },
    parked: { id: 'parked', slug: 'p-parked', status: 'halted', halt: { kind: 'mcp-preflight' } as never, phases: {} },
  };
  const facts = (notUsed: boolean): StaleFacts => ({
    run: (_slug, runId) => (runs[runId] as RunState | undefined) ?? null,
    runs: (slug) => Object.values(runs).filter((run) => run.slug === slug) as RunState[],
    board: () => ({ 3: 'ready' }),
    errandStands: () => true,
    mcpNotUsed: () => notUsed,
    now: NOW,
    graceMs: 60_000,
  });
  const open = [item('s-live', 'live'), item('s-halted', 'halted'), item('s-parked', 'parked')];
  assert.deepEqual(stalePass(open, facts(false)), [{ id: 's-halted', close: 'run halted is no longer live or waiting' }]);
  assert.deepEqual(stalePass(open, facts(true)).map((action) => action.id), ['s-live', 's-halted', 's-parked']);
  assert.match(JSON.stringify(stalePass([open[0]!], facts(true))), /the MCP server docs is marked not used here/);
});

test('AI-7: need is `live` only for a run that is live or waiting on its own clock and pays with the account or names it in its pool', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-p27-items-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  const svc = new Service({ port: 0, host: '127.0.0.1', open: false, scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  const until = new Date(NOW + 3_600_000).toISOString();
  const runs = [
    { id: 'r1', slug: 'p', status: 'running', accountId: 'pays' },
    { id: 'r2', slug: 'p', status: 'paused', stoppedBy: 'system', waitUntil: until, waitReason: 'external', accounts: [{ id: 'pooled' }] },
    { id: 'r3', slug: 'p', status: 'halted', accountId: 'halted' },
    { id: 'r4', slug: 'p', status: 'paused', stoppedBy: 'operator', waitUntil: until, accountId: 'paused' },
    { id: 'r5', slug: 'p', status: 'finished', accountId: 'done' },
  ] as unknown as RunState[];
  const ids = ['pays', 'pooled', 'halted', 'paused', 'done', 'idle'];
  const out = (svc as unknown as { needFacts: (r: RunState[], a: unknown[], m: unknown[]) => { accounts: { id: string; need: string }[] } })
    .needFacts(runs, ids.map((id) => ({ id })), []);
  assert.deepEqual(Object.fromEntries(out.accounts.map((view) => [view.id, view.need])), {
    pays: 'live', pooled: 'live', halted: 'none', paused: 'none', done: 'none', idle: 'none',
  });
  svc.close();
});
