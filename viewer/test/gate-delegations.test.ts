/**
 * GD-1..GD-10 (steady-console phase 26, #568, #564) — a gate approval's note is
 * kept whole, and a person can delegate one plan's manual gates to a NAMED
 * delegate, for a bounded time, through a person's door only.
 *
 * The threat model is #174's and is not weakened: a session can never grant,
 * widen or extend a delegation; a lane of a run can never act as a delegate,
 * whatever name it claims; and with no live, in-scope grant every refusal that
 * stood before still stands (`manual-gate-person-only.test.ts` runs unchanged).
 * The script's half — the grant's flags, its refusals, the engine's
 * `--gate-delegations` and a terminal grant — is `tests/unit/gate-approve.bats`.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SKILL_DIR } from '../server/config.ts';
import { Service } from '../server/service.ts';
import { handleApi } from '../server/api/routes.ts';
import { gateForgeCall, consoleForgeException } from '../server/runner/approvals.ts';
import { DelegationEvents, delegatedRows, foldDelegationEvents, parseDelegations } from '../server/gate-delegations.ts';
import { AUTHORITY_ROUTES, DELEGATION_COVERS, doorMay } from '../shared/door-model.js';

const SCRIPTS = join(SKILL_DIR, 'scripts');
const flags = {
  port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAccounts: true,
  scriptsDir: SCRIPTS, logFile: null, remoteHosts: [] as string[], remoteUsers: [] as string[],
};

const PLAN = `---
slug: SLUG
created: 2026-12-13
status: active
phases: 4
handoffs: docs/handoffs/SLUG/
memory: project_SLUG
---

# SLUG

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | base | — | — | app | base |
| 2 | design | — | — | app | design reviewed |
| 3 | review | — | — | app | copy reviewed |
| 4 | release | — | — | app | released |

### Phase 1 — base
- **Size:** S

### Phase 2 — design *(GATED)*
- **Gates (must clear first):** the owner reviews the design
- **Gate-check:** manual design review by the owner
- **Size:** S

### Phase 3 — review *(GATED)*
- **Gates (must clear first):** the copy is reviewed
- **Gate-check:** manual copy review
- **Size:** S

### Phase 4 — release *(GATED)*
- **Gates (must clear first):** the release is signed off
- **Gate-check:** manual release sign-off
- **Size:** S
`;

/** A docs root holding plans, each with its handoffs folder. */
function library(...slugs: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'pc-delegations-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  for (const slug of slugs) {
    mkdirSync(join(root, 'docs', 'handoffs', slug), { recursive: true });
    writeFileSync(join(root, 'docs', 'plans', `${slug}.md`), PLAN.replaceAll('SLUG', slug));
  }
  const dir = (slug: string) => join(root, 'docs', 'handoffs', slug);
  return {
    root,
    grants: (slug: string) => join(dir(slug), 'gate-delegations.md'),
    status: (slug: string) => join(dir(slug), 'gate-status.md'),
    note: (slug: string, phase: number) => join(dir(slug), 'gate-notes', `phase-${String(phase).padStart(2, '0')}.md`),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function open(t: { after(fn: () => void): void }, root: string) {
  const service = new Service(flags as never);
  assert.equal(service.open(root).ok, true);
  t.after(() => { service.approvals.disarm(); service.close(); });
  return service;
}

/** A request as `handleApi` and the access layer read one. */
function fakeReq(method: string, path: string, headers: Record<string, string> = {}, body: unknown = {}) {
  return {
    method,
    url: path,
    headers: { 'x-phase-console': '1', host: '127.0.0.1:4130', 'content-type': 'application/json', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
    on() { return this; },
    [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body), 'utf8'); },
  };
}

/** One request through the real router: the status and the parsed answer. */
async function call(service: Service, method: string, path: string, body: unknown = {}, headers: Record<string, string> = {}) {
  let status = 0;
  let raw = '';
  const req = fakeReq(method, path, headers, body);
  const res = {
    req,
    writeHead(code: number) { status = code; return this; },
    setHeader() {},
    end(chunk?: string | Buffer) { raw += chunk ? chunk.toString() : ''; },
    on() { return this; },
  };
  await handleApi({ service } as never, req as never, res as never, new URL(`http://127.0.0.1:4130${path}`));
  let answer: Record<string, unknown> = {};
  try { answer = JSON.parse(raw) as Record<string, unknown>; } catch { answer = { raw }; }
  return { status, answer };
}

