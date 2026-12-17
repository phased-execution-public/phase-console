/**
 * A person's terminal QUEUES a run; it never parks it (steady-console phase 8,
 * N-4, #582).
 *
 * Measured on hub 4123 on 2026-12-06, three times: an interactive `claude` the
 * owner had open in the hub root, holding no lock, made a run's ready phase
 * classify `foreign-live` — a situation with no rung — and the run parked with
 * work outstanding until somebody pressed Retry. The admission was already
 * waiting on that terminal, bounded by its inferred lease: the park added
 * nothing but a press.
 *
 *  - TQ-1 a shared-checkout run: the admission names a `session` holder whose
 *    `leaseUntil` is the terminal's inferred lease, the run reads `queued`
 *    (never `parked`), the classifier never says `foreign-live`, and the phase
 *    boards with no press once the lease lapses;
 *  - TQ-2 an isolated run: the same terminal holds nothing, and the phases
 *    board at once;
 *  - TQ-3 a LOCK held by a live foreign session still reads `foreign-live`.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn as spawnProcess } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SKILL_DIR } from '../server/config.ts';
import { Service } from '../server/service.ts';
import { handleApi } from '../server/api/routes.ts';
import { PEER_CLAIM_WINDOW_MS } from '../server/sessions/registry.ts';
import { inferSessionScope } from '../server/sessions/scope-inference.ts';
import { lockPath } from '../server/store.ts';
import { boardHarness, drive, harness, journal, journalled, superRoot } from './lane-harness.ts';

const SCRIPTS = join(SKILL_DIR, 'scripts');
const sleepers: ReturnType<typeof spawnProcess>[] = [];
const services: InstanceType<typeof Service>[] = [];
test.after(() => {
  for (const svc of services) svc.close?.();
  for (const proc of sleepers) proc.kill('SIGKILL');
});

async function hook(svc: InstanceType<typeof Service>, body: Record<string, unknown>): Promise<number> {
  let status = 0;
  const raw = JSON.stringify({ version: 1, ...body });
  const res = { writeHead(code: number) { status = code; return this; }, end() {}, on() { return this; }, writableEnded: false, destroyed: false };
  const req = {
    method: 'POST',
    headers: { host: '127.0.0.1:4123', 'content-type': 'application/json', 'x-phase-console': '1', origin: 'http://127.0.0.1:4123' },
    socket: { remoteAddress: '127.0.0.1' },
    on() { return this; },
    [Symbol.asyncIterator]: async function* () { yield Buffer.from(raw); },
  };
  await handleApi({ service: svc } as never, req as never, res as never, new URL('http://127.0.0.1:4123/hooks/session'));
  return status;
}

async function serviceOn(root: string): Promise<InstanceType<typeof Service>> {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: false,
    scriptsDir: SCRIPTS, logFile: null, converge: false, remoteHosts: [], remoteUsers: [],
  } as never);
  svc.push.announce = (() => null) as never;
  services.push(svc);
  assert.equal(svc.open(root).ok, true);
  await svc.bootSettled;
  return svc;
}

/** A person's `claude` in the root: live, no lock, nothing touched — the unknown lease from `startedAt`. */
async function terminal(svc: InstanceType<typeof Service>, root: string, id: string, startedAt: number): Promise<void> {
  const proc = spawnProcess('sleep', ['300'], { stdio: 'ignore' });
  sleepers.push(proc);
  assert.equal(await hook(svc, {
    session_id: id, event: 'SessionStart', cwd: root, root, pid: proc.pid,
    user: 'sam', host: 'laptop', source: 'startup', at: new Date(startedAt).toISOString(),
  }), 200);
  assert.equal(svc.sessions.presence(id), 'live');
}

/**
 * The Service's scheduler, named before the Service exists: a harness copies its
 * deps when it builds the Runner, and the Service is opened on the harness's root
 * after that. Every read goes to the real scheduler, its methods bound to it.
 */
function late(get: () => object): object {
  return new Proxy({}, {
    get: (_target, key) => {
      const target = get();
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
    has: (_target, key) => key in get(),
  });
}

async function until(check: () => boolean, ms: number, what: string): Promise<void> {
  for (const deadline = Date.now() + ms; Date.now() < deadline;) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`timed out after ${ms} ms waiting for ${what}`);
}

/* ------------------------------------------------------------------ TQ-1 */

