/**
 * A lane holds what its session CLAIMED, not only what it was admitted on
 * (steady-console phase 8, #488 #489).
 *
 * Observed on hub 4123 on 2026-10-31: a phase was admitted on its frontend
 * repository, and its session widened its own lock to the frontend AND the
 * backend, because its work authored keys in the backend's catalogs. The
 * console went on weighing the grant alone: a sibling scoped to the backend was
 * boarded into the same mirror, found the lock held and spent a boot declaring
 * `blocked` (#488); and the ten-minute keepalive re-claimed with the grant, so
 * the lock FILE lost the backend too and another phase was admitted over 18
 * uncommitted files (#489).
 *
 *  - HS-1 one run, one mirror: a sibling whose scope meets only the added
 *    repository stays `serialBehind` the widened lane and boards when it ends;
 *    the keepalive claims with the union, so the lock file still names both;
 *    exactly one `phase.lock-scope-widened {grant, held, added}` is journalled;
 *  - HS-2 another run: its phase on the added repository queues behind the
 *    widened grant (`Scheduler.widenGrant`), named, and boards when it goes.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { autopilotOwner, Scheduler } from '../server/runner/scheduler.ts';
import { lockPath, readLock } from '../server/store.ts';
import { boardHarness, drive, harness, journal, journalled, superRoot, type BoardHarness } from './lane-harness.ts';

/** Poll `check` every 25 ms for at most `ms`; answer whether it came true. Never throws. */
async function settle(check: () => boolean, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((done) => { setTimeout(done, 25); });
  }
  return check();
}

