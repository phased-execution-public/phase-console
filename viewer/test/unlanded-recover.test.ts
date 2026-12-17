/**
 * Recover & continue on a run parked `unlanded` proves the landing again
 * (steady-console phase 22, #519).
 *
 * Measured: a run parked `unlanded` whose `pe/<slug>` a person had since
 * squash-merged into `origin/main` stayed parked through every press —
 * Recover fell through to the converge pass, which has no rung for a halt
 * that names no phase, and answered "no open phase of this run has a record
 * to act on". The park's own errand told the person to press it.
 *
 * UR-1  landed (a squash pushed from another clone; the root's local `main`
 *       behind it): the press fetches, journals `run.landing-proof
 *       {landed: true, by: 'recover'}`, answers `resumed`, and the run then
 *       reads `finished` with `unlanded` and its errand gone
 * UR-2  not landed: `outcome: 'errand'` naming the repository's state and its
 *       files, `state.unlanded` refreshed, and no run started
 * UR-3  the park and the press ask the same question (`landingProofInputs`)
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { Runner } = await import('../server/runner/runner.ts');
const { Service } = await import('../server/service.ts');
const { loadRun, newRun, phaseRecord, saveRun } = await import('../server/runner/state.ts');
const { journalFile } = await import('../server/runner/run-paths.ts');
const { landingProofInputs } = await import('../server/runner/worktree.ts');
type RunState = import('../server/runner/state.ts').RunState;

const SLUG = 'demo';
const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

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
| 1 | ledger | — | — | — | it lands |

## Phases

### Phase 1 — ledger
- **Size:** S
`;

/**
 * An origin with `main`; the plan's root, a clone on `pe/demo` with one change
 * to `ledger.py` pushed; and a second clone (`other`) a person merges from.
 */
