/**
 * A phase halted `run-tree-config` reads `parked`, with ONE Your-turn item and
 * two presses that board it again (steady-console phase 22, #460).
 *
 * Measured on the hub, 2026-10-27: a session planted
 * `core.sshcommand=ssh -o ServerAliveInterval=20 -o ServerAliveCountMax=60` (a
 * keepalive for a push a long pre-push hook let idle out), the guard halted the
 * phase — and `/api/state` kept reading it `running`, `/api/turn` had no item,
 * and the halt sat 26 and 41 minutes until somebody read the journal.
 *
 * RT-1  the item: ONE per parked phase, naming the key, the value and the
 *       tree, with *Remove it and retry* and *It is mine — retry* — and the
 *       healer's generic errand for the same stop is not raised beside it
 * RT-2  *Remove it and retry*: the entry is unset from its file (read back
 *       absent), `phase.tree-config-removed {key, tree, file}`, the phase
 *       boards again and finishes
 * RT-3  *It is mine — retry*: `phase.tree-config-confirmed {key, tree}`, the
 *       entry stays, and the next attempt is not halted for it
 * RT-4  a phase not parked on a planted config refuses both presses, 409
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { tempDir } from './verb-harness.ts';
import { repo } from './fixtures/repo.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { Runner } = await import('../server/runner/runner.ts');
const { Service } = await import('../server/service.ts');
const { loadRun } = await import('../server/runner/state.ts');
const { journalFile } = await import('../server/runner/run-paths.ts');
const { pressActor } = await import('../server/actor.ts');
const { buildInbox } = await import('../server/inbox.ts');
const { readConfigFile } = await import('../server/git-guard.ts');
type SpawnRequest = import('../server/runner/spawn.ts').SpawnRequest;

const SLUG = 'demo';
const KEEPALIVE = 'ssh -o ServerAliveInterval=20 -o ServerAliveCountMax=60';
const AT = '2026-10-27T13:45:15.000Z';

const PLAN = `---
slug: ${SLUG}
created: 2026-12-12
status: active
phases: 1
---

# ${SLUG}

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | push | — | — | app | it pushes |

## Phases

### Phase 1 — push
- **Size:** S
`;

/** The test's own git, as a person runs it. */
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, {
  cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
});

/**
 * A plan in a git repository whose engine is a stub: phase 1 reads `done` once
 * the second session lands its handoff. The FIRST session plants the keepalive
 * in the repository's own config and lands nothing — what the hub measured.
 */
async function plantedPark() {
  const root = repo({ dir: tempDir('rtc-root'), files: { 'f.txt': 'one\n' }, message: 'one' });
  sh(root, 'config', '--unset', 'commit.gpgsign');
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', SLUG), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', `${SLUG}.md`), PLAN, 'utf8');
  const scripts = tempDir('rtc-scripts');
  const doneFile = join(root, '.done-1');
  const script = (name: string, body: string) => writeFileSync(join(scripts, name), body, { mode: 0o755 });
  script('phase-graph.sh', `#!/usr/bin/env bash
set -u
shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if [ -f "${doneFile}" ]; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) echo "clear (no gate)" ;;
  --size) echo S ;;
  *) echo "" ;;
esac
exit 0
`);
  for (const name of ['phase-lock.sh', 'next-phase-prompt.sh', 'new-handoff.sh']) script(name, '#!/usr/bin/env bash\nexit 0\n');
  script('validate.sh', '#!/usr/bin/env bash\necho "VALIDATE OK"\n');
  const spawned: SpawnRequest[] = [];
  const runner = new Runner({
    scriptsDir: scripts,
    spawn: async (request: SpawnRequest) => {
      spawned.push(request);
      if (spawned.length === 1) sh(root, 'config', 'core.sshCommand', KEEPALIVE);
      else writeFileSync(doneFile, '');
      return {
        signal: { subtype: 'success' as const, code: 0, text: 'done' },
        sessionId: `sid-${spawned.length}`, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [],
      };
    },
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
    verificationText: () => '`true`',
  } as never);
  const state = await runner.start({ slug: SLUG, root, autonomy: 'keep-going' } as never);
  await runner.wait();
  const record = state.phases['1']!;
  assert.equal(record.halt?.kind, 'run-tree-config', JSON.stringify(record));
  assert.equal(record.status, 'parked');
  return { root, scripts, runner, runId: state.id, spawned };
}

function serviceOver(lib: Awaited<ReturnType<typeof plantedPark>>) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: true,
    scriptsDir: lib.scripts, logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  assert.equal(svc.open(lib.root).ok, true);
  (svc as unknown as { runners: Map<string, unknown> }).runners.set(SLUG, lib.runner);
  // The stored Retry continues the run through `startRun`; here it is the same runner's loop.
  (svc as unknown as Record<string, unknown>).startRun = async (slug: string, opts: { resumeRunId?: string }) =>
    lib.runner.start({ slug, root: lib.root, resumeRunId: opts.resumeRunId } as never);
  return svc;
}

