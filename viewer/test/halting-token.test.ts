/**
 * A halting run's hook token (steady-console phase 9, #513).
 *
 * #513 read as "a plan-lint halt revokes the run token while a sibling is
 * live": run `5b1d0212ea16` (dependabot-estate-2026-11) halted `plan-lint` at
 * 11:49:24 and its live phase 4 was answered 401 `armed: false` four seconds
 * later. The halt never touches the token — the journal says what did:
 *
 *   seq 2336–2345  one watch pass resumed phase 2 by `recover` AND the run by
 *                  `start`, 125 ms apart. `start` was still in `begin`
 *                  (`starting`), and `armRecovery` asked only `driving`, so
 *                  the recovery armed and the drive loop started beside it —
 *                  two drivers on one runner.
 *   seq 2647–2650  the recovery ended (`run.recovered`) while the loop drove
 *                  phases 3 and 9: `disarmRecovery` set `driving = null`,
 *                  released the run's grants, and released the token — kept
 *                  (`run.token-kept`) by the two children alive THEN.
 *   11:37:03       the loop boarded phase 4 under that token; its child was
 *                  never a holder.
 *   11:49:10       phase 3's child exited — the last holder. Phase 3's
 *                  post-finish lint halted the run `plan-lint` (halting).
 *   ≤ 30 s later   the registry poll's `sweepHeld`, told the run was not
 *                  driving (`busy()` read the nulled `driving`), retired the
 *                  token; phase 4's next PreToolUse was answered 401.
 *
 *   HT-1 that sequence, end to end: a recovery pressed while the drive is
 *        starting, two lanes, A's plan-lint halt while B's child lives, the
 *        sweep — B's hook is answered 200, B records its outcome, nothing
 *        parks the token while the loop drives, and the loop's own ending
 *        disarms it after B's child has exited.
 *   HT-2 a recovery's ending leaves a drive it does not own alone: its token,
 *        its grants and `driving`.
 *   HT-3 the service asks again at the hand-off: a watch recovery a `start`
 *        overtook during its reads is busy (offered again, to the loop's
 *        lanes), never a rejection the watch charges, and arms nothing.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn as spawnChild } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SKILL_DIR } from '../server/config.ts';
import { handleApi } from '../server/api/routes.ts';
import { Service } from '../server/service.ts';
import { RunBusyError } from '../server/service-core.ts';
import { Approvals } from '../server/runner/approvals.ts';
import { Runner } from '../server/runner/runner.ts';
import { Scheduler } from '../server/runner/scheduler.ts';
import { newRun, saveRun, type PhaseRecord, type RunState } from '../server/runner/state.ts';
import type { SpawnFn, SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';
import { FREE_LOCK_SH, stubRepo } from './fixtures/repo.ts';

type Events = { event: string; data: Record<string, unknown> }[];

/** The payloads of every journal line with this name. */
const journalled = (events: Events, name: string): Record<string, unknown>[] => events
  .filter((e) => e.event === 'run:journal' && e.data.event === name)
  .map((e) => ({ ...((e.data.data ?? {}) as Record<string, unknown>), phase: e.data.phase }));

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** A condition the run reaches by itself, waited on with a bound and a sentence. */
async function until(what: string, ready: () => boolean, ms = 20_000): Promise<void> {
  const at = Date.now();
  while (!ready()) {
    if (Date.now() - at > ms) throw new Error(`${what} (waited ${ms} ms)`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function within<T>(what: string, promise: Promise<T>, ms = 20_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} (waited ${ms} ms)`)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

/** A real process for a session's child — the pid a token holder is judged by. */
function sleeper(): { pid: number; alive: () => boolean; kill: () => Promise<void> } {
  const child = spawnChild('sleep', ['60'], { stdio: 'ignore' });
  let gone = false;
  const exited = new Promise<void>((resolve) => child.once('exit', () => { gone = true; resolve(); }));
  return { pid: child.pid!, alive: () => !gone, kill: async () => { if (!gone) child.kill('SIGKILL'); await exited; } };
}

/** The bearer token the run's settings file hands its children. */
function tokenOf(settings: string | undefined): string {
  assert.ok(settings, 'the session was handed the run\'s settings file');
  const parsed = JSON.parse(readFileSync(settings, 'utf8')) as {
    hooks?: Record<string, { hooks?: { headers?: Record<string, string> }[] }[]>;
  };
  for (const group of parsed.hooks?.PreToolUse ?? []) {
    for (const hook of group.hooks ?? []) {
      const header = hook.headers?.Authorization;
      if (header) return header.replace(/^Bearer\s+/i, '');
    }
  }
  throw new Error('the settings file carries no bearer token');
}

/** One PreToolUse call, the way the CLI makes it: its status code. */
function postHook(port: number, token: string, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest({
      host: '127.0.0.1', port, path: '/hooks/pre-tool-use', method: 'POST', agent: false,
      headers: {
        'content-type': 'application/json', 'content-length': Buffer.byteLength(payload),
        authorization: `Bearer ${token}`, connection: 'close',
      },
    }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error('the hook did not answer in 10 s')));
    req.end(payload);
  });
}

function ok(sessionId: string): SpawnOutcome {
  return {
    signal: { subtype: 'success', code: 0, text: '' },
    sessionId, costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: ['-p', '<prompt>'], injected: 0,
  };
}

/** Phase 2's own handoff problem: a post-finish lint that charges phase 2. */
const OWN_2 = '✗ phase-02-alpha.md: missing the \'▶ Start next phase(s)\' boot section';

/**
 * Three phases: 1 done on the board (what the watch's recovery rechecks), 2 (A)
 * and 3 (B) ready together. validate.sh reads green until `lint-red` exists,
 * then red on phase 2's own handoff.
 */
function plan() {
  return stubRepo({
    prefix: 'pc-halting-token-',
    scripts: ({ state }) => ({
      'phase-graph.sh': `#!/usr/bin/env bash
set -u
S="${state}"
slug="$1"; shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    done=""; ready=""
    for p in 1 2 3; do
      if [ "$p" = 1 ] || grep -qx "$p" "$S/done" 2>/dev/null; then done="\${done:+$done, }$p"
      else ready="\${ready:+$ready, }$p"; fi
    done
    echo "done: $done"; echo "in-progress: "; echo "stuck: "; echo "ready: $ready"; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg of $slug" ;;
  --size) echo S ;;
  *) echo "unsupported stub mode: $mode" >&2; exit 2 ;;
esac
`,
      'phase-lock.sh': FREE_LOCK_SH,
      'validate.sh': `#!/usr/bin/env bash
S="${state}"
if [ -f "$S/lint-red" ]; then
  echo "LINT OK: demo — 3 phases, well-formed and acyclic"
  echo ${JSON.stringify(`  ${OWN_2}`)} >&2
  echo "VALIDATE FAIL: demo — 1 handoff problem(s)" >&2
  exit 1
fi
echo "VALIDATE OK: demo"
`,
    }),
  });
}

/* ------------------------------------------------------------------ *
 * HT-1 — the sequence #513's journal shows, end to end
 * ------------------------------------------------------------------ */

test('HT-1 (#513): a recovery pressed while the drive is starting, then A\'s plan-lint halt while B\'s child lives — B\'s hook is answered by the run\'s token, B records its outcome, and the token goes only at the loop\'s ending, after B\'s child', async () => {
  const r = plan();
  const events: Events = [];
  const gates = {
    recheck: deferred(), aLive: deferred(), bLaunch: deferred(), bLive: deferred(), aFinish: deferred(), bProceed: deferred(),
  };
  const children: ReturnType<typeof sleeper>[] = [];
  const boarded: Record<number, number> = {};
  let bHook: { status: number; armed: boolean; childAlive: boolean } | null = null;
  let armedAfterBExited: boolean | null = null;
  let statusAtHalt: string | null = null;
  let runner: InstanceType<typeof Runner> | null = null;
  const scheduler = new Scheduler({ max: 3, locks: () => [] });

  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  const server = createServer((req, res) => {
    void handleApi({ service: svc } as never, req, res, new URL(req.url ?? '/', 'http://127.0.0.1')).then((handled) => {
      if (!handled) { res.statusCode = 404; res.end(); }
    });
  });
  try {
    assert.equal(svc.open(r.root).ok, true);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    // The stored run the watch resumes: parked, phase 1 waiting on its recheck.
    const stored = newRun({ slug: 'demo', root: r.root } as never) as RunState;
    stored.status = 'parked';
    stored.phases['1'] = { phase: 1, status: 'pending', attempts: 1, sessionId: 'sess-1' } as PhaseRecord;
    saveRun(stored);
    const runId = stored.id;

    const spawn: SpawnFn = async (request: SpawnRequest) => {
      const phase = Number(/BOOT phase (\d+)/.exec(request.prompt ?? '')?.[1]);
      boarded[phase] = (boarded[phase] ?? 0) + 1;
      // A closeout or any later spawn has nothing left to do here.
      if (boarded[phase] > 1 || (phase !== 2 && phase !== 3)) return ok(`sess-later-${phase}`);
      if (phase === 2) {
        const child = sleeper();
        children.push(child);
        request.onPid?.(child.pid);
        request.onEvent?.({ kind: 'init', sessionId: 'sess-A' } as never);
        gates.aLive.resolve();
        await gates.aFinish.promise;
        // A finishes: its work is on the board, its own handoff breaks the
        // lint, and its CLI exits before the spawn resolves.
        r.markDone(2);
        writeFileSync(join(r.state, 'lint-red'), '');
        await child.kill();
        return ok('sess-A');
      }
      // B — its child starts only now, after whatever the recovery's ending did.
      await gates.bLaunch.promise;
      const child = sleeper();
      children.push(child);
      request.onPid?.(child.pid);
      request.onEvent?.({ kind: 'init', sessionId: 'sess-B' } as never);
      gates.bLive.resolve();
      await gates.bProceed.promise;
      // The tool call that records B's outcome: the hook blocks it on a failure.
      const status = await postHook(port, tokenOf(request.settings), {
        session_id: 'sess-B', hook_event_name: 'PreToolUse', tool_use_id: 'toolu_b1', cwd: r.root,
        tool_name: 'Read', tool_input: { file_path: join(r.root, 'docs', 'plans', 'demo.md') },
      });
      bHook = { status, armed: svc.approvals.liveToken(runId) !== null, childAlive: child.alive() };
      if (status === 200) {
        writeFileSync(request.env!.PE_OUTCOME_FILE!, JSON.stringify({
          version: 1, slug: 'demo', phase: 3, status: 'complete', reason: 'phase 3 is done',
          written_at: new Date().toISOString(), session_id: 'sess-B',
        }));
        r.markDone(3);
      }
      await child.kill();
      armedAfterBExited = svc.approvals.liveToken(runId) !== null;
      return ok('sess-B');
    };

    runner = new Runner({
      scriptsDir: r.scripts, spawn, scheduler, maxParallel: 3,
      // Each phase in a repository of its own, as the run's three were.
      phaseScope: (_slug: string, phase: number) => [`repo-${phase}`],
      approvals: svc.approvals, origin: `http://127.0.0.1:${port}`,
      // Phase 1's recheck is held until A's child lives — the moment the
      // journal shows the recovery ending at.
      verificationText: async (_slug: string, phase: number) => {
        if (phase === 1) await gates.recheck.promise;
        return '`true`';
      },
      onEvent: (event: string, data: Record<string, unknown>) => {
        events.push({ event, data });
        if (event === 'run:journal' && data.event === 'run.halt') statusAtHalt = runner?.current()?.status ?? null;
      },
    } as never);
    // The lint's second read does not wait on lock mirrors here.
    (runner as unknown as { lockMirrorsSettled: (ms: number) => Promise<boolean> }).lockMirrorsSettled = async () => true;
    (svc as unknown as { runners: Map<string, unknown> }).runners.set('demo', runner);

    // One watch pass, two resumes: the run by `start`, phase 1 by `recover` —
    // the second pressed while the first is still in `begin`.
    const started = runner.start({ slug: 'demo', root: r.root, resumeRunId: runId, autonomy: 'keep-going' } as never);
    const recovery = runner.recover({ slug: 'demo', root: r.root, runId, phase: 1, mode: 'recheck', by: 'watch' } as never)
      .then(() => null, (error: Error) => error);
    await started;
    await within('phase 2 (A) never started its session', gates.aLive.promise);
    gates.recheck.resolve();
    const refused = await recovery;
    if (!refused) {
      // The recovery ran beside the drive: wait for its ending.
      await until('the recovery beside the drive never ended', () => journalled(events, 'run.recovered').length > 0);
      await until('the recovery\'s ending never released the token', () => journalled(events, 'run.token-kept').length > 0
        || svc.approvals.liveToken(runId) === null);
    }
    gates.bLaunch.resolve();
    await within('phase 3 (B) never started its session', gates.bLive.promise);
    gates.aFinish.resolve();
    await until('phase 2\'s post-finish lint never halted the run', () => journalled(events, 'run.halt').length > 0);
    // The service's registry poll (every 30 s), now: it retires a kept token
    // whose holders have all gone, for a run nothing is driving.
    (svc as unknown as { sweepHeldTokens: () => void }).sweepHeldTokens();
    gates.bProceed.resolve();
    await until('phase 3 (B) never asked its hook', () => bHook !== null);

    assert.deepEqual(bHook, { status: 200, armed: true, childAlive: true },
      'B\'s tool call during the halting drain is answered under the run\'s token while B\'s child lives');

    await within('the run never ended', runner.wait());
    const state = runner.current()!;
    assert.equal(statusAtHalt, 'halting', 'the halt drained B rather than stopping under it');
    assert.equal(state.halt?.kind, 'plan-lint');
    assert.equal(state.status, 'halted');
    assert.equal(state.phases['3']?.status, 'done', 'B\'s outcome is recorded');
    assert.deepEqual(journalled(events, 'phase.outcome').filter((o) => o.phase === 3).map((o) => o.status), ['complete']);
    assert.deepEqual(journalled(events, 'run.hook-unauthorised'), [], 'no hook call of this run was refused');
    assert.deepEqual(journalled(events, 'run.token-kept'), [],
      'nothing parked the token on the pids of a moment while the loop drove on');
    assert.equal(armedAfterBExited, true, 'still armed the moment B\'s child had exited — the loop had not ended');
    assert.equal(svc.approvals.liveToken(runId), null, 'and disarmed by the loop\'s own ending, with no child left');
    assert.ok(children.every((child) => !child.alive()));
    assert.match(String(refused?.message), /already in progress/,
      'the recovery pressed while the drive was starting is refused — one driver per runner');
  } finally {
    for (const gate of Object.values(gates)) gate.resolve();
    for (const child of children) await child.kill().catch(() => {});
    try { runner?.close(); } catch { /* already closed */ }
    scheduler.close();
    svc.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    r.cleanup();
  }
});

