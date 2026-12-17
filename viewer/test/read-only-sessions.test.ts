/**
 * The console's own read-only sessions hold nothing (steady-console phase 8, #459).
 *
 * Measured on hub 4123: four of the console's own chat processes — `--tools
 * Read,Grep,Glob`, no shell, no edit — each took the ten-minute root lease and
 * held a new run's admissions; an evaluating session (`--tools
 * Read,Grep,Glob,Agent`, its two judges read-only) held a release phase in its
 * own isolated worktree for the whole lease, and an earlier one parked a run
 * `foreign-live`. A tree lease exists to protect files a session might change.
 *
 *  - RO-1 the spawn door decides from the request whether a session can write,
 *    and says so as `PE_READ_ONLY` — `1` or `''`, never the caller's value;
 *  - RO-2 the hook's `read_only` is kept by the registry, listed by `GET
 *    /api/sessions/registry`, and its inferred scope is `[]`, basis `read-only`;
 *  - RO-3 it is no `session` holder of any admission, and boarding's peer
 *    belt-check raises no `phase.peer-race` for it;
 *  - RO-4 a live session whose cwd is the shared root holds no phase of a run
 *    whose tree is its own checkout — and still holds the shared one's.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn as spawnProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SKILL_DIR } from '../server/config.ts';
import { Service } from '../server/service.ts';
import { handleApi } from '../server/api/routes.ts';
import { Scheduler } from '../server/runner/scheduler.ts';
import { READ_ONLY_TOOLS, readOnlyRequest, spawnVia, type SpawnRequest } from '../server/runner/spawn.ts';
import { inferSessionScope } from '../server/sessions/scope-inference.ts';
import { boardHarness, journalled } from './lane-harness.ts';

const SCRIPTS = join(SKILL_DIR, 'scripts');

/** What the door hands the child as `PE_READ_ONLY`, read off a real spawn through a recording opener. */
async function readOnlyEnv(request: Partial<SpawnRequest>): Promise<string | undefined> {
  let seen: string | undefined = 'never-opened';
  await spawnVia({ prompt: 'p', cwd: tmpdir(), firstEventMs: 0, initIdleMs: 0, ...request } as SpawnRequest, (_request, _argv, env) => {
    seen = env.PE_READ_ONLY;
    return spawnProcess('/bin/sh', ['-c', 'exit 0'], { stdio: ['pipe', 'pipe', 'pipe'] });
  });
  return seen;
}

const readOnlyAgents = JSON.stringify({
  reader: { description: 'r', prompt: 'r', tools: ['Read', 'Grep', 'Glob'] },
  browser: { description: 'b', prompt: 'b', tools: ['Read', 'mcp__playwright'] },
});

/* ------------------------------------------------------------------ RO-1 */

test('RO-1 — the spawn door decides from the request: only a session whose every tool reads runs read-only', async () => {
  const table: readonly (readonly [why: string, request: Partial<SpawnRequest>, readOnly: boolean])[] = [
    ['the chat\'s three reading tools', { tools: ['Read', 'Grep', 'Glob'] }, true],
    ['every reading tool there is', { tools: [...READ_ONLY_TOOLS] }, true],
    ['an evaluator: Agent, with every agent read-only (an MCP tool aside)', { tools: ['Read', 'Grep', 'Glob', 'Agent'], agents: readOnlyAgents }, true],
    ['Task is Agent\'s other name', { tools: ['Read', 'Task'], agents: readOnlyAgents }, true],
    ['an attached MCP server changes nothing', { tools: ['Read', 'Grep', 'Glob'], mcpConfig: '/tmp/mcp.json' }, true],
    ['no tools named is the CLI\'s whole set', {}, false],
    ['an empty list is the same', { tools: [] }, false],
    ['Edit writes', { tools: ['Read', 'Edit'] }, false],
    ['Bash can do anything', { tools: ['Read', 'Bash'] }, false],
    ['Agent with no agents named starts the built-in ones', { tools: ['Read', 'Agent'] }, false],
    ['an agent that can write', { tools: ['Read', 'Agent'], agents: JSON.stringify({ w: { description: 'w', prompt: 'w', tools: ['Read', 'Write'] } }) }, false],
    ['an agent that names no tools inherits them all', { tools: ['Read', 'Agent'], agents: JSON.stringify({ w: { description: 'w', prompt: 'w' } }) }, false],
    ['agents that are not JSON', { tools: ['Read', 'Agent'], agents: '{nope' }, false],
  ];
  for (const [why, request, readOnly] of table) {
    assert.equal(readOnlyRequest(request), readOnly, why);
    assert.equal(await readOnlyEnv(request), readOnly ? '1' : '', `${why} — PE_READ_ONLY`);
  }
  // The door's word, never the caller's: an inherited 1 never reaches a session that can edit.
  assert.equal(await readOnlyEnv({ tools: ['Edit', 'Bash'], env: { ...process.env, PE_READ_ONLY: '1' } }), '');
});