/** The lock a session writes with `phase-lock.sh claim … --scope <scope>`, as the script writes it. */
function claimAs(root: string, slug: string, phase: number, owner: string, scope: string): void {
  const file = lockPath(join(root, 'docs', 'handoffs'), slug, phase);
  mkdirSync(dirname(file), { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(file, `slug=${slug}\nphase=${phase}\nowner=${owner}\nhost=test\nclaimed_at=${now}\nlease_until=${now + 5400}\nscope=${scope}\n`);
}

/**
 * A `phase-lock.sh` that does what the real one does to the FILE: a `claim`
 * rewrites the lock with the `--scope` it was given (a same-owner claim is a
 * refresh, and the scope it restates is the scope the file keeps), a `release`
 * removes it. Every call is logged, one line of argv each.
 */
function lockStub(root: string, log: string): string {
  return `#!/usr/bin/env bash
set -u
printf '%s\\n' "$*" >> "${log}"
slug="$1"; verb="$2"; n="$3"; shift 3
scope=""; owner=""
while [ $# -gt 0 ]; do
  case "$1" in
    --scope) scope="$2"; shift 2 ;;
    --owner) owner="$2"; shift 2 ;;
    *) shift ;;
  esac
done
f="${root}/docs/handoffs/$slug/.locks/phase-$(printf %02d "$n").lock"
case "$verb" in
  claim)
    mkdir -p "$(dirname "$f")"
    now=$(date +%s)
    printf 'slug=%s\\nphase=%s\\nowner=%s\\nhost=test\\nclaimed_at=%s\\nlease_until=%s\\nscope=%s\\n' "$slug" "$n" "$owner" "$now" "$((now + 5400))" "$scope" > "$f"
    echo "lock refreshed for $owner (test stub)" ;;
  release) rm -f "$f" ;;
esac
exit 0
`;
}

/** The board the stub engine prints, in the engine's five lines. */
function boardText(words: { done?: string; ready?: string; waiting?: string }): string {
  return `done: ${words.done ?? ''}\nin-progress: \nstuck: \nready: ${words.ready ?? ''}\nwaiting: ${words.waiting ?? ''}\n`;
}

test('HS-1 (#488, #489) — a lane whose session widened its lock holds both repositories: the sibling on the added one is serial behind it, the keepalive keeps both, one widening is journalled', async () => {
  const { root } = superRoot();
  const handoffs = join(root, 'docs', 'handoffs');
  const log = join(dirname(root), 'lock-calls.log');
  const claimsOf = (phase: number): number => (existsSync(log) ? readFileSync(log, 'utf8') : '')
    .split('\n').filter((line) => line.startsWith(`demo claim ${phase} `)).length;
  const order: string[] = [];
  let serialBehind: number | null | undefined;
  let refreshes = 0;
  let lockAfterKeepalive: readonly string[] | undefined;

  // `web` and `api` are the plan's Repos cells; both phases share the run's one mirror.
  const h = harness(root, { 1: 'web', 2: 'api' }, {
    planScope: () => ['web', 'api'],
    scheduler: new Scheduler({ locks: () => [], max: 4 }),
    maxParallel: 2,
    leaseRefreshMs: 1_000,
    liveLock: (slug: string, phase: number) => readLock(handoffs, slug, phase),
  }, async (request, runner) => {
    const phase = Number(/BOOT phase (\d+)/.exec(request.prompt)?.[1]);
    order.push(`${phase}:start`);
    if (phase !== 1) {
      order.push(`${phase}:end`);
      writeFileSync(join(h.state, 'board'), boardText({ done: '1,2' }));
      return;
    }
    // The session's own claim reaches a repository its Repos cell did not name.
    claimAs(root, 'demo', 1, autopilotOwner(runner.current()!.id), 'web,api');
    const before = claimsOf(1);
    // …and its sibling on that repository becomes ready while it works.
    writeFileSync(join(h.state, 'board'), boardText({ ready: '1,2' }));
    runner.noteDocsChanged();
    await settle(() => runner.current()!.phases['2']?.serialBehind != null || order.includes('2:start'));
    serialBehind = runner.current()!.phases['2']?.serialBehind;
    // Two keepalives under the widened lock.
    await settle(() => claimsOf(1) >= before + 2);
    refreshes = claimsOf(1) - before;
    lockAfterKeepalive = readLock(handoffs, 'demo', 1)?.scope;
    order.push('1:end');
    writeFileSync(join(h.state, 'board'), boardText({ done: '1', ready: '2' }));
  }, { lockScript: () => lockStub(root, log) });
  // The engine prints a board the suite writes: phase 2 waits until phase 1 is live.
  writeFileSync(join(h.scripts, 'phase-graph.sh'), `#!/usr/bin/env bash
set -u
S="${h.state}"
shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block) cat "$S/board" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) echo "clear" ;;
  --repos) case "$arg" in 1) echo "web" ;; *) echo "api" ;; esac ;;
  *) echo "" ;;
esac
`);
  writeFileSync(join(h.state, 'board'), boardText({ ready: '1', waiting: '2' }));

  const state = await drive(h, {});

  // One mirror, so nothing but the scope makes the two lanes meet: a run on the
  // shared root would claim the whole checkout and serialise them anyway.
  assert.equal(state.checkout, 'worktree', 'the run boarded into a mirror of its own');
  assert.equal(serialBehind, 1, `phase 2 (api) must be serial behind phase 1, whose lock holds web,api — order ${order.join(' ')}`);
  assert.deepEqual(order, ['1:start', '1:end', '2:start', '2:end'], 'the sibling boards only once the widened lane has ended');
  assert.ok(refreshes >= 2, `the keepalive fired under the widened lock (${refreshes} refreshes)`);
  assert.deepEqual([...(lockAfterKeepalive ?? [])].sort(), ['api', 'web'], 'a refresh never narrows the lock: it still names both repositories');
  const widened = journal(root, 'phase.lock-scope-widened');
  assert.equal(widened.length, 1, `one widening, journalled once — ${JSON.stringify(widened)}`);
  assert.equal(widened[0].phase, 1);
  assert.deepEqual(widened[0].data, { grant: ['web'], held: ['web', 'api'], added: ['api'] });
  assert.equal((state.phases as Record<string, { status: string }>)['2']?.status, 'done');
});

test('HS-2 (#488) — another run’s phase on the added repository queues behind the widened grant, named, and boards when the lane ends', async () => {
  const scheduler = new Scheduler({ locks: () => [], max: 4 });
  const order: string[] = [];
  let widenedInTime = false;
  let queued: Record<string, unknown>[] = [];
  // Run B: another plan of the same repository, one phase on `api`. Started by
  // run A's session once its lock is widened, on run A's root.
  const b: BoardHarness = boardHarness({
    states: { 1: 'ready' }, repos: { 1: 'api' }, deps: { scheduler },
    onSpawn: () => { order.push('b:start'); },
  });
  const a: BoardHarness = boardHarness({
    states: { 1: 'ready' }, repos: { 1: 'web' },
    deps: {
      scheduler,
      leaseRefreshMs: 1_000,
      liveLock: (slug: string, phase: number) => readLock(join(a.root, 'docs', 'handoffs'), slug, phase),
    },
    onSpawn: async (_phase, _request, h) => {
      order.push('a:start');
      claimAs(h.root, 'demo', 1, autopilotOwner(h.runner.current()!.id), 'web,api');
      widenedInTime = await settle(() => journalled(h, 'phase.lock-scope-widened').length > 0, 6_000);
      writeFileSync(join(h.root, 'docs', 'plans', 'other.md'), '# other\n');
      await b.runner.start({ slug: 'other', root: h.root, autonomy: 'keep-going' } as never);
      await settle(() => journalled(b, 'phase.queued').length > 0 || order.includes('b:start'), 10_000);
      queued = journalled(b, 'phase.queued');
      order.push('a:end');
      return undefined;
    },
  });
  writeFileSync(join(a.scripts, 'phase-lock.sh'), lockStub(a.root, join(a.state, 'lock-calls.log')));

  await a.runner.start({ slug: 'demo', root: a.root, autonomy: 'keep-going' } as never);
  await a.runner.wait();
  await settle(() => order.includes('b:start'), 15_000);
  await b.runner.wait();

  assert.deepEqual(order, ['a:start', 'a:end', 'b:start'], 'run B boards only once run A’s widened lane has ended');
  assert.ok(widenedInTime, 'run A journalled its widened grant');
  assert.equal(queued.length >= 1, true, 'run B’s phase queued');
  assert.equal(queued[0].headKind, 'grant', `queued behind a grant — ${JSON.stringify(queued[0])}`);
  assert.match(JSON.stringify(queued[0].waitingOn), /demo/, 'the holder is named: run A’s phase');
  assert.equal(b.spawned.length, 1);
});