/* ------------------------------------------------------------------ *
 * HT-2 — a recovery's ending leaves a drive it does not own alone
 * ------------------------------------------------------------------ */

test('HT-2 (#513): a recovery whose ending finds another drive in `driving` releases nothing — the token, the grants and the drive are that drive\'s', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-halting-token-'));
  const approvals = new Approvals(() => {}, join(dir, 'pending.json'));
  const token = approvals.arm('run-b');
  const released: string[] = [];
  const drive = Promise.resolve();
  const runner = Object.assign(Object.create(Runner.prototype) as InstanceType<typeof Runner>, {
    deps: { approvals, scheduler: { releaseRun: (id: string) => { released.push(id); } } },
    driving: drive,
    recovering: true,
    lanes: new Map(),
    state: null,
  });
  const state = { id: 'run-b', slug: 'demo', phases: {}, children: {} } as unknown as RunState;
  const own = Promise.resolve();
  try {
    (runner as unknown as { disarmRecovery: (s: RunState, o: Promise<void>) => void }).disarmRecovery(state, own);
    assert.equal((runner as unknown as { driving: unknown }).driving, drive, 'the drive still drives');
    assert.deepEqual(released, [], 'its grants are its own');
    assert.ok(approvals.verify(`Bearer ${token}`), 'and so is the token');
    assert.equal((runner as unknown as { recovering: boolean }).recovering, false, 'the recovery itself is over');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/* ------------------------------------------------------------------ *
 * HT-3 — the service asks again at the hand-off
 * ------------------------------------------------------------------ */

const PLAN = `---
slug: alpha
created: 2026-12-09
status: active
phases: 2
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | schema | — | — | app | it works |
| 2 | catalogs | 1 | — | app | it still works |

## Phases

### Phase 1 — schema
- **Size:** S

### Phase 2 — catalogs
- **Size:** S
`;

test('HT-3 (#513): a watch recovery a `start` overtook during its reads answers RunBusyError — the landing is offered again, to the loop — and arms nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-halting-token-svc-'));
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  try {
    mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
    writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
    assert.equal(svc.open(root).ok, true);
    const stored = newRun({ slug: 'alpha', root } as never) as RunState;
    stored.status = 'parked';
    stored.phases['1'] = { phase: 1, status: 'pending', attempts: 1, sessionId: 'sess-1' } as PhaseRecord;
    saveRun(stored);

    let armed = 0;
    const runner = { busy: () => true, current: () => null, recover: () => { armed += 1; throw new Error('armed beside a drive'); } };
    // Free when the press arrives; a start of this plan begins while it reads.
    let asks = 0;
    (svc as unknown as { liveRunner: (slug: string) => unknown }).liveRunner = (slug: string) => {
      if (slug !== 'alpha') return null;
      asks += 1;
      return asks > 1 ? runner : null;
    };
    (svc as unknown as { runners: Map<string, unknown> }).runners.set('alpha', runner);
    const answer = await svc.recoverPhase('alpha', 1, 'recheck', { by: 'watch', settled: true }).then(() => null, (error: Error) => error);
    assert.ok(answer instanceof RunBusyError, `a busy answer, never a rejection the watch charges: ${answer?.message}`);
    assert.equal(armed, 0, 'nothing was armed beside the drive');
  } finally {
    svc.close();
    rmSync(root, { recursive: true, force: true });
  }
});