/* ------------------------------------------------- RO-2 … RO-4, wired */

const PLAN = `---
slug: alpha
created: 2026-12-07
status: active
phases: 2
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | one | — | — | app | it works |
| 2 | two | 1 | — | app | it works |

## Phases

### Phase 1 — one
- **Verification:**
  - \`true\`

### Phase 2 — two
- **Verification:**
  - \`true\`
`;

async function call(
  svc: InstanceType<typeof Service>, method: string, path: string, body?: unknown,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  let status = 0;
  let payload: unknown;
  const res = {
    writeHead(code: number) { status = code; return this; },
    end(text: string) { try { payload = JSON.parse(text); } catch { payload = text; } },
    on() { return this; },
    writableEnded: false, destroyed: false,
  };
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = {
    method,
    headers: { host: '127.0.0.1:4123', 'content-type': 'application/json', 'x-phase-console': '1', origin: 'http://127.0.0.1:4123' },
    socket: { remoteAddress: '127.0.0.1' },
    on() { return this; },
    [Symbol.asyncIterator]: async function* () { if (raw) yield Buffer.from(raw); },
  };
  await handleApi({ service: svc } as never, req as never, res as never, new URL(`http://127.0.0.1:4123${path}`));
  return { status, payload: payload as Record<string, unknown> };
}