function estate() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pc-ur-')));
  TRASH.push(dir);
  const origin = join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', origin);
  const seed = join(dir, 'seed');
  git(dir, 'clone', '-q', origin, seed);
  mkdirSync(join(seed, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(seed, 'docs', 'handoffs', SLUG), { recursive: true });
  writeFileSync(join(seed, 'docs', 'plans', `${SLUG}.md`), PLAN);
  writeFileSync(join(seed, 'docs', 'handoffs', SLUG, '.keep'), '');
  writeFileSync(join(seed, 'ledger.py'), 'one\ntwo\n');
  writeFileSync(join(seed, 'readme.md'), 'base\n');
  writeFileSync(join(seed, '.gitignore'), '.phase-console/\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'base');
  git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const root = join(dir, 'root');
  git(dir, 'clone', '-q', origin, root);
  git(root, 'switch', '-q', '-c', `pe/${SLUG}`);
  writeFileSync(join(root, 'ledger.py'), 'one\ntwo\nthree\n');
  git(root, 'commit', '-q', '-am', 'the run\'s change');
  git(root, 'push', '-q', 'origin', `pe/${SLUG}`);
  const other = join(dir, 'other');
  git(dir, 'clone', '-q', origin, other);
  const scripts = join(dir, 'scripts');
  mkdirSync(scripts);
  const script = (name: string, body: string) => { writeFileSync(join(scripts, name), body, 'utf8'); chmodSync(join(scripts, name), 0o755); };
  script('phase-graph.sh', `#!/usr/bin/env bash
set -u
shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block) echo "done: 1"; echo "ready: "; echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) echo "clear (no gate)" ;;
  --size) echo S ;;
  *) echo "" ;;
esac
exit 0
`);
  for (const name of ['phase-lock.sh', 'next-phase-prompt.sh', 'new-handoff.sh']) script(name, '#!/usr/bin/env bash\nexit 0\n');
  script('validate.sh', '#!/usr/bin/env bash\necho "VALIDATE OK"\n');
  return { dir, origin, root, other, scripts };
}

/** `other` squash-merges `pe/demo` into main and pushes — the root's local `main` stays behind. */
function squashFromOther(other: string): string {
  git(other, 'fetch', '-q', 'origin');
  writeFileSync(join(other, 'readme.md'), 'base\nmain moved first\n');
  git(other, 'commit', '-q', '-am', 'main moves before the squash');
  git(other, 'merge', '-q', '--squash', `origin/pe/${SLUG}`);
  git(other, 'commit', '-q', '-m', `Squash pe/${SLUG} (#12)`);
  git(other, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  return git(other, 'rev-parse', 'HEAD');
}

/** The run as `parkUnlanded` leaves it: every phase done, `pe/demo` ahead of `origin/main`. */
function parkedUnlanded(root: string): RunState {
  const state = newRun({ slug: SLUG, root, model: 'opus' });
  state.gitMode = 'new-branch';
  phaseRecord(state, 1).status = 'done';
  const at = new Date(Date.now() - 60_000).toISOString();
  state.status = 'parked';
  state.stoppedBy = 'system';
  state.unlanded = {
    at, phase: 1,
    repos: [{ mount: '', branch: `pe/${SLUG}`, tip: git(root, 'rev-parse', 'HEAD'), into: 'origin/main', state: 'ahead', files: ['ledger.py'] } as never],
  };
  state.errand = {
    phase: 0, situation: 'unknown', tried: [], at, title: `Land pe/${SLUG} on main`,
    need: `pe/${SLUG} is not on main: 1 file.`, how: 'Merge it, then Recover & continue.', files: [{ repo: '', files: ['ledger.py'] }],
  } as never;
  state.halt = { at, kind: 'unlanded', reason: `every phase of ${SLUG} is done, but its work is not on origin/main.` };
  state.finishedReason = state.halt.reason;
  saveRun(state);
  return state;
}

function serviceOver(root: string, scripts: string) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: true, scriptsDir: scripts, logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  return svc as typeof svc & { runners: Map<string, unknown> };
}

function journal(root: string, runId: string): { event: string; phase?: number; data: Record<string, unknown> }[] {
  const file = journalFile(root, SLUG, runId);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

const ACTOR = { by: 'operator', via: 'api', origin: 'local', remoteUser: null } as never;

test('UR-1: a run parked unlanded whose branch was squash-merged on origin resumes on Recover and reads finished', async () => {
  const e = estate();
  squashFromOther(e.other);
  assert.notEqual(git(e.root, 'rev-parse', 'main'), git(e.origin, 'rev-parse', 'main'), 'the root\'s local main is behind origin');
  const parked = parkedUnlanded(e.root);
  const runner = new Runner({
    scriptsDir: e.scripts,
    spawn: async () => { throw new Error('a landed run spawns no session'); },
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
  } as never);
  const svc = serviceOver(e.root, e.scripts);
  const started: unknown[] = [];
  svc.runners.set(SLUG, runner);
  (svc as unknown as Record<string, unknown>).startRun = async (slug: string, opts: { resumeRunId?: string }) => {
    started.push(opts);
    return runner.start({ slug, root: e.root, resumeRunId: opts.resumeRunId } as never);
  };
  try {
    const report = await svc.recoverPlan(SLUG, ACTOR);
    assert.equal(report.outcome, 'resumed', `${report.detail} · ${JSON.stringify(report.steps)}`);
    assert.equal(started.length, 1);
    const proof = journal(e.root, parked.id).find((line) => line.event === 'run.landing-proof' && line.data.by === 'recover');
    assert.ok(proof, 'the press journals its landing proof');
    assert.equal(proof!.data.landed, true, JSON.stringify(proof!.data));
    assert.ok(journal(e.root, parked.id).some((line) => line.event === 'run.plan-recover' && line.data.step === 'unlanded' && line.data.landed === true));
    await runner.wait();
    const after = loadRun(e.root, SLUG, parked.id, null)!;
    assert.equal(after.status, 'finished', `${after.status}: ${after.finishedReason ?? ''} ${JSON.stringify(after.halt)}`);
    assert.equal(after.unlanded, undefined);
    assert.equal(after.errand ?? null, null);
    assert.equal(after.halt ?? null, null);
  } finally {
    svc.runners.delete(SLUG);
    svc.close();
  }
});

test('UR-2: not landed — Recover answers an errand naming the repository and its files, refreshes the park, and starts nothing', async () => {
  const e = estate();
  // A second change on the run branch the trunk has never seen.
  writeFileSync(join(e.root, 'readme.md'), 'base\nthe run edits the readme too\n');
  git(e.root, 'commit', '-q', '-am', 'a second change');
  const parked = parkedUnlanded(e.root);
  const svc = serviceOver(e.root, e.scripts);
  let started = 0;
  (svc as unknown as Record<string, unknown>).startRun = async () => { started += 1; return null; };
  try {
    const report = await svc.recoverPlan(SLUG, ACTOR);
    assert.equal(report.outcome, 'errand', report.detail);
    assert.match(report.detail, /the root repository reads ahead \(ledger\.py, readme\.md\)/);
    assert.match(report.detail, /nothing was started/);
    const files = (report.errand?.files ?? []) as unknown as { paths: string[] }[];
    assert.deepEqual(files.flatMap((group) => group.paths).sort(), ['ledger.py', 'readme.md'], 'the errand\'s files are the proof\'s, refreshed');
    assert.equal(started, 0);
    const lines = journal(e.root, parked.id);
    assert.equal(lines.find((line) => line.event === 'run.landing-proof' && line.data.by === 'recover')?.data.landed, false);
    assert.ok(!lines.some((line) => line.event === 'run.start'), 'no run.start');
    const after = loadRun(e.root, SLUG, parked.id, null)!;
    assert.equal(after.status, 'parked');
    assert.equal(after.halt?.kind, 'unlanded');
    assert.deepEqual(after.unlanded?.repos.map((proof) => [proof.state, [...proof.files].sort()]), [['ahead', ['ledger.py', 'readme.md']]]);
  } finally { svc.close(); }
});

test('UR-3: the park and the press ask the same question — landingProofInputs', () => {
  const single = landingProofInputs({ root: '/r' }, { runBranch: 'pe/demo' });
  assert.deepEqual(single, { root: '/r', runBranch: 'pe/demo' });
  const mirror = landingProofInputs(
    { root: '/r', mountedRepos: ['', 'app'], workRoot: '/w', mirrorSettled: { mounts: ['app'] } },
    { runBranch: 'pe/demo' },
  );
  assert.deepEqual(mirror, { root: '/r', runBranch: 'pe/demo', mounts: ['', 'app'], integration: '/w', settled: ['app'] });
  const source = readFileSync(new URL('../server/runner/runner-loop.ts', import.meta.url), 'utf8');
  assert.match(source, /landingProofs\(landingProofInputs\(state, names\)\)/, 'parkUnlanded asks through the helper');
  const press = readFileSync(new URL('../server/service-runs.ts', import.meta.url), 'utf8');
  assert.match(press, /landingProofs\(landingProofInputs\(state, \{ runBranch \}\)\)/, 'recoverPlan asks through the helper');
});