test('TQ-1 — a shared-checkout run queues behind a terminal\'s inferred lease, reads queued, never foreign-live, and boards by itself when the lease lapses', async () => {
  let svc!: InstanceType<typeof Service>;
  const statuses: string[] = [];
  const h = boardHarness({
    states: { 1: 'ready' },
    deps: {
      // The Service's own wiring: its scheduler (whose `peers` is the peer
      // feed) and the boarding belt-check over the same feed.
      scheduler: late(() => svc.scheduler),
      peers: (slug: string, phase: number, excluding: readonly (string | undefined)[], tree?: string) =>
        svc.peersInRepository(h.root, { slug, phase }, excluding, undefined, tree),
    },
  });
  svc = await serviceOn(h.root);
  // The lease ends a few seconds from now: long enough to see the queue, short
  // enough to see it end. It is the window REG-3 bounds, from the newest start.
  const LEASE_LEFT_MS = 12_000;
  await terminal(svc, h.root, 'tq-term-0001', Date.now() - PEER_CLAIM_WINDOW_MS + LEASE_LEFT_MS);
  const lease = inferSessionScope({ root: h.root, record: svc.sessions.get('tq-term-0001')!, touches: null, now: Date.now() });
  assert.equal(lease.basis, 'unknown');
  assert.ok(lease.leaseUntil && lease.leaseUntil > Date.now());

  const onRun = setInterval(() => { const s = h.runner.current()?.status; if (s && statuses.at(-1) !== s) statuses.push(s); }, 10);
  try {
    await h.runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
    await until(() => journalled(h, 'phase.queued').length > 0, LEASE_LEFT_MS - 2_000, 'phase 1 to queue behind the terminal');
    const [queued] = journalled(h, 'phase.queued');
    assert.equal(queued!.headKind, 'session', JSON.stringify(queued));
    assert.equal(queued!.eta, new Date(lease.leaseUntil!).toISOString(), 'the holder\'s leaseUntil IS the terminal\'s inferred lease');
    assert.equal(h.runner.current()!.status, 'queued', 'the run reads queued');
    assert.deepEqual(h.spawned, [], 'nothing boards beside the terminal');

    // The classifier reads the terminal as a fact, never a situation.
    const { evidence, situation } = await svc.classifyPhase('demo', 1, h.runner.current()!, { 1: 'ready' });
    assert.equal(evidence.lock, null);
    assert.equal(evidence.registry?.peer, true, 'the terminal is still named');
    assert.notEqual(situation.id, 'foreign-live');

    // No press: the scheduler's lock timer re-scans at the lease's end.
    await h.runner.wait();
    assert.deepEqual(h.spawned, [1], 'the phase boarded once the lease lapsed');
    assert.ok(Date.now() >= lease.leaseUntil!, 'and not before');
    assert.ok(!statuses.includes('parked'), `never parked: ${statuses.join(' → ')}`);
    assert.deepEqual(journalled(h, 'run.park'), []);
  } finally {
    clearInterval(onRun);
  }
});

/* ------------------------------------------------------------------ TQ-2 */

test('TQ-2 — an isolated run is not held by a terminal at the shared root: its phases board at once', async () => {
  const { root } = superRoot();
  let svc!: InstanceType<typeof Service>;
  const h = harness(root, { 1: 'web', 2: 'web' }, {
    // The plan's scope maps to a repository under the root, so the run gets a
    // checkout of its own (without it the run is refused one and shares the root).
    planScope: () => ['web'],
    scheduler: late(() => svc.scheduler),
    peers: (slug: string, phase: number, excluding: readonly (string | undefined)[], tree?: string) =>
      svc.peersInRepository(root, { slug, phase }, excluding, undefined, tree),
  });
  svc = await serviceOn(root);
  // A fresh terminal: its lease has the whole ten minutes left.
  await terminal(svc, root, 'tq-term-0002', Date.now());
  // The teeth: a shared-checkout admission of the same scope waits on it…
  assert.deepEqual(svc.scheduler.wouldBlock({ slug: 'demo', phase: 1, runId: 'shared-probe', scope: ['web'], tree: root })
    .filter((holder) => holder.kind === 'session').map((holder) => holder.session), ['tq-term-0002']);
  // …and so does one whose tree is the root as git spells it, symlinks
  // resolved (on macOS `$TMPDIR` is `/var/…` typed and `/private/var/…` real):
  // the shared root under another spelling is still the shared root.
  assert.deepEqual(svc.peersInRepository(root, { slug: 'demo', phase: 1 }, [], undefined, realpathSync(root))
    .map((peer) => peer.sessionId), ['tq-term-0002']);

  const timer = new Promise<'stuck'>((resolve) => { setTimeout(() => resolve('stuck'), 120_000).unref(); });
  const outcome = await Promise.race([drive(h, {}), timer]);
  assert.notEqual(outcome, 'stuck', 'the isolated run never waited out the terminal\'s ten-minute lease');
  assert.equal((outcome as { checkout?: string }).checkout, 'worktree', 'the run boarded into a checkout of its own');
  assert.deepEqual(h.requests.map((request) => /BOOT phase (\d+)/.exec(request.prompt)?.[1]).sort(), ['1', '2']);
  const sessionQueues = journal(root, 'phase.queued').filter((line) => (line.data as { headKind?: string })?.headKind === 'session');
  assert.deepEqual(sessionQueues, [], 'no admission of the isolated run ever named the terminal');
});

/* ------------------------------------------------------------------ TQ-3 */

const ONE_PHASE = `---
slug: demo
created: 2026-12-07
status: active
phases: 1
---

# demo

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | one | — | — | app | it works |

## Phases

### Phase 1 — one
- **Verification:**
  - \`true\`
`;

test('TQ-3 — a LOCK held by a live foreign session still reads foreign-live', async () => {
  const h = boardHarness({ states: { 1: 'ready' } });
  writeFileSync(join(h.root, 'docs', 'plans', 'demo.md'), ONE_PHASE);
  // The handoffs folder exists before the console opens the root, as it does in any plan that has run.
  mkdirSync(join(h.root, 'docs', 'handoffs', 'demo', '.locks'), { recursive: true });
  const svc = await serviceOn(h.root);
  await terminal(svc, h.root, 'tq-term-0003', Date.now());
  const handoffs = join(h.root, 'docs', 'handoffs');
  const now = Math.floor(Date.now() / 1000);
  const file = lockPath(handoffs, 'demo', 1);
  writeFileSync(file, `slug=demo\nphase=1\nowner=sam@laptop\nhost=laptop\nclaimed_at=${now}\nlease_until=${now + 7200}\nscope=all\nsession=tq-term-0003\n`);
  svc.store?.refresh([join(handoffs, 'demo', '.locks')]);
  const { evidence, situation } = await svc.classifyPhase('demo', 1, null, { 1: 'ready' });
  assert.ok(evidence.lock, 'the lock is read');
  assert.equal(situation.id, 'foreign-live', 'a claim on disk by a live session is the one foreign-live');
});