test('RO-2 … RO-4 — a read-only session is listed and holds nothing; an isolated run\'s tree is held only from inside it', async () => {
  const base = mkdtempSync(join(tmpdir(), 'p8-ro-'));
  const sleepers: ReturnType<typeof spawnProcess>[] = [];
  let svc: InstanceType<typeof Service> | null = null;
  try {
    const root = join(base, 'hub');
    mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
    mkdirSync(join(root, 'app', 'src'), { recursive: true });
    writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN);
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    execFileSync('git', ['init', '-q'], { cwd: root, env });
    execFileSync('git', ['add', '-A'], { cwd: root, env });
    execFileSync('git', ['commit', '-qm', 'seed'], { cwd: root, env });

    svc = new Service({
      port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: false,
      scriptsDir: SCRIPTS, logFile: null, converge: false, remoteHosts: [], remoteUsers: [],
    } as never);
    svc.push.announce = (() => null) as never;
    assert.equal(svc.open(root).ok, true);
    await svc.bootSettled;
    const service = svc;

    const start = async (id: string, extra: Record<string, unknown>): Promise<void> => {
      const proc = spawnProcess('sleep', ['120'], { stdio: 'ignore' });
      sleepers.push(proc);
      const started = await call(service, 'POST', '/hooks/session', {
        version: 1, session_id: id, event: 'SessionStart', cwd: root, root, pid: proc.pid,
        user: 'sam', host: 'laptop', source: 'startup', at: new Date().toISOString(), ...extra,
      });
      assert.equal(started.status, 200, JSON.stringify(started.payload));
    };
    const request = { slug: 'alpha', phase: 2, runId: 'ro-run', scope: ['app'] };
    const holders = (tree?: string) => service.scheduler.wouldBlock({ ...request, ...(tree ? { tree } : {}) })
      .filter((holder) => holder.kind === 'session').map((holder) => holder.session);
    const peers = (tree?: string) => service.peersInRepository(root, { slug: 'alpha', phase: 2 }, [], ['app'], tree)
      .map((peer) => peer.sessionId);

    // RO-2: the console's own chat — PE_READ_ONLY=1 made its hook say read_only.
    await start('ro-chat-0001', { owner: 'console/supervisor-chat', read_only: true });
    // A later event that does not repeat it keeps it: the tools never widen.
    const stop = await call(service, 'POST', '/hooks/session', {
      version: 1, session_id: 'ro-chat-0001', event: 'Stop', cwd: root, root, at: new Date().toISOString(),
    });
    assert.equal(stop.status, 200);
    const record = service.sessions.get('ro-chat-0001');
    assert.equal(record?.readOnly, true, 'the registry keeps what the hook said');
    const listed = await call(service, 'GET', '/api/sessions/registry');
    const view = (listed.payload.sessions as { sessionId: string; readOnly?: boolean }[]).find((s) => s.sessionId === 'ro-chat-0001');
    assert.ok(view, 'registered and listed — the console\'s own session is not hidden');
    assert.equal(view.readOnly, true);
    const inferred = inferSessionScope({ root, record: record!, touches: null, now: Date.now() });
    assert.deepEqual({ scope: inferred.scope, basis: inferred.basis }, { scope: [], basis: 'read-only' });

    // RO-3: no admission waits on it, and the peer feed the belt-check reads names nobody.
    assert.deepEqual(holders(), [], 'a read-only session holds no admission');
    assert.deepEqual(peers(), [], 'and is no peer at boarding');

    // …and the runner's own belt-check, over that very feed, boards with no peer-race.
    const h = boardHarness({
      states: { 1: 'ready' },
      deps: {
        scheduler: new Scheduler({ locks: () => [] }),
        peers: (_slug: string, _phase: number, excluding: readonly (string | undefined)[], tree?: string) =>
          service.peersInRepository(root, { slug: 'alpha', phase: 2 }, excluding, ['app'], tree),
      },
    });
    await h.runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
    await h.runner.wait();
    assert.deepEqual(h.spawned, [1], 'the phase boarded');
    assert.deepEqual(journalled(h, 'phase.peer-race'), [], 'no peer-race for a session that cannot write');

    // The control: a person's terminal in the same root, its tools unknown, holds the shared tree.
    await start('rw-term-0001', {});
    assert.equal(service.sessions.get('rw-term-0001')?.readOnly, undefined, 'a terminal is never judged read-only');
    assert.deepEqual(holders(), ['rw-term-0001'], 'the terminal holds the shared checkout — the test has teeth');
    assert.deepEqual(peers(root), ['rw-term-0001'], 'a tree that IS the shared root changes nothing');

    // RO-4: an isolated run's own checkout is held only by a session standing in it.
    const own = join(root, '.worktrees', 'runs', 'alpha', 'ro-run', 'integration');
    mkdirSync(join(own, 'app'), { recursive: true });
    assert.deepEqual(holders(own), [], 'the terminal at the shared root cannot edit the run\'s mirror');
    assert.deepEqual(peers(own), []);
    await start('rw-mirror-0001', { cwd: join(own, 'app') });
    assert.deepEqual(holders(own), ['rw-mirror-0001'], 'a session whose cwd is inside the tree holds it');
    assert.deepEqual(peers(own), ['rw-mirror-0001']);
  } finally {
    svc?.close?.();
    for (const proc of sleepers) proc.kill('SIGKILL');
    rmSync(base, { recursive: true, force: true });
  }
});
