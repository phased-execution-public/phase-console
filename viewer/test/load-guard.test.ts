/**
 * A loaded machine admits nothing new (control-tower phase 100, #135 G.27).
 *
 * On 2026-09-25 the load average reached 81 on a 14-core machine: four plans'
 * verifications stacked on each other, timing tests flaked, and every flake
 * was a red someone had to re-run. Nothing on the server read the load.
 *
 *   LP-6  the guard is ON by default at 1.5 × the machine's cores over the
 *         5-minute average (`loadGuardFactor: 0` switches it off); above it
 *         every NEW admission waits on the `machine load` holder, which names
 *         the load, the threshold and the cores — a clock holder, never capped
 *         — while every live lane carries on; below it the next scan admits;
 *         the queue view shows the reading, and `POST /api/queue/policy`
 *         moves the factor.
 *
 * Since one-pool phase 26 (#243) the reading is CPU busy over 30 s (85 % at
 * the default factor) with the 5-minute average as a ceiling only
 * (`factor × cores × 2`) — `load-reading.test.ts` holds the recorded cases —
 * and:
 *
 *   LP-7  a phase RESUMING its own work (a `partial` declared moments ago) is
 *         not new work: the guard does not hold it, and every other holder
 *         still does.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { Scheduler } = await import('../server/runner/scheduler.ts');
const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { DEFAULT_LOAD_FACTOR, LOAD_HOLDER, loadGuardFactor, loadReading } = await import('../shared/orchestration-model.js');

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('LP-6: the guard is on by default at 1.5 × cores; 0 switches it off; anything unreadable is the default', () => {
  assert.equal(DEFAULT_LOAD_FACTOR, 1.5);
  assert.equal(loadGuardFactor({}), 1.5);
  assert.equal(loadGuardFactor(undefined), 1.5);
  assert.equal(loadGuardFactor({ loadGuardFactor: 2 }), 2);
  assert.equal(loadGuardFactor({ loadGuardFactor: 0 }), null, 'zero is off, like the start ceiling\'s limits');
  assert.equal(loadGuardFactor({ loadGuardFactor: 'lots' }), 1.5);
  assert.deepEqual(loadReading({ avg5: 44.4, cores: 14, factor: 1.5 }), {
    avg5: 44.4, cores: 14, factor: 1.5, threshold: 42, busy: null, busyLimit: 0.85, own: null, ownShare: null, foreign: false, holding: true, cause: 'ceiling',
  });
  assert.equal(loadReading({ avg5: 42, cores: 14, factor: 1.5 }).holding, false, 'AT the ceiling is not over it');
  assert.equal(loadReading({ avg5: 22.4, cores: 14, factor: 1.5, busy: 0.3 }).holding, false, 'the old threshold, with the CPU idle: admits (#243)');
  assert.equal(loadReading({ avg5: 99, cores: 14, factor: null, busy: 1 }).holding, false, 'off holds nothing');
});

test('LP-6: above the threshold every NEW admission waits on the machine load, named; live lanes carry on; below it the next scan admits', async () => {
  let sample = { avg5: 3, cores: 14, factor: 1.5 as number | null, busy: 0.1 };
  const scheduler = new Scheduler({ max: 4, load: () => sample });
  const live = await scheduler.admit({ slug: 'alpha', phase: 1, runId: 'aaaa', scope: ['app'] });

  sample = { avg5: 30.2, cores: 14, factor: 1.5, busy: 0.93 };
  const fresh = scheduler.admit({ slug: 'beta', phase: 2, runId: 'bbbb', scope: ['docs'] });
  for (let i = 0; i < 5; i++) await tick();
  const [entry] = scheduler.snapshot().entries;
  assert.ok(entry, 'the new admission waits');
  assert.equal(entry!.waitingOn[0]?.slug, LOAD_HOLDER);
  assert.match(entry!.waitingOn[0]!.owner, /CPU 93 % over the last 30 s, over 85 % \(5-min load 30\.2 on 14 cores\)/);
  assert.equal(entry!.waitingOn[0]!.clock, true, 'a clock holder: the two-hour cap never parks a phase for the machine\'s load');
  assert.deepEqual(scheduler.snapshot().grants.map((g) => g.slug), ['alpha'], 'the live lane is untouched');
  assert.equal(scheduler.snapshot().load?.holding, true, 'the snapshot carries the reading');
  assert.equal(scheduler.wouldBlock({ slug: 'gamma', phase: 3, runId: 'cccc', scope: ['site'] })[0]?.slug, LOAD_HOLDER, 'asked before joining, the answer is the same');

  sample = { avg5: 12, cores: 14, factor: 1.5, busy: 0.4 };
  scheduler.poll();
  const grant = await fresh;
  assert.equal(grant.slug, 'beta', 'the load fell: the next scan admits');

  sample = { avg5: 99, cores: 14, factor: null, busy: 1 };
  const off = await scheduler.admit({ slug: 'gamma', phase: 3, runId: 'cccc', scope: ['site'] });
  assert.equal(off.slug, 'gamma', 'switched off, the guard holds nothing');
  for (const g of [live, grant, off]) scheduler.release(g);
  scheduler.close();
});

test('LP-7: a phase resuming its own work keeps its place under load — every other holder still governs it (#243)', async () => {
  const scheduler = new Scheduler({ max: 4, load: () => ({ avg5: 10, cores: 14, factor: 1.5, busy: 0.95 }) });
  const fresh = { slug: 'beta', phase: 2, runId: 'bbbb', scope: ['docs'] };
  assert.equal(scheduler.wouldBlock(fresh)[0]?.slug, LOAD_HOLDER, 'new work waits on the machine');
  assert.deepEqual(scheduler.wouldBlock({ ...fresh, resumed: true }), [], 'a resume does not');
  const grant = await scheduler.admit({ ...fresh, resumed: true });
  assert.equal(grant.slug, 'beta', 'it boards at once, the machine still busy');
  // A resume is not an exemption from scope: its sibling on the same tree waits as ever.
  const sibling = scheduler.admit({ slug: 'beta', phase: 3, runId: 'bbbb', scope: ['docs'], resumed: true });
  for (let i = 0; i < 5; i++) await tick();
  assert.notEqual(scheduler.snapshot().entries[0]?.waitingOn[0]?.slug, LOAD_HOLDER, 'held by the scope, not the load');
  assert.equal(scheduler.snapshot().entries.length, 1);
  scheduler.release(grant);
  scheduler.release(await sibling);
  scheduler.close();

  const { resumingOwnWork, RESUME_ADMISSION_GRACE_MS } = await import('../server/runner/runner-control.ts');
  const now = Date.parse('2026-10-18T12:00:00Z');
  assert.equal(resumingOwnWork({ lastPartial: { sessionId: 's', reason: 'context', at: new Date(now - 60_000).toISOString() } }, now), true);
  assert.equal(resumingOwnWork({ lastPartial: { sessionId: 's', reason: 'context', at: new Date(now - RESUME_ADMISSION_GRACE_MS - 1).toISOString() } }, now), false,
    'a partial long ago is new work again');
  assert.equal(resumingOwnWork({}, now), false);
});

test('LP-6: the console reads this machine\'s load against its cores, shows it on the queue, and the factor moves through the policy route', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-load-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => {}) as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  try {
    const reading = svc.loadGuard();
    assert.equal(reading.factor, 1.5, 'on by default');
    assert.equal(reading.cores, availableParallelism());
    assert.equal(reading.threshold, Math.round(1.5 * availableParallelism() * 2 * 100) / 100, 'the 5-minute ceiling');
    assert.equal(reading.busyLimit, 0.85);
    assert.ok(reading.busy === null || (reading.busy >= 0 && reading.busy <= 1), 'and what the CPU did');

    const { handleApi } = await import('../server/api/routes.ts');
    const call = async (method: 'GET' | 'POST', path: string, body: unknown = {}) => {
      const out = { status: 0, body: {} as Record<string, unknown> };
      const payload = JSON.stringify(body);
      const req = {
        method, headers: { 'x-phase-console': '1', host: '127.0.0.1:4130', 'user-agent': 'Mozilla/5.0' },
        socket: { remoteAddress: '127.0.0.1' }, on() { return this; },
        [Symbol.asyncIterator]: async function* () { yield Buffer.from(payload, 'utf8'); },
      };
      const res = {
        req, writeHead(status: number) { out.status = status; return this; },
        end(chunk: unknown) { try { out.body = JSON.parse(String(chunk ?? '')); } catch { out.body = {}; } },
        setHeader() { return this; }, on() { return this; },
      };
      await handleApi({ service: svc } as never, req as never, res as never, new URL(`http://127.0.0.1${path}`));
      return out;
    };
    const queue = await call('GET', '/api/queue');
    const load = queue.body.load as { factor: number; cores: number; threshold: number; holding: boolean };
    assert.equal(load.factor, 1.5, 'the queue page shows the guard and this machine\'s reading');
    assert.equal(load.cores, availableParallelism());

    assert.equal((await call('POST', '/api/queue/policy', { loadFactor: 2, reason: 'a 14-core box takes more' })).status, 200);
    assert.equal(svc.loadGuard().factor, 2);
    assert.equal((await call('POST', '/api/queue/policy', { loadFactor: 0 })).status, 200);
    assert.equal(svc.loadGuard().factor, null, 'off');
    assert.equal(svc.loadGuard().holding, false);
    assert.equal((await call('POST', '/api/queue/policy', { loadFactor: -1 })).status, 400);
  } finally {
    svc.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('LP-8 (N-11): with the CPU at 97 % and this console\'s own trees at 12 % the guard does not hold — a person\'s e2e run is not its load; at 90 % it holds; ps failing holds as today', async () => {
  const { OwnLoadSampler } = await import('../server/load-reading.ts');
  const { setCpuTableReader } = await import('../server/pid.ts');
  const { loadReason } = await import('../shared/orchestration-model.js');
  const me = process.pid;
  // 10 cores. This console: 120 % of one core (12 % of the machine) beside an e2e run of 850 %.
  let table: { pid: number; ppid: number; pgid: number; pcpu: number }[] | null = [
    { pid: me, ppid: 1, pgid: me, pcpu: 20 },
    { pid: 7001, ppid: me, pgid: me, pcpu: 100 },
    { pid: 8000, ppid: 1, pgid: 8000, pcpu: 0 },
    { pid: 8001, ppid: 8000, pgid: 8000, pcpu: 850 },
  ];
  const told: string[] = [];
  const previous = setCpuTableReader(() => table);
  const sampler = new OwnLoadSampler({ roots: () => ({ pids: [], groups: [] }), cores: () => 10, intervalMs: 3_600_000, onUnread: (why) => told.push(why) });
  const sample = () => ({ avg5: 20, cores: 10, factor: 1.5 as number | null, busy: 0.97, own: sampler.own() });
  const scheduler = new Scheduler({ max: 4, load: sample });
  try {
    await sampler.sample();
    const reading = loadReading(sample());
    assert.equal(reading.holding, false, 'the machine is over its line, the console is not the cause');
    assert.equal(reading.foreign, true);
    assert.match(loadReason(reading), /CPU 97 %.*this console's own trees 12 %/, 'both figures in the sentence');
    const live = await scheduler.admit({ slug: 'alpha', phase: 1, runId: 'aaaa', scope: ['app'] });
    assert.equal(live.slug, 'alpha', 'a lane boards at once under a foreign load');

    table = [{ pid: me, ppid: 1, pgid: me, pcpu: 20 }, { pid: 7001, ppid: me, pgid: me, pcpu: 880 }];
    await sampler.sample();
    const mine = loadReading(sample());
    assert.deepEqual([mine.holding, mine.cause, mine.foreign], [true, 'cpu', false], 'its own trees at 90 %: held on cpu');
    const fresh = scheduler.admit({ slug: 'beta', phase: 2, runId: 'bbbb', scope: ['docs'] });
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(scheduler.snapshot().entries[0]?.waitingOn[0]?.slug, LOAD_HOLDER, 'a new admission waits');
    void fresh;

    table = null;
    await sampler.sample();
    const unread = loadReading(sample());
    assert.deepEqual([unread.holding, unread.cause, unread.own], [true, 'cpu', null], 'ps failing: the machine-wide rule, as today');
    assert.deepEqual(told, ['ps could not answer'], 'load.own-unread, once');
    await sampler.sample();
    assert.equal(told.length, 1, 'and not again within the minute');
  } finally {
    sampler.stop();
    scheduler.close();
    setCpuTableReader(previous);
  }
});