/** A grant made through the console's Grant press, from this machine (an unenrolled console: a person's door). */
async function consoleGrant(service: Service, slug: string, body: Record<string, unknown>) {
  const granted = await call(service, 'POST', `/api/plans/${slug}/delegations`, { by: 'mobin', ...body });
  assert.equal(granted.status, 200, JSON.stringify(granted.answer));
  const grant = granted.answer.grant as { id: string; state: string; door: string };
  assert.match(grant.id, /^[0-9a-f]{12}$/);
  return grant;
}

/** The events this console recorded for one plan. */
function events(service: Service, slug: string, event: string) {
  return service.delegationEvents().all().filter((row) => row.slug === slug && row.event === event);
}

/* ------------------------------------------------------------------ *
 * GD-1 — #568: the note is kept whole, under one limit, never cut
 * ------------------------------------------------------------------ */

test('GD-1 (#568): a 3,000-character three-paragraph note pressed on the Gate route lands whole in gate-notes/, the cell names the file, and 8,001 characters are refused with nothing written', async (t) => {
  const lib = library('notes');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  // Three paragraphs of 998 characters (code points: é and 👍 are one each), two blank lines between: 2,998.
  const paragraph = (n: number) => Array.from(`Paragraph ${n}: ${'checked the copy line by line — é and 👍 included. '.repeat(30)}`).slice(0, 998).join('');
  const note = `${paragraph(1)}\n\n${paragraph(2)}\n\n${paragraph(3)}`;
  assert.equal(Array.from(note).length, 2998);

  const approved = await call(service, 'POST', '/api/plans/notes/gate/3', { approve: true, by: 'mobin', note });
  assert.equal(approved.status, 200, JSON.stringify(approved.answer));
  assert.equal(readFileSync(lib.note('notes', 3), 'utf8'), note, 'the note file holds the note byte for byte');
  const row = readFileSync(lib.status('notes'), 'utf8').split('\n').find((line) => /^\|\s*3\s*\|/.test(line)) ?? '';
  assert.match(row, /\(whole note: gate-notes\/phase-03\.md\)/, 'the cell is a one-line lead naming the file');
  assert.ok(!row.includes('\n') && row.length < 400, 'the row stays one line');

  const over = 'x'.repeat(service.gateVocab.noteMax + 1);
  const refused = await call(service, 'POST', '/api/plans/notes/gate/4', { approve: true, by: 'mobin', note: over });
  assert.equal(refused.status, 400, JSON.stringify(refused.answer));
  assert.match(String(refused.answer.error), /8001 characters, over the limit of 8000/);
  assert.equal(existsSync(lib.note('notes', 4)), false, 'nothing written for the refused note');
  assert.ok(!/^\|\s*4\s*\|/m.test(readFileSync(lib.status('notes'), 'utf8')), 'no row for phase 4');

  const read = await call(service, 'GET', '/api/plans/notes/gate/4');
  assert.equal(read.answer.noteMax, 8000, 'the Gate card counts against the same number');
});

/* ------------------------------------------------------------------ *
 * GD-2 — a grant through a person's door; listed; used; logged once
 * ------------------------------------------------------------------ */

test('GD-2 (#564): a console Grant writes `Door: console`, is listed live, and a delegate\'s approval through the local door records `delegated:<id>` — clear, naming the delegate and the grant, logged once', async (t) => {
  const lib = library('demo');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  const grant = await consoleGrant(service, 'demo', { delegate: 'ai-session-supervisor', expires: '7d', phases: [3, 4] });
  assert.equal(grant.door, 'console');
  assert.equal(grant.state, 'live');
  assert.match(readFileSync(lib.grants('demo'), 'utf8'), new RegExp(`\\| ${grant.id} \\| ai-session-supervisor \\| 3,4 \\|.*\\| console \\| - \\|`));

  const listed = await call(service, 'GET', '/api/delegations');
  const rows = (listed.answer.grants as { id: string; state: string }[]);
  assert.deepEqual(rows.map((row) => [row.id, row.state]), [[grant.id, 'live']]);

  const used = await call(service, 'POST', '/api/plans/demo/gate/3', {
    approve: true, by: 'ai-session-supervisor', delegation: grant.id, note: 'copy reviewed',
  });
  assert.equal(used.status, 200, JSON.stringify(used.answer));
  const row = readFileSync(lib.status('demo'), 'utf8').split('\n').find((line) => /^\|\s*3\s*\|/.test(line)) ?? '';
  assert.match(row, new RegExp(`\\| delegated:${grant.id} \\|$`));
  const gate = await service.gateStatus('demo', 3);
  assert.equal(gate?.clear, true);
  assert.match(gate?.detail ?? '', new RegExp(`approved by ai-session-supervisor .*through delegation ${grant.id}`));

  // Once each, whatever reads it again — a second list, a fresh record over the same file (a restart).
  await call(service, 'GET', '/api/delegations');
  assert.equal(events(service, 'demo', 'gate.delegation-granted').length, 1);
  assert.equal(events(service, 'demo', 'gate.delegation-used').length, 1);
  const file = join(process.env.XDG_STATE_HOME!, 'never-read');
  void file;
  const again = new DelegationEvents((service.delegationEvents() as unknown as { file: string }).file);
  foldDelegationEvents(again, 'demo', parseDelegations('demo', ''), delegatedRows(readFileSync(lib.status('demo'), 'utf8')));
  assert.equal(again.all().filter((one) => one.slug === 'demo' && one.event === 'gate.delegation-used').length, 1,
    'a restart reads the record and writes no second line');
});

