/**
 * A phase resumed when its watch lands, by a recover rung, for its closeout or
 * its repair keeps the run's MCP servers, `--strict-mcp-config` and its plugin
 * set (steady-console phase 10, #575).
 *
 * Only the attempt's spawn armed them. Every other session that does the
 * phase's OWN work — `resumeWithInstruction` (a watch landing on a run nobody
 * drives, a recover rung), the closeout and the repair — spawned with neither,
 * so a phase resumed mid-work lost every tool its plan chose it for, and with no
 * `--strict-mcp-config` the CLI unioned in whatever the machine's own config
 * held. One helper now answers for all four (`sessionLoads`), and under
 * `MCP policy: require` with a server down a resume parks before it spawns, as
 * the boarding does.
 *
 * RKM-1  a recover rung's resume carries `--mcp-config … --strict-mcp-config`
 *        and the plugin set
 * RKM-2  a watch-landed resume carries them too
 * RKM-3  a closeout carries `--strict-mcp-config` ALONE when every server the
 *        phase asked for was lost — an emptied set is still a closed set
 * RKM-4  a repair session carries them
 * RKM-5  under `require` with a server down, the resume parks before it spawns:
 *        `phase.mcp-preflight-parked {vehicle: 'resume'}`, no session
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import { newRun, saveRun, type PhaseRecord, type RunState } from '../server/runner/state.ts';
import { buildArgv, type SpawnOutcome, type SpawnRequest } from '../server/runner/spawn.ts';
import type { PhasePluginSet } from '../server/runner/loads.ts';

type Harness = { root: string; scripts: string; markDone: () => void; cleanup: () => void };

function executable(path: string, body: string): void {
  writeFileSync(path, body, 'utf8');
  chmodSync(path, 0o755);
}

/** One phase, whose board reads `done` once the fake session "writes its handoff" — `resume-caps.test.ts`'s. */
function harness(): Harness {
  const root = mkdtempSync(join(tmpdir(), 'pc-resume-mcp-'));
  const scripts = join(root, 'scripts');
  const stub = join(root, '.stub');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(stub, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  executable(join(scripts, 'phase-graph.sh'), `#!/usr/bin/env bash
S="${stub}"
mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if [ -f "$S/done" ]; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: "
    ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-mode) echo off ;;
  --qa-history) exit 0 ;;
  --boot-prompt) echo "BOOT phase $arg of demo" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`);
  executable(join(scripts, 'phase-lock.sh'), `#!/usr/bin/env bash
[ "\${2:-}" = "status" ] && echo "phase \${3:-?}: free"
exit 0
`);
  executable(join(scripts, 'validate.sh'), '#!/usr/bin/env bash\necho "VALIDATE OK"\n');
  return {
    root, scripts,
    markDone: () => writeFileSync(join(stub, 'done'), '1\n'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function ok(partial: Partial<SpawnOutcome> = {}): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId: 'sess-work', costUsd: 0.5, turns: 4, resultText: 'done',
    durationMs: 10, argv: ['-p', '<prompt>'], injected: 0, ...partial,
  };
}

/** A registry where `ctx7` connects, `gh` needs signing in and `fs` will not connect. */
function mcpDep(configs: string[][]) {
  return {
    preflight: async (ids: string[]) => {
      const blocking = [
        ...(ids.includes('gh') ? [{ id: 'gh', status: 'needs-auth' }] : []),
        ...(ids.includes('fs') ? [{ id: 'fs', status: 'failed', error: { message: 'MCP_FS_ROOT is not set' } }] : []),
      ];
      return { ok: blocking.length === 0, blocking, unknown: [], disabled: [], unconfigured: [] };
    },
    configFor: async (runId: string, phase: number, ids: string[]) => {
      configs.push([...ids]);
      return ids.length ? `/tmp/mcp-${runId}-p${phase}.json` : null;
    },
  };
}

/** The phase's plugin set: one kind, an env word its entries set — what a session loads by. */
const PLUGINS: PhasePluginSet = {
  kinds: ['review'], named: [], enabled: [], already: ['code-review'], missing: [], env: { PE_TEST_PLUGIN_SET: 'review' }, requires: [],
};

type Events = { event: string; data: Record<string, unknown> }[];

function runnerFor(
  h: Harness, spawn: (request: SpawnRequest, n: number) => Promise<SpawnOutcome>,
  mcp: { servers: string[]; policy?: 'require' | 'continue' },
) {
  const events: Events = [];
  const requests: SpawnRequest[] = [];
  const configs: string[][] = [];
  const instance = new Runner({
    scriptsDir: h.scripts,
    spawn: async (request: SpawnRequest) => { requests.push(request); return spawn(request, requests.length); },
    verificationText: () => '`true`',
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
    onEvent: (event: string, data: Record<string, unknown>) => events.push({ event, data }),
    mcp: mcpDep(configs),
    planMcp: () => mcp.servers,
    ...(mcp.policy ? { planMcpPolicy: () => mcp.policy } : {}),
    phasePlugins: () => PLUGINS,
  } as never);
  return { instance, events, requests, configs };
}

const journalled = (events: Events, name: string) => events
  .filter((e) => e.event === 'run:journal' && e.data.event === name)
  .map((e) => (e.data.data ?? {}) as Record<string, unknown>);

const modes = (events: Events) => journalled(events, 'phase.session').map((line) => line.mode);

/** A run stopped on phase 1 after a session that worked and wrote nothing. */
function storedRun(h: Harness, record: Partial<PhaseRecord> = {}, status: RunState['status'] = 'halted'): RunState {
  const state = newRun({ slug: 'demo', root: h.root, model: 'opus' });
  state.status = status;
  state.onlyPhases = [1];
  if (status === 'halted') {
    state.halt = { at: new Date().toISOString(), reason: 'no handoff was written', phase: 1, kind: 'no-handoff' } as never;
  } else {
    state.stoppedBy = 'system';
  }
  state.phases['1'] = {
    phase: 1, status: 'failed', attempts: 1, costUsd: 2, turns: 40, sessionId: 'sess-work', ...record,
  } as PhaseRecord;
  saveRun(state);
  return state;
}

/** The argv the CLI would be handed, from `--mcp-config` on: what #575 is about. */
function mcpArgv(request: SpawnRequest): string[] {
  const argv = buildArgv(request);
  const at = argv.findIndex((word) => word === '--mcp-config' || word === '--strict-mcp-config');
  return at < 0 ? [] : argv.slice(at, argv[at] === '--mcp-config' ? at + 3 : at + 1);
}

/** The session carries the phase's plugin set: its env word. */
const carriesPlugins = (request: SpawnRequest) => request.env?.PE_TEST_PLUGIN_SET === 'review';

test('RKM-1 (#575): a recover rung\'s resume carries the run\'s --mcp-config with --strict-mcp-config, and the phase\'s plugin set', async () => {
  const h = harness();
  try {
    const { instance, events, requests } = runnerFor(h, async () => { h.markDone(); return ok(); }, { servers: ['ctx7'] });
    const state = storedRun(h);
    await instance.recover({
      slug: 'demo', root: h.root, runId: state.id, phase: 1, mode: 'resume',
      instruction: 'Carry on from where you stopped.', by: 'auto-recovery',
    } as never);
    await instance.wait();
    assert.deepEqual(modes(events), ['resume']);
    assert.equal(requests[0].resume, 'sess-work', 'the phase\'s own conversation');
    assert.deepEqual(mcpArgv(requests[0]), ['--mcp-config', `/tmp/mcp-${state.id}-p1.json`, '--strict-mcp-config']);
    assert.ok(carriesPlugins(requests[0]), 'the plugin set rides the resume');
  } finally { h.cleanup(); }
});

test('RKM-2 (#575): a watch-landed resume carries them too', async () => {
  const h = harness();
  try {
    const { instance, events, requests } = runnerFor(h, async () => { h.markDone(); return ok(); }, { servers: ['ctx7'] });
    const past = new Date(Date.now() - 60_000).toISOString();
    const state = storedRun(h, {
      status: 'waiting', parkedUntil: past, parkReason: 'the image build', resumeSessionId: 'sess-work',
      declared: { status: 'waiting-external', reason: 'the image build', at: past },
    } as Partial<PhaseRecord>, 'paused');
    await instance.recover({
      slug: 'demo', root: h.root, runId: state.id, phase: 1, mode: 'resume',
      instruction: 'The external work this phase declared it was waiting on has landed: image:build. Carry on.',
      by: 'watch', settled: true,
    } as never);
    await instance.wait();
    assert.deepEqual(modes(events), ['resume']);
    assert.deepEqual(mcpArgv(requests[0]), ['--mcp-config', `/tmp/mcp-${state.id}-p1.json`, '--strict-mcp-config']);
    assert.ok(carriesPlugins(requests[0]));
  } finally { h.cleanup(); }
});

test('RKM-3 (#575): a closeout carries --strict-mcp-config ALONE when every server the phase asked for was lost, and its plugin set', async () => {
  const h = harness();
  try {
    // Work on disk and no paperwork: the shape a closeout exists for.
    execFileSync('git', ['init', '-q'], { cwd: h.root });
    writeFileSync(join(h.root, 'half-finished.txt'), 'work in flight\n');
    const { instance, events, requests, configs } = runnerFor(h, async (_request, n) => {
      if (n === 1) return ok({ resultText: 'stopped one step short of the handoff' });
      h.markDone();
      return ok({ costUsd: 0.2 });
    }, { servers: ['fs'] });
    const state = storedRun(h);
    await instance.recover({
      slug: 'demo', root: h.root, runId: state.id, phase: 1, mode: 'resume',
      instruction: 'Carry on from where you stopped.', by: 'auto-recovery',
    } as never);
    await instance.wait();
    assert.deepEqual(modes(events), ['resume', 'closeout']);
    assert.deepEqual(configs, [], 'nothing reachable, so no file is written');
    for (const request of requests) {
      assert.deepEqual(mcpArgv(request), ['--strict-mcp-config'], 'an emptied set is still a CLOSED set — never the machine\'s own servers');
      assert.ok(carriesPlugins(request));
    }
    assert.ok(journalled(events, 'phase.mcp-degraded').length >= 1, 'and the set it degraded is said, as the boarding says it');
  } finally { h.cleanup(); }
});

test('RKM-4 (#575): a repair session carries the run\'s --mcp-config with --strict-mcp-config, and the plugin set', async () => {
  const h = harness();
  try {
    const { instance, events, requests } = runnerFor(h, async () => ok({ resultText: 'repaired' }), { servers: ['ctx7'] });
    const state = storedRun(h);
    await instance.recover({
      slug: 'demo', root: h.root, runId: state.id, phase: 1, mode: 'repair', instruction: 'repair the plan', by: 'auto-recovery',
    } as never);
    await instance.wait();
    assert.deepEqual(modes(events), ['repair']);
    assert.deepEqual(mcpArgv(requests[0]), ['--mcp-config', `/tmp/mcp-${state.id}-p1.json`, '--strict-mcp-config']);
    assert.ok(carriesPlugins(requests[0]));
  } finally { h.cleanup(); }
});

test('RKM-5 (#575): under MCP policy require with a server down, the resume parks before it spawns — phase.mcp-preflight-parked, no session', async () => {
  const h = harness();
  try {
    const { instance, events, requests } = runnerFor(h, async () => { h.markDone(); return ok(); }, { servers: ['ctx7', 'gh'], policy: 'require' });
    const state = storedRun(h);
    await instance.recover({
      slug: 'demo', root: h.root, runId: state.id, phase: 1, mode: 'resume',
      instruction: 'Carry on from where you stopped.', by: 'auto-recovery',
    } as never);
    await instance.wait();
    assert.equal(requests.length, 0, 'no session spawned without a server the plan requires');
    const parked = journalled(events, 'phase.mcp-preflight-parked');
    assert.equal(parked.length, 1);
    assert.deepEqual(parked[0].servers, ['gh']);
    assert.equal(parked[0].vehicle, 'resume');
    const record = instance.current()!.phases['1'];
    assert.equal(record.status, 'parked');
    assert.ok(record.mcpPark, 'the park\'s clock — past the require timeout it continues without them');
    assert.notEqual(instance.current()!.status, 'running', 'nothing is driving: the run is stopped on the park');
  } finally { h.cleanup(); }
});
