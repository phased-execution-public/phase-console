/**
 * A kept lane against its holder's wait budget (steady-console phase 14, #475).
 *
 * 2026-10-31: phase 10 of a run waited on its own detached job (a `cmd:`
 * probe of the build it left running) and KEPT its lane, so phases 11–13 of
 * the same run were held off the tree — rightly. But nothing read them as
 * driven (each was `phase.undriven` within the half hour), nothing let the
 * keep go when the job ended, and once phase 10's wait budget ran out the
 * watch clock refused the probe while the keep still stood: a job no budget
 * bounded held the tree, and no person was told.
 *
 *   LKB-1  past phase 10's wait budget, with its keep on a live job, the inbox
 *          raises exactly ONE `lane-kept-overdue` item — naming the pid, the
 *          command, how long it has run and the tree — with *Keep waiting* and
 *          *Release the lane* (`POST /api/lane/unkeep {slug, phase: 10}`); none
 *          before the budget's end; the held siblings 11–13 raise no
 *          `undriven` item, in the inbox or in Your turn;
 *   LKB-2  *Keep waiting* settles it until the fact changes: the same job keeps
 *          it settled, another job (or the paths) raises it again;
 *   LKB-3  `POST /api/lane/unkeep {slug, phase}` on a stored run drops the keep
 *          and journals `phase.lane-unkept {by, stored}` with the keep as it
 *          stood; a phase that keeps nothing is a 409, no phase a 400, and the
 *          press is refused without `--allow-run`.
 *
 * The rest of the replay is the runner's, in `lane-keeps.test.ts` (LK-6: held
 * siblings serial behind the holder, never undriven, the keep gone at the
 * job's end and the sibling boarded; LK-7: a person's `unkeep` boards the
 * sibling while the job runs on) and `watch-scheduler.test.ts` (WS-7: the
 * probe asked past the budget on its slowest step and once at the job's end).
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { buildInbox } = await import('../server/inbox.ts');
const { turnView } = await import('../server/turn/index.ts');
const { MACHINE_WORDS } = await import('../server/turn/compose.ts');
const { newRun, phaseRecord, saveRun, loadRun } = await import('../server/runner/state.ts');
const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { journalFile } = await import('../server/runner/run-paths.ts');
import type { RunState } from '../server/runner/state.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-10-31T09:00:00.000Z');
const TREE = '/work/hub/.worktrees/runs/demo/r10/integration';
const JOB = { pid: 48_213, command: 'npm run build:all # the detached build', startedAt: new Date(T0 - 5 * MIN).toISOString() };

/** The 2026-10-31 run as the inbox reads it: phase 10 keeps its lane on its job, 11–13 held behind it. */
function facts(keep: { jobs?: typeof JOB[]; paths?: number } = { jobs: [JOB] }, acks?: Record<string, unknown>) {
  const held = (phase: number) => ({ phase, status: 'queued', lockWaitSince: new Date(T0 + MIN).toISOString() });
  return {
    flags: { allowRun: true, allowWrites: true },
    ...(acks ? { acks } : {}),
    runs: [{
      id: 'r10', slug: 'demo', status: 'waiting', updatedAt: new Date(T0).toISOString(),
      phases: {
        10: {
          phase: 10, status: 'waiting', parkedUntil: new Date(T0 + 30 * MIN).toISOString(),
          parkReason: 'the detached build',
          declared: {
            status: 'waiting-external', reason: 'the detached build', watch: ['cmd:test -f /work/hub/build.rc'],
            at: new Date(T0).toISOString(), budget: { ms: HOUR },
          },
          keepsLane: {
            at: new Date(T0).toISOString(), reason: 'detached-verify', paths: keep.paths ?? 0, tree: TREE,
            ...(keep.jobs ? { jobs: keep.jobs } : {}),
          },
        },
        11: held(11), 12: held(12), 13: held(13),
      },
    }],
  };
}

/** The items of one stall kind — the kind is the last word of a stall's id (`stall:<slug>:<phase>:<run>:<kind>`). */
const stalls = (items: readonly { id: string }[], kind: string) => items.filter((item) => item.id.startsWith('stall:') && item.id.endsWith(`:${kind}`));
const overdue = (items: readonly { id: string }[]) => stalls(items, 'lane-kept-overdue');