/* ------------------------------------------------------------------ *
 * GD-3 — a grant only through a person's door
 * ------------------------------------------------------------------ */

test('GD-3 (#564): a grant is refused through a session\'s run token and the supervisor\'s bearer — 403, nothing written — and on a console with a key a local press may only ask', async (t) => {
  const lib = library('demo');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  (service as unknown as { runners: Map<string, unknown> }).runners.set('demo', {
    busy: () => true, current: () => ({ id: 'r1', slug: 'demo', activePhase: 2, phases: {} }),
    note: () => {}, noteWaitDenied: () => {}, park: () => {}, isSpending: () => false,
  });
  const token = service.approvals.arm('r1');
  const viaSession = await call(service, 'POST', '/api/plans/demo/delegations',
    { delegate: 'me', expires: '7d' }, { authorization: `Bearer ${token}` });
  assert.equal(viaSession.status, 403, JSON.stringify(viaSession.answer));
  assert.equal(viaSession.answer.door, 'session');
  assert.equal(viaSession.answer.press, 'grant-delegation');
  assert.equal(existsSync(lib.grants('demo')), false, 'nothing written');
  // The service is the second wall: a press that is not a person's door grants nothing.
  for (const door of ['session', 'supervisor', 'checker', 'console'] as const) {
    const answer = await service.grantGateDelegation('demo', { delegate: 'x', expires: '7d', door });
    assert.equal(answer.status, 403, door);
  }
  assert.equal(existsSync(lib.grants('demo')), false);
  // With an owner key, a grant is the owner's (high, fresh touch); every other door only asks, and an agent is refused.
  assert.equal(doorMay('owner', 'grant', { risk: 'high', mode: 'enrolled' }), 'press');
  assert.equal(doorMay('local', 'grant', { risk: 'high', mode: 'enrolled' }), 'request');
  assert.equal(doorMay('device', 'grant', { risk: 'high', mode: 'enrolled' }), 'request');
  assert.equal(doorMay('local', 'grant', { risk: 'high', mode: 'enrolled', manifest: true }), 'request', 'no manifest carries a grant');
  const row = AUTHORITY_ROUTES.find((one) => one.verb === 'grant-delegation')!;
  assert.equal(row.agentsRefused, true, 'an agent never even requests one');
  assert.equal(row.risk, 'high');
  assert.equal(consoleForgeException(['Console(grant-delegation)'], { verb: 'grant-delegation', names: [] }), null,
    'no permission.destructive row excuses a session\'s grant');
});

/* ------------------------------------------------------------------ *
 * GD-4 — the forged grant and the forged note
 * ------------------------------------------------------------------ */