function journal(root: string, runId: string): { event: string; phase?: number; data: Record<string, unknown> }[] {
  const file = journalFile(root, SLUG, runId);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

const person = () => pressActor({ by: 'operator', via: 'api', origin: 'local', remoteUser: null } as never);

const holds = (root: string) => readConfigFile(join(root, '.git', 'config'), 'plain').some((e) => e.key === 'core.sshcommand');

test('RT-1: ONE item per parked phase names the key, the value and the tree, with Remove and Confirm — and no second errand row for the same stop', () => {
  const planted = [{ tree: '/work/hub/integration', key: 'core.sshcommand', value: KEEPALIVE, file: '/work/hub/.git/worktrees/integration/config.worktree' }];
  const view = buildInbox({
    flags: { allowRun: true },
    runs: [{
      id: 'r1', slug: 'fleet', status: 'parked', updatedAt: AT, autoRecover: { attempts: 1 },
      halt: { at: AT, reason: 'held', phase: 16, kind: 'run-tree-config' },
      phases: { 16: { phase: 16, status: 'parked', plantedConfig: planted }, 5: { phase: 5, status: 'done' } },
      // The healer's generic errand for the same stop (`fact-map`: run-tree-config → unknown).
      recoveries: { 16: { attempts: 1, errand: { phase: 16, situation: 'unknown', tried: [], need: 'Your look.', how: 'Recover.', at: AT } } },
    }],
  } as never, Date.parse(AT) + 60_000);
  const rows = view.items.filter((item) => item.slug === 'fleet' && item.phase === 16);
  assert.equal(rows.length, 1, `one item per cause: ${JSON.stringify(rows.map((r) => r.title))}`);
  const item = rows[0]!;
  assert.equal(item.title, "Phase 16's session planted `core.sshcommand`");
  assert.match(item.need ?? '', /core\.sshcommand/);
  assert.ok((item.need ?? '').includes(KEEPALIVE), 'the value');
  assert.ok((item.need ?? '').includes('/work/hub/integration'), 'the tree');
  assert.deepEqual(item.actions.map((a) => [a.label, a.endpoint, a.body]), [
    ['Remove it and retry', '/api/run/fleet/tree-config', { phase: 16, act: 'remove', expectRunId: 'r1' }],
    ['It is mine — retry', '/api/run/fleet/tree-config', { phase: 16, act: 'confirm', expectRunId: 'r1' }],
  ]);
  // A read-only console names the flag on both presses.
  const ro = buildInbox({ flags: {}, runs: [{ id: 'r1', slug: 'fleet', status: 'parked', updatedAt: AT, phases: { 16: { phase: 16, status: 'parked', plantedConfig: planted } } }] } as never);
  assert.deepEqual(ro.items.find((i) => i.phase === 16)?.actions.map((a) => a.flag), ['run', 'run']);
  // A phase that boarded again (no longer parked) owes nothing.
  const gone = buildInbox({ flags: { allowRun: true }, runs: [{ id: 'r1', slug: 'fleet', status: 'running', updatedAt: AT, phases: { 16: { phase: 16, status: 'running', plantedConfig: planted } } }] } as never);
  assert.equal(gone.items.filter((i) => i.phase === 16).length, 0);
});

test('RT-2: Remove it and retry unsets the entry from its file, journals it, and boards the phase, which finishes', async () => {
  const lib = await plantedPark();
  assert.equal(holds(lib.root), true, 'planted');
  const svc = serviceOver(lib);
  try {
    const answer = await svc.treeConfig(SLUG, 1, 'remove', person());
    assert.equal(answer.ok, true, JSON.stringify(answer));
    await lib.runner.wait();
    assert.equal(holds(lib.root), false, 'read back absent from the file it stood in');
    const line = journal(lib.root, lib.runId).find((l) => l.event === 'phase.tree-config-removed');
    assert.deepEqual(line?.data, { key: 'core.sshcommand', tree: lib.root, file: join(lib.root, '.git', 'config') });
    const record = loadRun(lib.root, SLUG, lib.runId, null)!.phases['1']!;
    assert.equal(record.status, 'done', JSON.stringify(record));
    assert.equal(record.plantedConfig, undefined, 'the park is spent');
    assert.equal(lib.spawned.length, 2, 'one more session boarded');
  } finally { svc.close(); }
});

test('RT-3: It is mine — retry keeps the entry, journals the confirmation, and the next attempt is not halted for it', async () => {
  const lib = await plantedPark();
  const svc = serviceOver(lib);
  try {
    const answer = await svc.treeConfig(SLUG, 1, 'confirm', person());
    assert.equal(answer.ok, true, JSON.stringify(answer));
    await lib.runner.wait();
    assert.equal(holds(lib.root), true, 'kept where it stands');
    const lines = journal(lib.root, lib.runId);
    assert.deepEqual(lines.find((l) => l.event === 'phase.tree-config-confirmed')?.data, { key: 'core.sshcommand', tree: lib.root });
    assert.equal(lines.filter((l) => l.event === 'phase.run-tree-config').length, 1, 'never halted again for the same entry');
    assert.equal(loadRun(lib.root, SLUG, lib.runId, null)!.phases['1']!.status, 'done');
  } finally { svc.close(); }
});

test('RT-4: a phase that is not parked on a planted config refuses both presses, 409, and changes nothing', async () => {
  const lib = await plantedPark();
  const svc = serviceOver(lib);
  try {
    const remove = await svc.treeConfig(SLUG, 2, 'remove', person());
    assert.equal(remove.ok, false);
    assert.equal((remove as { status?: number }).status, 409);
    assert.match((remove as { error?: string }).error ?? '', /not parked on git configuration/);
    assert.equal(holds(lib.root), true, 'nothing was removed');
    assert.equal(lib.spawned.length, 1, 'nothing boarded');
  } finally { svc.close(); }
});