test('LKB-1 (#475): past the wait budget the keep on a live job is ONE item naming the pid, the command, its age and the tree — and nothing undriven', () => {
  const before = buildInbox(facts() as never, T0 + 50 * MIN, { all: true });
  assert.deepEqual(overdue(before.items), [], 'nothing while the budget lasts');

  const now = T0 + 2 * HOUR;
  const inbox = buildInbox(facts() as never, now, { all: true });
  const items = overdue(inbox.items);
  assert.equal(items.length, 1, `one item for the one keep: ${JSON.stringify(inbox.items.map((i) => i.id))}`);
  const item = items[0]! as unknown as {
    id: string; kind: string; severity: string; phase: number; title: string; need: string; fingerprint?: string;
    options?: { id: string; verb?: { endpoint: string; body?: Record<string, unknown> } }[];
  };
  assert.equal(item.kind, 'stall');
  assert.equal(item.severity, 'needs-you');
  assert.equal(item.phase, 10);
  assert.match(item.need, new RegExp(`pid ${JOB.pid}`), 'the pid');
  assert.ok(item.need.includes(JOB.command), 'the command');
  assert.match(item.need, /running for 2 h/, 'how long it has run');
  assert.ok(item.need.includes(TREE), 'the tree');
  assert.ok(item.fingerprint, 'a fingerprint of the fact');
  const options = item.options ?? [];
  assert.ok(options.some((option) => option.id === 'keep-waiting'), 'Keep waiting');
  const release = options.find((option) => option.verb?.endpoint === '/api/lane/unkeep');
  assert.ok(release, `Release the lane: ${JSON.stringify(options)}`);
  assert.deepEqual(release!.verb!.body, { slug: 'demo', phase: 10 });
  assert.deepEqual(stalls(inbox.items, 'undriven'), [], 'the held siblings are not undriven');

  // Your turn draws it as one whole card, in a person's words.
  const turn = turnView(inbox, { now });
  const cards = Object.values(turn.groups).flat().filter((card) => card.item === item.id);
  assert.equal(cards.length, 1, 'one card in Your turn');
  const card = cards[0]!;
  assert.ok(card.title.length <= 80, card.title);
  for (const words of [card.title, card.need, card.how]) assert.doesNotMatch(String(words ?? ''), MACHINE_WORDS);
  const allCards = [...Object.values(turn.groups).flat(), ...turn.headsUp];
  assert.deepEqual(allCards.filter((c) => /undriven/i.test(`${c.title} ${c.item}`)), [], 'and no undriven card');
});

test('LKB-2 (#475): Keep waiting settles it until the fact changes — another job raises it again', () => {
  const now = T0 + 2 * HOUR;
  const first = overdue(buildInbox(facts() as never, now, { all: true }).items)[0]! as unknown as { id: string; fingerprint: string };
  const acks = { [first.id]: { at: new Date(now).toISOString(), by: 'operator', answer: 'keep-waiting', fingerprint: first.fingerprint } };
  const settled = overdue(buildInbox(facts({ jobs: [JOB] }, acks) as never, now + MIN, { all: true }).items);
  assert.equal(settled.length, 1);
  assert.ok((settled[0] as { ack?: unknown }).ack, 'settled while the same job runs');
  assert.deepEqual(overdue(buildInbox(facts({ jobs: [JOB] }, acks) as never, now + MIN).items), [], 'and off the open list');

  const another = { ...JOB, pid: 48_377, startedAt: new Date(now).toISOString() };
  const changed = overdue(buildInbox(facts({ jobs: [JOB, another] }, acks) as never, now + MIN, { all: true }).items);
  assert.equal(changed.length, 1);
  assert.equal((changed[0] as { ack?: unknown }).ack, undefined, 'another job is a new fact: asked again');
  const paths = overdue(buildInbox(facts({ jobs: [JOB], paths: 3 }, acks) as never, now + MIN, { all: true }).items);
  assert.equal((paths[0] as { ack?: unknown }).ack, undefined, 'so are paths left uncommitted');
  assert.match(String((paths[0] as { need?: string }).need), /3 uncommitted paths/);
});

/* ------------------------------------------------------------------ *
 * LKB-3 — the lane verb, through the routes
 * ------------------------------------------------------------------ */

const trash: string[] = [];
process.on('exit', () => {
  for (const dir of trash) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
});