test('GD-4 (#564, #568): a session\'s Edit or Write of gate-delegations.md or a gate-notes/ file is denied by gate-forge; a grant row whose Door is no person\'s reads `ignored`', async (t) => {
  for (const tool of ['Edit', 'Write', 'MultiEdit']) {
    assert.match(gateForgeCall(tool, { file_path: '/r/docs/handoffs/demo/gate-delegations.md' }) ?? '', /gate-delegations\.md/);
    assert.match(gateForgeCall(tool, { file_path: 'docs/handoffs/demo/gate-notes/phase-03.md' }) ?? '', /gate-notes/);
  }
  assert.equal(gateForgeCall('Edit', { file_path: 'docs/handoffs/demo/phase-03-x.md' }), null, 'a handoff is a session\'s to write');
  const lib = library('demo');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  writeFileSync(lib.grants('demo'), [
    '# Gate delegations — demo', '', '## Delegations', '',
    '| Id | Delegate | Phases | Class | Covers | Expires | By | Granted | Door | Revoked |',
    '|----|----------|--------|-------|--------|---------|----|---------|------|---------|',
    '| 0123456789ab | ai-session | - | - | gates | 2099-01-01T00:00:00Z | ai-session | 2098-12-30T00:00:00Z | session | - |',
    '',
  ].join('\n'));
  const listed = await call(service, 'GET', '/api/delegations');
  const forged = (listed.answer.grants as { id: string; state: string; why: string }[])[0]!;
  assert.equal(forged.state, 'ignored');
  assert.match(forged.why, /session door, not a person's/);
  const used = await call(service, 'POST', '/api/plans/demo/gate/3', { approve: true, by: 'ai-session', delegation: '0123456789ab' });
  assert.equal(used.status, 403);
  assert.equal((await service.gateStatus('demo', 3))?.clear, false);
});

/* ------------------------------------------------------------------ *
 * GD-5 — a lane is never a delegate; GD-6 — outside the grant
 * ------------------------------------------------------------------ */

test('GD-5 (#564): a run\'s token naming a live grant and its delegate is refused at the door — a lane never acts as a delegate', async (t) => {
  const lib = library('demo');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  const grant = await consoleGrant(service, 'demo', { delegate: 'ai-session-supervisor', expires: '7d' });
  (service as unknown as { runners: Map<string, unknown> }).runners.set('demo', {
    busy: () => true, current: () => ({ id: 'r1', slug: 'demo', activePhase: 3, phases: {} }),
    note: () => {}, noteWaitDenied: () => {}, park: () => {}, isSpending: () => false,
  });
  const token = service.approvals.arm('r1');
  const lane = await call(service, 'POST', '/api/plans/demo/gate/3',
    { approve: true, by: 'ai-session-supervisor', delegation: grant.id }, { authorization: `Bearer ${token}` });
  assert.equal(lane.status, 403, JSON.stringify(lane.answer));
  assert.match(String(lane.answer.error), /a lane of a run never acts as a delegate/);
  assert.equal((await service.gateStatus('demo', 3))?.clear, false);
  const refused = await service.approveGate('demo', 3, { approve: true, by: 'ai-session-supervisor', delegation: grant.id, door: 'session' });
  assert.equal(refused.status, 403);
  assert.ok(events(service, 'demo', 'gate.delegation-refused').length >= 1);
});

test('GD-6 (#564): outside the grant — a phase it does not name, a class word the gate lacks, another delegate, another plan, a revoked grant — each refused by name, the gate shut; an approval made while it stood still clears after', async (t) => {
  const lib = library('demo', 'other');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  const byPhase = await consoleGrant(service, 'demo', { delegate: 'rev', expires: '7d', phases: [3] });
  const byClass = await consoleGrant(service, 'demo', { delegate: 'rev', expires: '7d', class: 'copy' });
  const elsewhere = await consoleGrant(service, 'other', { delegate: 'rev', expires: '7d' });
  const refusal = async (phase: number, body: Record<string, unknown>, why: RegExp) => {
    const answer = await call(service, 'POST', `/api/plans/demo/gate/${phase}`, { approve: true, ...body });
    assert.equal(answer.status, 403, `${why}: ${JSON.stringify(answer.answer)}`);
    assert.match(String(answer.answer.error), why);
    assert.equal((await service.gateStatus('demo', phase))?.clear, false, `${why}: the gate stays shut`);
  };
  await refusal(4, { by: 'rev', delegation: byPhase.id }, /phase 4 is not one of its phases \(3\)/);
  await refusal(4, { by: 'rev', delegation: byClass.id }, /holds no "copy"/);
  await refusal(3, { by: 'someone-else', delegation: byPhase.id }, /is not the delegate/);
  await refusal(3, { by: 'rev', delegation: elsewhere.id }, /demo holds no delegation/);
  assert.ok(events(service, 'demo', 'gate.delegation-refused').length >= 4, 'each refusal is logged');

  // Approved while live; then the grant ends — the approval stands, and the gate's own revoke closes it.
  const ok = await call(service, 'POST', '/api/plans/demo/gate/3', { approve: true, by: 'rev', delegation: byPhase.id });
  assert.equal(ok.status, 200, JSON.stringify(ok.answer));
  const ended = await call(service, 'POST', `/api/plans/demo/delegations/${byPhase.id}/revoke`, { by: 'mobin' });
  assert.equal(ended.status, 200, JSON.stringify(ended.answer));
  assert.equal((ended.answer.grant as { state: string }).state, 'revoked');
  assert.equal((await service.gateStatus('demo', 3))?.clear, true, 'an approval recorded while the grant was live stands');
  await refusal(2, { by: 'rev', delegation: byPhase.id }, /is revoked/);
  const closed = await call(service, 'POST', '/api/plans/demo/gate/3', { approve: false });
  assert.equal(closed.status, 200);
  assert.equal((await service.gateStatus('demo', 3))?.clear, false);
  assert.equal(events(service, 'demo', 'gate.delegation-revoked').length, 1);
});

/* ------------------------------------------------------------------ *
 * GD-7 — nothing widens a grant
 * ------------------------------------------------------------------ */

test('GD-7 (#564): no route or body field changes a grant\'s scope, grantee or expiry — the two routes make one and end one', async (t) => {
  const routes = AUTHORITY_ROUTES.filter((row) => row.path.includes('/delegations'));
  assert.deepEqual(routes.map((row) => `${row.method} ${row.path}`), [
    'POST /api/plans/:slug/delegations/:id/revoke',
    'POST /api/plans/:slug/delegations',
  ]);
  assert.deepEqual([...DELEGATION_COVERS], ['gates', 'card-tool', 'card-verify', 'card-question']);
  const lib = library('demo');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  const grant = await consoleGrant(service, 'demo', { delegate: 'rev', expires: '2d', phases: [3] });
  const before = readFileSync(lib.grants('demo'), 'utf8');
  // A revoke that carries a wider grant's fields ends the grant and widens nothing.
  const answer = await call(service, 'POST', `/api/plans/demo/delegations/${grant.id}/revoke`,
    { delegate: 'someone', expires: '30d', phases: [1, 2, 3, 4], covers: [...DELEGATION_COVERS] });
  assert.equal(answer.status, 200);
  const after = readFileSync(lib.grants('demo'), 'utf8');
  assert.equal(after.split('\n').length, before.split('\n').length, 'no row added');
  assert.match(after, new RegExp(`\\| ${grant.id} \\| rev \\| 3 \\|`));
  // Longer than the horizon is refused by the script, through the console too.
  const far = await call(service, 'POST', '/api/plans/demo/delegations', { delegate: 'rev', expires: '31d' });
  assert.equal(far.status, 400, JSON.stringify(far.answer));
  assert.match(String(far.answer.error), /more than 30 days ahead/);
});

/* ------------------------------------------------------------------ *
 * GD-8 — the gate item says who may approve it
 * ------------------------------------------------------------------ */

test('GD-8 (#564, #568): the gate read carries the live grants that reach it, and the inbox\'s gate item a counted multi-line note box', async (t) => {
  const { buildInbox, delegationsReaching } = await import('../server/inbox.ts');
  const grants = [
    { id: 'aaaaaaaaaaaa', delegate: 'rev', expires: '2026-12-20T00:00:00Z', phases: [3], class: null, covers: ['gates'] },
    { id: 'bbbbbbbbbbbb', delegate: 'pat', expires: '2026-12-20T00:00:00Z', phases: null, class: 'release', covers: ['gates'] },
    { id: 'cccccccccccc', delegate: 'cards', expires: '2026-12-20T00:00:00Z', phases: null, class: null, covers: ['card-tool'] },
  ];
  assert.deepEqual(delegationsReaching(grants, 3, 'manual copy review').map((one) => one.delegate), ['rev']);
  assert.deepEqual(delegationsReaching(grants, 4, 'manual release sign-off').map((one) => one.delegate), ['pat']);
  const view = buildInbox({
    gateNoteMax: 8000,
    flags: { allowWrites: true },
    plans: [{
      slug: 'demo', delegations: grants,
      phases: [{ phase: 3, title: 'review', state: 'ready', gated: true, gateCheck: 'manual copy review', gateKind: 'human', gate: { clear: false, kind: 'manual', detail: 'manual copy review' } }],
    }],
  } as never);
  const item = view.items.find((one) => one.kind === 'gate');
  assert.ok(item, 'a gate item');
  assert.match(item!.how, /rev may approve it until 2026-12-20T00:00:00Z \(delegation aaaaaaaaaaaa\)/);
  const says = item!.actions.find((one) => one.verb === 'approve')?.says;
  assert.equal(says?.multiline, true);
  assert.equal(says?.max, 8000);

  const lib = library('demo');
  t.after(lib.cleanup);
  const service = open(t, lib.root);
  const grant = await consoleGrant(service, 'demo', { delegate: 'rev', expires: '7d', phases: [3] });
  const read = await call(service, 'GET', '/api/plans/demo/gate/3');
  assert.deepEqual((read.answer.delegations as { id: string }[]).map((one) => one.id), [grant.id]);
  const other = await call(service, 'GET', '/api/plans/demo/gate/4');
  assert.equal(other.answer.delegations, undefined, 'a grant that does not reach phase 4 is not said there');
});
