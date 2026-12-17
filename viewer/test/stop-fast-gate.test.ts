/**
 * The Stop hook's fast gate runs only where it is owed (steady-console phase 24, #501), through the
 * REAL `Service.decideStop` over a stand-in runner, and the runner's real `fastGateTree`:
 *
 *   SF-1  a Stop from the evaluator's session — known by id from its spawn — and from a session no
 *         phase record names runs no fast-gate line and answers allow; both are logged
 *         `hook.stop-fast-gate-skipped` with their reason
 *   SF-2  the phase's own session ending a done phase runs the fast gate once; the next Stop on the
 *         unchanged tree runs nothing (`hook.stop-fast-gate-skipped {reason: 'unchanged'}`); a
 *         changed tree runs it again, and a red answer forgets the green tree
 *   SF-3  the tree a mirror's gate judges moves with an uncommitted edit inside a mounted submodule
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { recent } from '../server/log.ts';
import { Runner } from '../server/runner/runner.ts';

async function service() {
  const { Service } = await import('../server/service.ts');
  const { SKILL_DIR } = await import('../server/config.ts');
  return new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
}

type Stand = { gateCalls: number; tree: string; red: boolean; evaluator: Set<string> };

/** A service over one run whose phase 2 is done on the board and owned by `sess-p`. */
async function standing(): Promise<{ svc: Awaited<ReturnType<typeof service>>; stand: Stand }> {
  const svc = await service();
  const stand: Stand = { gateCalls: 0, tree: 'tree-1', red: false, evaluator: new Set(['sess-ev']) };
  const run = { id: 'r-sf', slug: 'demo', root: '/tmp/nowhere', activePhase: 2, phases: { 2: { phase: 2, sessionId: 'sess-p' } } };
  (svc as unknown as { runners: Map<string, unknown> }).runners.set('demo', {
    busy: () => true, current: () => run, isSpending: () => false, note: () => 1,
    awaitingBackground: () => [],
    stopHandoffLint: async () => null,
    evaluatorSession: (id: string) => stand.evaluator.has(id),
    fastGateTree: async () => stand.tree,
    stopGate: async () => {
      stand.gateCalls += 1;
      return stand.red ? [{ command: 'npm test', failures: ['test/a.test.ts'] }] : [];
    },
  });
  (svc as unknown as { root: unknown }).root = { ok: true, path: '/tmp/nowhere' };
  (svc as unknown as { board: () => Promise<unknown> }).board = async () => ({
    phased: true, states: { 2: 'done' }, done: [2], inProgress: [], stuck: [], ready: [], waiting: [], blockedBy: {}, qa: {},
  });
  (svc as unknown as { qaMode: () => Promise<{ mode: string }> }).qaMode = async () => ({ mode: 'off' });
  return { svc, stand };
}

const skips = (sessionId: string) => recent(500)
  .filter((entry) => entry.event === 'hook.stop-fast-gate-skipped' && entry.data?.sessionId === sessionId)
  .map((entry) => entry.data?.reason);

test('SF-1 (#501): a Stop from the evaluator\'s session and from a session no phase record names runs no fast-gate line and answers allow', async () => {
  const { svc, stand } = await standing();
  try {
    assert.deepEqual(await svc.decideStop({ session_id: 'sess-stranger', stop_hook_active: false }, 'r-sf'), {});
    assert.equal(stand.gateCalls, 0, 'nor did a session no record owns — it once fell back to the active phase\'s gate');
    assert.deepEqual(skips('sess-stranger'), ['unowned']);
  } finally {
    svc.close();
  }
});

test('SF-2 (#501): the phase\'s own session runs a green fast gate once; the next Stop on the unchanged tree runs nothing; a changed tree runs it again', async () => {
  const { svc, stand } = await standing();
  try {
    assert.deepEqual(await svc.decideStop({ session_id: 'sess-p', stop_hook_active: false }, 'r-sf'), {});
    assert.equal(stand.gateCalls, 1, 'the phase\'s own session runs its gate');
    assert.deepEqual(await svc.decideStop({ session_id: 'sess-p', stop_hook_active: false }, 'r-sf'), {});
    assert.equal(stand.gateCalls, 1, 'the same tree, already green: nothing runs');
    assert.deepEqual(skips('sess-p'), ['unchanged']);
    stand.tree = 'tree-2';
    assert.deepEqual(await svc.decideStop({ session_id: 'sess-p', stop_hook_active: false }, 'r-sf'), {});
    assert.equal(stand.gateCalls, 2, 'a changed tree runs the gate again');
    // A red answer holds once and forgets the green tree: nothing is skipped on its word.
    stand.tree = 'tree-3';
    stand.red = true;
    const held = await svc.decideStop({ session_id: 'sess-p', stop_hook_active: false }, 'r-sf') as { decision?: string };
    assert.equal(held.decision, 'block');
    assert.equal(stand.gateCalls, 3);
  } finally {
    svc.close();
  }
});

const ENV = {
  ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();

function repo(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

test('SF-3 (#501): the tree a mirror\'s fast gate judges moves with an uncommitted edit inside a mounted submodule', async () => {
  const base = mkdtempSync(join(tmpdir(), 'pc-stop-gate-tree-'));
  try {
    const sub = repo(join(base, 'src-sub'), { 'lib/a.ts': 'a\n' });
    const root = repo(join(base, 'mirror'), { 'README.md': 'r\n' });
    git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'sub');
    git(root, 'commit', '-qm', 'sub');
    const runner = new Runner({ scriptsDir: join(base, 'scripts') } as never);
    const inside = runner as unknown as { state: unknown; verifyCwd: (phase: number) => Promise<string> };
    inside.state = { slug: 'demo', root };
    inside.verifyCwd = async () => root;
    const before = await runner.fastGateTree(2);
    assert.ok(before, 'git names the tree');
    assert.equal(await runner.fastGateTree(2), before, 'the same tree reads the same');
    writeFileSync(join(root, 'sub', 'lib', 'a.ts'), 'a, edited\n');
    const after = await runner.fastGateTree(2);
    assert.ok(after && after !== before, 'an edit inside the submodule moves the tree the gate judges');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
