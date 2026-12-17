/**
 * The MCP probe runs when its answer is needed (steady-console phase 7, N-62,
 * issue #640).
 *
 * The probe was a full `claude` and six MCP servers every five minutes: 1,635
 * starts on one console, each up to 183 s under load, and the inbox's own read
 * of the registry reset its back-off. It now runs once at the start and then
 * once an hour, when somebody opens the MCP page on an answer older than the
 * TTL, or before a boarding that names a stale server — never under load, and
 * it touches the inbox only when a status or a tool list changed.
 *
 *   MC-1 — 24 hours of an injected clock, the inbox building every 2 s, nobody
 *          on the page: 25 probes, not 288, and not one `mcp` event or inbox
 *          revision after the first answer;
 *   MC-2 — a page opened on an answer older than 5 minutes probes once (door
 *          `mcp-health-probe`, `via: event`); on a fresh one, not at all;
 *   MC-3 — a load above the guard's factor probes nothing and says so in
 *          `mcp.probe.skipped`;
 *   MC-4 — a probe that found something NEW emits `mcp` once.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { recent } from '../server/log.ts';
import * as mcpModule from '../server/mcp/index.ts';
import { Service } from '../server/service.ts';
import { SKILL_DIR } from '../server/config.ts';

const { Mcp } = mcpModule;
const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-08T00:00:00.000Z');
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Harness = {
  svc: Service; mcp: InstanceType<typeof Mcp>;
  probes: number[]; actors: { door: string; via: string }[];
  at: (ms: number) => void; load: { avg5: number; cores: number; factor: number | null };
  status: { value: 'connected' | 'failed'; tools: string[] };
  events: () => number; revision: () => number; cleanup: () => void;
};

async function harness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'pc-cadence-'));
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  let clock = T0;
  const probes: number[] = [];
  const actors: { door: string; via: string }[] = [];
  const load = { avg5: 0.2, cores: 4, factor: 1.5 as number | null };
  const status = { value: 'connected' as 'connected' | 'failed', tools: ['a', 'b'] };
  let events = 0;
  svc.onEvent((event) => { if (event === 'mcp') events++; });
  const mcp = new Mcp({
    exec: async () => ({ stdout: '' }),
    platform: 'darwin',
    now: () => clock,
    onChange: () => (svc as unknown as { emitMcp(): void }).emitMcp(),
    probeFn: async () => {
      probes.push(clock);
      return { servers: [{ id: 's1', status: status.value, tools: status.tools }], checkedAt: new Date(clock).toISOString() };
    },
    ceiling: { admit: (actor: { door?: unknown; via?: unknown }) => { actors.push({ door: String(actor.door), via: String(actor.via) }); return { ok: true }; }, charge: () => {} },
    load: () => load,
  } as never);
  (svc as unknown as { mcp: unknown }).mcp = mcp;
  await mcp.remove('s1');   // the registry file is shared by this file's tests
  await mcp.add({ label: 's1', id: 's1', transport: 'http', url: 'https://mcp.example/s1' });
  await sleep(300);
  probes.length = 0; actors.length = 0;
  return {
    svc, mcp, probes, actors, load, status, at: (ms) => { clock = T0 + ms; },
    events: () => events, revision: () => (svc as unknown as { inboxRevision: number }).inboxRevision,
    cleanup: () => { svc.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

test('MC-1: 24 hours, the inbox building every 2 s, nobody on the page — 25 probes, and nothing after the first answer', async () => {
  const h = await harness();
  try {
    // The clock's own pace is the caller's business; ticking it every five
    // minutes (the old pace) shows the PROBE is what holds the hour.
    await h.mcp.refresh({ cwd: '/w' });
    await sleep(300);
    const events = h.events(); const revision = h.revision();
    assert.equal(h.probes.length, 1, 'once at the start');
    for (let ms = 0; ms <= 24 * HOUR; ms += 2_000) {
      h.at(ms);
      await h.svc.listMcp();   // buildAttention's read, every 2 s
      if (ms % (5 * MIN) === 0) await h.mcp.refresh({ cwd: '/w' });
    }
    await sleep(300);
    assert.equal(h.probes.length, 25, `25 probes in 24 hours (got ${h.probes.length}), not 288`);
    assert.equal(h.events() - events, 0, 'a probe that found nothing new emitted no mcp event');
    assert.equal(h.revision() - revision, 0, 'and moved no inbox revision');
  } finally { h.cleanup(); }
});

test('MC-2: a page opened on an answer older than 5 minutes probes once, through the existing door with via event', async () => {
  const h = await harness();
  try {
    await h.mcp.refresh({ cwd: '/w' });
    h.probes.length = 0; h.actors.length = 0;
    h.at(2 * MIN);
    await h.svc.readMcp(); await h.svc.readMcp();
    await sleep(50);
    assert.equal(h.probes.length, 0, 'a fresh answer is served as it is');
    h.at(6 * MIN);
    const rows = await h.svc.readMcp();
    assert.equal(rows.length, 1, 'the cached rows answer at once');
    await h.svc.readMcp();
    await sleep(100);
    assert.equal(h.probes.length, 1, 'one probe for the open on a stale answer');
    assert.deepEqual(h.actors, [{ door: 'mcp-health-probe', via: 'event' }]);
  } finally { h.cleanup(); }
});

test('MC-3: a load above the guard\'s factor probes nothing and writes mcp.probe.skipped', async () => {
  const h = await harness();
  try {
    await h.mcp.refresh({ cwd: '/w' });
    h.probes.length = 0;
    h.load.avg5 = 8;   // 2.0 per core against a factor of 1.5
    h.at(HOUR + MIN);
    await h.mcp.refresh({ cwd: '/w' });
    await h.svc.readMcp();
    await sleep(100);
    assert.equal(h.probes.length, 0, 'the machine is too busy');
    const skipped = recent(5000).filter((entry) => entry.event === 'mcp.probe.skipped');
    assert.ok(skipped.length >= 1, 'journalled');
    assert.equal((skipped.at(-1)!.data as { reason?: string }).reason, 'load');
    assert.equal((skipped.at(-1)!.data as { cores?: number }).cores, 4);
    h.load.avg5 = 1;
    await h.mcp.refresh({ cwd: '/w' });
    assert.equal(h.probes.length, 1, 'calm again, the hourly probe that was due runs');
  } finally { h.cleanup(); }
});

test('MC-4: a probe that found a changed status or tool list emits mcp once', async () => {
  const h = await harness();
  try {
    await h.mcp.refresh({ cwd: '/w' });
    await sleep(300);
    const events = h.events(); const revision = h.revision();
    h.at(HOUR);
    h.status.tools = ['a', 'b', 'c'];
    await h.mcp.refresh({ cwd: '/w' });
    await sleep(300);
    assert.equal(h.events() - events, 1);
    assert.ok(h.revision() > revision, 'the inbox hears about it');
  } finally { h.cleanup(); }
});
