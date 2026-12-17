/**
 * CD-1..CD-3 (steady-console phase 26, N-23 = #601) — the same grant that
 * delegates a plan's manual gates covers, when its `covers` says so, the
 * answering of that plan's approval cards: *Allow once* or *Deny*, never a
 * remembered rule, never a card whose call prices `high` or `never` at `call`
 * scope, never another plan's card or a kind the grant does not cover, and
 * never through a run's token. The card records the delegate and the grant.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SKILL_DIR } from '../server/config.ts';
import { Service } from '../server/service.ts';
import { handleApi } from '../server/api/routes.ts';
import { DELEGATION_COVER_OF_CARD, doorMay } from '../shared/door-model.js';

const flags = {
  port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAccounts: true,
  scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null, remoteHosts: [] as string[], remoteUsers: [] as string[],
};

const PLAN = `---
slug: SLUG
created: 2026-12-13
status: active
phases: 2
handoffs: docs/handoffs/SLUG/
memory: project_SLUG
---

# SLUG

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | base | — | — | app | base |
| 2 | build | — | — | app | built |

### Phase 1 — base
- **Size:** S

### Phase 2 — build
- **Size:** S
`;

function library(...slugs: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'pc-card-delegation-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  for (const slug of slugs) {
    mkdirSync(join(root, 'docs', 'handoffs', slug), { recursive: true });
    writeFileSync(join(root, 'docs', 'plans', `${slug}.md`), PLAN.replaceAll('SLUG', slug));
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function fakeReq(method: string, path: string, headers: Record<string, string>, body: unknown) {
  return {
    method,
    url: path,
    headers: { 'x-phase-console': '1', host: '127.0.0.1:4130', 'content-type': 'application/json', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    on() { return this; },
    [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body), 'utf8'); },
  };
}

async function call(service: Service, method: string, path: string, body: unknown = {}, headers: Record<string, string> = {}) {
  let status = 0;
  let raw = '';
  const req = fakeReq(method, path, headers, body);
  const res = {
    req, writeHead(code: number) { status = code; return this; }, setHeader() {},
    end(chunk?: string | Buffer) { raw += chunk ? chunk.toString() : ''; }, on() { return this; },
  };
  await handleApi({ service } as never, req as never, res as never, new URL(`http://127.0.0.1:4130${path}`));
  let answer: Record<string, unknown> = {};
  try { answer = JSON.parse(raw) as Record<string, unknown>; } catch { answer = { raw }; }
  return { status, answer };
}

function open(t: { after(fn: () => void): void }, root: string) {
  const service = new Service(flags as never);
  assert.equal(service.open(root).ok, true);
  t.after(() => { service.approvals.disarm(); service.close(); });
  return service;
}

/** A pending card of `slug`'s run, as a session's hook raises one. */
function card(service: Service, slug: string, kind: 'tool' | 'verify' | 'question', rule = 'Bash(npm test:*)') {
  const { approval } = service.approvals.request({
    runId: `run-${slug}`, slug, phase: 2, kind, title: `${kind} card`, detail: '', evidence: [],
    ...(kind === 'tool' ? { tool: { name: 'Bash', input: { command: 'npm test' } }, suggestedRule: rule } : {}),
  });
  return approval;
}

async function grant(service: Service, slug: string, covers: string[]) {
  const made = await call(service, 'POST', `/api/plans/${slug}/delegations`, { by: 'mobin', delegate: 'pat', expires: '7d', covers });
  assert.equal(made.status, 200, JSON.stringify(made.answer));
  return (made.answer.grant as { id: string }).id;
}

test('CD-1 (N-23): with a grant covering card-tool, a delegate\'s Allow once through the local door is carried out, and the card records the delegate and the grant', async (t) => {
  const lib = library('demo');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  const id = await grant(service, 'demo', ['gates', 'card-tool']);
  const one = card(service, 'demo', 'tool');
  const answered = await call(service, 'POST', `/api/approvals/${one.id}`, { decision: 'allow', by: 'pat', delegation: id });
  assert.equal(answered.status, 200, JSON.stringify(answered.answer));
  const settled = service.approvals.all().find((entry) => entry.id === one.id)!;
  assert.equal(settled.status, 'allow');
  assert.equal(settled.decidedBy, 'pat');
  assert.equal(settled.delegation, id);
  assert.equal(service.delegationEvents().all().filter((row) => row.event === 'gate.delegation-used' && row.card === one.id).length, 1);
  // On a console WITH an owner key the same press is carried as a manifest's is — never a request.
  assert.equal(doorMay('local', 'answer', { mode: 'enrolled', manifest: true }), 'press');
  assert.deepEqual(DELEGATION_COVER_OF_CARD, { gate: 'gates', tool: 'card-tool', verify: 'card-verify', question: 'card-question' });
});

test('CD-2 (N-23): a remembered rule, a card priced never at call scope, another plan\'s card and a kind the grant does not cover are each refused — the card stays pending', async (t) => {
  const lib = library('demo', 'other');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  const id = await grant(service, 'demo', ['card-tool']);
  const refused = async (cardId: string, body: Record<string, unknown>, why: RegExp) => {
    const answer = await call(service, 'POST', `/api/approvals/${cardId}`, { decision: 'allow', by: 'pat', delegation: id, ...body });
    assert.equal(answer.status, 403, `${why}: ${JSON.stringify(answer.answer)}`);
    assert.match(String(answer.answer.error), why);
    assert.equal(service.approvals.all().find((entry) => entry.id === cardId)?.status, 'pending', `${why}: not answered`);
  };
  await refused(card(service, 'demo', 'tool').id, { remember: 'plan', rule: 'Bash(npm test:*)' }, /never a remembered rule/);
  await refused(card(service, 'demo', 'tool', 'Bash(git push --force:*)').id, {}, /prices never at call scope/);
  await refused(card(service, 'other', 'tool').id, {}, /other holds no delegation/);
  await refused(card(service, 'demo', 'question').id, {}, /covers card-tool, not card-question/);
  await refused(card(service, 'demo', 'tool').id, { by: 'someone-else' }, /is not the delegate/);
  assert.ok(service.delegationEvents().all().filter((row) => row.event === 'gate.delegation-refused').length >= 5);
});

test('CD-3 (N-23): a run\'s token naming the grant is refused at the door — a lane never answers its own card as a delegate', async (t) => {
  const lib = library('demo');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  const id = await grant(service, 'demo', ['card-tool']);
  (service as unknown as { runners: Map<string, unknown> }).runners.set('demo', {
    busy: () => true, current: () => ({ id: 'r1', slug: 'demo', activePhase: 2, phases: {} }),
    note: () => {}, noteWaitDenied: () => {}, park: () => {}, isSpending: () => false,
  });
  const token = service.approvals.arm('r1');
  const one = card(service, 'demo', 'tool');
  const answer = await call(service, 'POST', `/api/approvals/${one.id}`,
    { decision: 'allow', by: 'pat', delegation: id }, { authorization: `Bearer ${token}` });
  assert.equal(answer.status, 403, JSON.stringify(answer.answer));
  assert.equal(answer.answer.door, 'session');
  assert.equal(service.approvals.all().find((entry) => entry.id === one.id)?.status, 'pending');
});