const PLAN = `---
slug: demo
created: 2026-10-30
status: active
phases: 3
---

# demo

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | build | — | — | app | it builds |
| 2 | ledger | — | — | app | it adds up |
| 3 | report | — | — | app | it reads |

## Phases

### Phase 1 — build
- **Size:** S

### Phase 2 — ledger
- **Size:** S

### Phase 3 — report
- **Size:** S
`;

type Captured = { status: number; body: Record<string, unknown> };

async function call(svc: unknown, path: string, body: unknown): Promise<Captured> {
  const { handleApi } = await import('../server/api/routes.ts');
  const out: Captured = { status: 0, body: {} };
  const payload = JSON.stringify(body);
  const req = {
    method: 'POST',
    headers: { 'x-phase-console': '1', host: '127.0.0.1:4130', 'user-agent': 'Mozilla/5.0' },
    socket: { remoteAddress: '127.0.0.1' },
    on() { return this; },
    [Symbol.asyncIterator]: async function* () { yield Buffer.from(payload, 'utf8'); },
  };
  const res = {
    req,
    writeHead(status: number) { out.status = status; return this; },
    end(chunk: unknown) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
      try { out.body = JSON.parse(text) as Record<string, unknown>; } catch { out.body = { text }; }
    },
    setHeader() { return this; },
    on() { return this; },
  };
  await handleApi({ service: svc } as never, req as never, res as never, new URL(`http://127.0.0.1${path}`));
  return out;
}

function console_(root: string, allowRun: boolean) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun, allowAccounts: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  return svc;
}

test('LKB-3 (#475): POST /api/lane/unkeep lets a stored run\'s keep go, journalled with who — 409 with nothing kept, 400 with no phase, refused without --allow-run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-lane-unkeep-'));
  trash.push(root);
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', 'demo'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), PLAN, 'utf8');
  const run: RunState = newRun({ slug: 'demo', root } as never);
  run.status = 'parked';
  Object.assign(phaseRecord(run, 1), {
    status: 'waiting',
    keepsLane: { at: new Date(T0).toISOString(), reason: 'detached-verify', sessionId: 'sid-1', paths: 0, tree: TREE, jobs: [JOB] },
  });
  phaseRecord(run, 2).status = 'pending';
  phaseRecord(run, 3).status = 'pending';
  saveRun(run);

  const bareConsole = console_(root, false);
  try {
    const refused = await call(bareConsole, '/api/lane/unkeep', { slug: 'demo', phase: 1 });
    assert.equal(refused.status, 403, `refused without --allow-run: ${JSON.stringify(refused.body)}`);
    assert.ok(loadRun(root, 'demo', run.id, null)!.phases['1']!.keepsLane, 'and the keep stands');
  } finally {
    bareConsole.close();
  }

  const svc = console_(root, true);
  try {
    const bare = await call(svc, '/api/lane/unkeep', { slug: 'demo' });
    assert.equal(bare.status, 400, JSON.stringify(bare.body));
    const done = await call(svc, '/api/lane/unkeep', { slug: 'demo', phase: 1, by: 'operator', reason: 'the build is mine to watch' });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.deepEqual((done.body.unkeep as { phase?: number })?.phase, 1);
    const after = loadRun(root, 'demo', run.id, null)!;
    assert.equal(after.phases['1']!.keepsLane, undefined, 'the keep is gone');
    assert.equal(after.phases['1']!.status, 'waiting', 'the phase waits on as before');
    const lines = readFileSync(journalFile(root, 'demo', run.id), 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { event: string; phase?: number; data?: Record<string, unknown> });
    const unkept = lines.filter((line) => line.event === 'phase.lane-unkept');
    assert.equal(unkept.length, 1, JSON.stringify(unkept));
    assert.equal(unkept[0]!.phase, 1);
    assert.equal(unkept[0]!.data?.stored, true);
    assert.equal(typeof unkept[0]!.data?.by, 'string');
    assert.equal(unkept[0]!.data?.reason, 'detached-verify', 'the keep as it stood');
    assert.deepEqual((unkept[0]!.data?.jobs as { pid: number }[]).map((job) => job.pid), [JOB.pid]);
    assert.equal(unkept[0]!.data?.tree, TREE);

    const again = await call(svc, '/api/lane/unkeep', { slug: 'demo', phase: 1 });
    assert.equal(again.status, 409, `nothing kept, nothing to let go: ${JSON.stringify(again.body)}`);
  } finally {
    svc.close();
  }
});
