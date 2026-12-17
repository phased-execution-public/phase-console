/**
 * The reaper's two gaps (measured-console phase 13).
 *
 * #409 — a job a WATCH names is spared, whoever ended the session. The reaper
 * spared a session's detached jobs only when the session itself had declared
 * `waiting-external` (its outcome file said so at close). The console's own
 * in-turn wait checkpoint — the 45-minute park on a session polling its own
 * detached `verify:local` — ends the session with no such file, so the reaper
 * ended the very job the park then waited on: a sweep plan's P6 parked on
 * `/tmp/p6s3/line7.exit`, a file nothing alive would ever write. Now the park
 * tells the reaper what it watches (`keep`), and a recorded descendant that
 * names the watched file (or its stem's siblings — the job's log) or the pid
 * the ref probes is spared for the spare window, by `ended` and by the sweep.
 *
 * #421 — a cut session's test runner leaves its SERVERS behind. `orphansOf`
 * reaped an orphan that IS a test runner or holds one below it; Playwright's
 * `webServer` children (a catalog server, `next build && next start`) are
 * neither once the runner itself is gone, so a usage-limit cut left them on the
 * next attempt's ports ("http://127.0.0.1:3195/health is already used"). The
 * reaper now records, at sample time, that a descendant was spawned BENEATH a
 * test runner, and reaps such an orphan too — the console's own e2e tour
 * (fixture console, vite) as much as any repository's.
 *
 * #503 (steady-console phase 15) — a session that recorded its outcome and
 * outlived its input's close settles without it (`SpawnOutcome.lingering`), and
 * the reaper owns its leader from there (`linger`): answered as its session's
 * job, sampled on, ended through the ladder with its group once its ceiling
 * passes or before its phase boards or verifies again (`endLingering`), and
 * what it left judged as `ended` judges it — a parked session's spared.
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { REAP_SAMPLE_MS, REAP_SPARE_MS, SessionReaper, liveJobs, orphansOf } from '../server/runner/reap.ts';
import { recent } from '../server/log.ts';
import type { ProcessRow } from '../server/pid.ts';
import { vettedBash } from '../server/vetted-bash.ts';

const settle = (ms: number) => new Promise((done) => setTimeout(done, ms));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** A reaper over a table the test writes, a clock it winds, and an `end` that records. */
function stubReaper() {
  let clock = Date.parse('2026-10-26T12:00:00Z');
  const box = { table: [] as ProcessRow[] };
  const ended: number[] = [];
  const reaper = new SessionReaper({
    table: async () => box.table, now: () => clock,
    end: async (pid) => { ended.push(pid); box.table = box.table.filter((row) => row.pid !== pid && row.ppid !== pid); return 'exited'; },
  });
  return { reaper, box, ended, wind: (ms: number) => { clock += ms; }, at: () => clock };
}

test('RP-1: a checkpointed session keeps the job its watch names — by the exit file — and loses its other orphans (#409)', async () => {
  const { reaper, box, ended, wind, at } = stubReaper();
  const t = at();
  const job = { pid: 301, ppid: 300, pgid: 301, startedMs: t, command: "sh -c task verify:local > /tmp/p6s3/line7.log 2>&1; echo $? > /tmp/p6s3/line7.exit" };
  const suite = { pid: 302, ppid: 301, pgid: 301, startedMs: t, command: 'node --test --test-concurrency=1 tests/unit' };
  const stray = { pid: 401, ppid: 400, pgid: 401, startedMs: t, command: 'npx vitest run' };
  try {
    reaper.begin(100, { sessionId: 'sess-409' });
    box.table = [{ pid: 100, ppid: 1, pgid: 100, startedMs: t, command: 'claude -p' },
      { pid: 300, ppid: 100, pgid: 300, startedMs: t, command: 'zsh' }, job, suite,
      { pid: 400, ppid: 100, pgid: 400, startedMs: t, command: 'zsh' }, stray];
    await reaper.observe();
    // The console's in-turn wait checkpoint: it parks on the job's exit file, then ends the session.
    reaper.keep('sess-409', ['cmd:"test -f /tmp/p6s3/line7.exit"']);
    box.table = [{ ...job, ppid: 1 }, suite, { ...stray, ppid: 1 }];
    wind(60_000);
    const reaped = await reaper.ended(100);
    assert.deepEqual(reaped.map((row) => row.pid), [401], 'the stray suite is reaped; the watched job is not');
    assert.deepEqual(ended, [401]);
    wind(60 * 60_000);
    assert.deepEqual(await reaper.sweep(), [], 'and the sweep keeps it while the wait may still run');
    wind(REAP_SPARE_MS);
    assert.deepEqual((await reaper.sweep()).map((row) => row.pid), [301], 'past the spare it is an orphan older than its session');
  } finally { reaper.stop(); }
});

test('RP-2: a ref that probes a pid keeps that job; a ref naming the log\'s stem keeps the job that writes it; a keep for another session keeps nothing (#409)', async () => {
  const { reaper, box, at } = stubReaper();
  const t = at();
  const byPid = { pid: 501, ppid: 500, pgid: 501, startedMs: t, command: 'bash -c npm test' };
  const byStem = { pid: 502, ppid: 500, pgid: 502, startedMs: t, command: 'bash -c npx playwright test > /srv/x/runs/p8-gate.log 2>&1; echo $? > /srv/x/runs/p8-gate.code' };
  const other = { pid: 503, ppid: 500, pgid: 503, startedMs: t, command: 'bash -c pytest -q > /srv/x/runs/other.log' };
  try {
    reaper.begin(200, { sessionId: 'sess-a' });
    box.table = [{ pid: 200, ppid: 1, pgid: 200, startedMs: t, command: 'claude -p' },
      { pid: 500, ppid: 200, pgid: 500, startedMs: t, command: 'zsh' }, byPid, byStem, other];
    await reaper.observe();
    reaper.keep('sess-a', ['cmd:"! kill -0 501"', 'cmd:"test -f /srv/x/runs/p8-gate.done"']);
    reaper.keep('sess-b', ['cmd:"test -f /srv/x/runs/other.done"']);
    box.table = [{ ...byPid, ppid: 1 }, { ...byStem, ppid: 1 }, { ...other, ppid: 1 }];
    const reaped = await reaper.ended(200);
    assert.deepEqual(reaped.map((row) => row.pid), [503], 'only the job no watch of THIS session names');
  } finally { reaper.stop(); }
});

test('RP-3: a cut session\'s Playwright webServer children are reaped once the runner is gone; an orphan never beneath a runner is not (#421)', async () => {
  const { reaper, box, ended, at } = stubReaper();
  const t = at();
  const runner = { pid: 301, ppid: 300, pgid: 301, startedMs: t, command: 'node /repo/node_modules/.bin/playwright test --project tv-smoke --project tv-public' };
  const catalog = { pid: 302, ppid: 301, pgid: 301, startedMs: t, command: 'node e2e/_helpers/tv-catalog-server.mjs 3195' };
  const nextSh = { pid: 303, ppid: 301, pgid: 301, startedMs: t, command: 'sh -c pnpm next build && I18N_API_BASE=http://127.0.0.1:3195 pnpm next start -p 3105' };
  const nextServer = { pid: 304, ppid: 303, pgid: 301, startedMs: t, command: 'next-server (v15.1.0)' };
  // The console's own tour: node e2e/run.ts → playwright → the fixture console and vite.
  const tour = { pid: 311, ppid: 310, pgid: 311, startedMs: t, command: 'node e2e/run.ts' };
  const tourRunner = { pid: 312, ppid: 311, pgid: 311, startedMs: t, command: 'node /pe/viewer/node_modules/.bin/playwright test' };
  const fixture = { pid: 313, ppid: 312, pgid: 311, startedMs: t, command: 'node --experimental-strip-types server/index.ts --port 4917 --no-open' };
  const vite = { pid: 314, ppid: 312, pgid: 311, startedMs: t, command: 'node /pe/viewer/node_modules/.bin/vite --port 5917' };
  const daemon = { pid: 321, ppid: 320, pgid: 321, startedMs: t, command: 'node scripts/dev-daemon.mjs' };
  try {
    reaper.begin(100, { sessionId: 'sess-421' });
    box.table = [{ pid: 100, ppid: 1, pgid: 100, startedMs: t, command: 'claude -p' },
      { pid: 300, ppid: 100, pgid: 300, startedMs: t, command: 'zsh' }, runner, catalog, nextSh, nextServer,
      { pid: 310, ppid: 100, pgid: 310, startedMs: t, command: 'zsh' }, tour, tourRunner, fixture, vite,
      { pid: 320, ppid: 100, pgid: 320, startedMs: t, command: 'zsh' }, daemon];
    await reaper.observe();
    // The usage limit cuts the session; the runners die with their shells, their servers do not.
    box.table = [{ ...catalog, ppid: 1 }, { ...nextSh, ppid: 1 }, nextServer, { ...fixture, ppid: 1 }, { ...vite, ppid: 1 }, { ...daemon, ppid: 1 }];
    const reaped = await reaper.ended(100);
    assert.deepEqual(reaped.map((row) => row.pid).sort(), [302, 303, 313, 314], 'every server a test runner started');
    assert.deepEqual(ended.sort(), [302, 303, 313, 314]);
    assert.ok(box.table.some((row) => row.pid === 321), 'an orphan no runner started is nobody\'s to reap');
  } finally { reaper.stop(); }
});

test('RP-3: the rule, pure — orphansOf reads "spawned beneath a runner" from what was recorded', () => {
  const t = Date.parse('2026-10-26T12:00:00Z');
  const seen = new Map([
    [302, { startedMs: t, command: 'node e2e/_helpers/tv-catalog-server.mjs 3195', underRunner: true }],
    [321, { startedMs: t, command: 'node scripts/dev-daemon.mjs' }],
  ]);
  const rows = [{ pid: 302, ppid: 1, pgid: 301, startedMs: t, command: 'node e2e/_helpers/tv-catalog-server.mjs 3195' },
    { pid: 321, ppid: 1, pgid: 321, startedMs: t, command: 'node scripts/dev-daemon.mjs' }];
  assert.deepEqual(orphansOf(rows, seen, t + 1_000).map((row) => row.pid), [302]);
});

/**
 * Exit criterion 2, with real processes: a session that started its suite
 * detached and was checkpointed by the console (no outcome file) keeps the
 * suite alive, and the suite writes its sentinel; the twin with no watch
 * loses it, which is #409.
 */
test('RP-4: a checkpointed session\'s detached suite, watched by `cmd:"test -f …/x.done"`, lives and writes its sentinel (#409)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-reap-keep-'));
  writeFileSync(join(dir, 'slow.test.mjs'), "import test from 'node:test';\ntest('slow', () => new Promise((done) => setTimeout(done, 2500)));\n");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('NODE_TEST')));
  const strays: number[] = [];
  const session = (name: string) => {
    const done = join(dir, `${name}.done`);
    const pidFile = join(dir, `${name}.pid`);
    // The "session": a group leader whose one command detaches a suite the way
    // the plan teaches (`nohup … &`, its own group), then idles.
    const leader = spawn(vettedBash(), ['-c', [
      'set -m',
      `nohup sh -c ${JSON.stringify(`node --test ${join(dir, 'slow.test.mjs')} > ${join(dir, `${name}.log`)} 2>&1; echo $? > ${done}`)} >/dev/null 2>&1 & echo $! > ${JSON.stringify(pidFile)}`,
      'sleep 120',
    ].join('\n')], { detached: true, stdio: 'ignore', env });
    return { leader, done, pidFile };
  };
  const kept = session('kept');
  const lost = session('lost');
  try {
    const reaper = new SessionReaper();
    reaper.begin(kept.leader.pid!, { sessionId: 'rp4-kept' });
    reaper.begin(lost.leader.pid!, { sessionId: 'rp4-lost' });
    for (let i = 0; i < 100 && !(existsSync(kept.pidFile) && existsSync(lost.pidFile)); i++) await settle(50);
    const keptJob = Number(readFileSync(kept.pidFile, 'utf8'));
    const lostJob = Number(readFileSync(lost.pidFile, 'utf8'));
    strays.push(keptJob, lostJob);
    await settle(400);
    await reaper.observe();
    // The console's checkpoint: the park names the sentinel, then the session is ended.
    reaper.keep('rp4-kept', [`cmd:"test -f ${kept.done}"`]);
    for (const { leader } of [kept, lost]) {
      const exited = new Promise((done) => leader.once('exit', done));
      process.kill(leader.pid!, 'SIGKILL');
      await exited;
    }
    await settle(200);
    await reaper.ended(kept.leader.pid!);
    await reaper.ended(lost.leader.pid!);
    await settle(300);
    assert.equal(alive(keptJob), true, 'the watched job outlives the checkpoint');
    assert.equal(alive(lostJob), false, 'the unwatched twin is reaped, as #222 wants');
    for (let i = 0; i < 100 && !existsSync(kept.done); i++) await settle(100);
    assert.equal(readFileSync(kept.done, 'utf8').trim(), '0', 'and it wrote the sentinel the park waits on');
    assert.equal(existsSync(lost.done), false);
    reaper.stop();
  } finally {
    for (const pid of strays) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
    for (const { leader } of [kept, lost]) { try { process.kill(-leader.pid!, 'SIGKILL'); } catch { /* gone */ } }
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ *
 * RP-5 — the runner's half: the console's own checkpoint names the job
 * ------------------------------------------------------------------ */

const MINUTE = 60_000;

/** A runner over a stub engine and one held session, as `clock-guard-own-loop.test.ts` builds one. */
async function heldRun() {
  const { Runner } = await import('../server/runner/runner.ts');
  const { chmodSync, mkdirSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'pc-reap-park-'));
  const scripts = join(root, 'scripts');
  const stub = join(root, '.stub');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(stub, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(stub, 'done'), '');
  const script = (name: string, body: string) => { writeFileSync(join(scripts, name), body); chmodSync(join(scripts, name), 0o755); };
  script('phase-graph.sh', `#!/usr/bin/env bash
S="${stub}"; mode="\${2:-}"; arg="\${3:-}"
case "$mode" in
  --memory-block)
    if grep -qx 1 "$S/done" 2>/dev/null; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --size) echo M ;;
  *) exit 0 ;;
esac
`);
  script('phase-lock.sh', '#!/usr/bin/env bash\n[ "${2:-}" = "status" ] && echo "phase ${3:-?}: free"\nexit 0\n');
  script('validate.sh', '#!/usr/bin/env bash\necho "VALIDATE OK"\n');
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  const inSession = new Promise<void>((done) => { entered = done; });
  let sink: ((event: import('../server/runner/spawn.ts').StreamEvent) => void) | undefined;
  const at = { now: Date.parse('2026-10-26T10:00:00.000Z') };
  const instance = new Runner({
    scriptsDir: scripts, now: () => new Date(at.now), verificationText: () => '`true`',
    spawn: async (request) => {
      sink = request.onEvent;
      request.onHandle?.({ pid: undefined, open: () => true, send: () => true, setFrozen: () => {} });
      request.onEvent?.({ kind: 'init', sessionId: 'sess-rp5', model: 'stub-1', tools: 0 });
      entered();
      await held;
      writeFileSync(join(stub, 'done'), '1\n');
      return { signal: { subtype: 'success', code: 0, text: '' }, sessionId: 'sess-rp5', costUsd: 0.01, turns: 2, resultText: 'done', durationMs: 10, argv: ['-p'] };
    },
  });
  return {
    instance, root, inSession, release: () => release(),
    say: (event: import('../server/runner/spawn.ts').StreamEvent) => sink?.(event),
    wind: (ms: number) => { at.now += ms; },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('RP-5: the in-turn wait checkpoint on a detached job names that job to the reaper before it ends the session (#409)', async () => {
  const { sessionReaper } = await import('../server/runner/reap.ts');
  const run = await heldRun();
  const exit = '/tmp/pc-rp5/line7.exit';
  try {
    await run.instance.start({ slug: 'demo', root: run.root, onlyPhases: [1] });
    await run.inSession;
    // The session detaches its suite, then polls the sentinel in-turn — the #409 shape.
    run.say({ kind: 'tool', id: 'toolu_job', name: 'Bash', summary: `nohup sh -c 'npm test > /tmp/pc-rp5/line7.log 2>&1; echo $? > ${exit}' >/dev/null 2>&1 &` });
    run.say({ kind: 'tool-result', id: 'toolu_job', ok: true });
    run.say({ kind: 'tool', id: 'toolu_poll', name: 'Bash', summary: `until [ -f ${exit} ]; do sleep 10; done` });
    for (let minute = 0; minute < 60 && run.instance.current()!.phases['1'].status === 'running'; minute += 5) {
      run.wind(5 * MINUTE);
      await run.instance.tickLiveness();
    }
    assert.equal(run.instance.current()!.phases['1'].status, 'waiting', 'the console parked the phase on its own job');
    assert.ok(sessionReaper.keptRefs('sess-rp5').includes(exit), `the reaper was told: ${JSON.stringify(sessionReaper.keptRefs('sess-rp5'))}`);
    run.release();
    await run.instance.wait();
  } finally { run.cleanup(); }
});

test('RP-6: liveJobs, pure — a recorded descendant outside the leader\'s group, an orphan the samples missed that names the probed path, the top of each tree (steady-console phase 14, #451 #469 #475)', () => {
  const t = Date.parse('2026-12-10T10:00:00Z');
  const seen = new Map([
    [201, { startedMs: t + 5_000, command: 'bash -c npm run build > /tmp/sc/build.log' }],
    [202, { startedMs: t + 5_100, command: 'node build.mjs' }],
    [203, { startedMs: t + 6_000, command: 'node mcp-server.mjs' }],
    [204, { startedMs: t + 7_000, command: 'sleep 900' }],
  ]);
  const rows: ProcessRow[] = [
    { pid: 201, ppid: 1, pgid: 201, startedMs: t + 5_000, command: 'bash -c npm run build > /tmp/sc/build.log' },
    { pid: 202, ppid: 201, pgid: 201, startedMs: t + 5_100, command: 'node build.mjs' },
    // In the leader's own group: it ends with the session.
    { pid: 203, ppid: 100, pgid: 100, startedMs: t + 6_000, command: 'node mcp-server.mjs' },
    // The pid came back as somebody else's process.
    { pid: 204, ppid: 1, pgid: 204, startedMs: t + 60_000, command: 'sleep 900' },
    // Never recorded — orphaned between two samples — and it names the probe's stem.
    { pid: 301, ppid: 1, pgid: 301, startedMs: t + 20_000, command: 'node --test suite.ts --log /tmp/sc/vl.log' },
    // Names the stem too, but started before the session: not its job.
    { pid: 302, ppid: 1, pgid: 302, startedMs: t - 60_000, command: 'tail -f /tmp/sc/vl.log' },
    // Started inside the window, names nothing the probe does.
    { pid: 303, ppid: 1, pgid: 303, startedMs: t + 30_000, command: 'caffeinate -i' },
  ];
  const span = { leader: 100, from: t, to: t + 40_000 };
  const jobs = liveJobs(rows, seen, span, ['cmd:test -f /tmp/sc/vl.rc']).map((row) => row.pid).sort();
  assert.deepEqual(jobs, [201, 301], 'the recorded build (its node child folded into it) and the orphan the samples missed');
  assert.deepEqual(liveJobs(rows, seen, span, []).map((row) => row.pid), [201], 'with no probe, only what was recorded');
  assert.deepEqual(liveJobs(rows, seen, span, ['cmd:/usr/bin/curl -sf --unix-socket /var/run/docker.sock http://localhost/_ping'])
    .map((row) => row.pid), [201], 'a probe of the machine names no job of the session');
  assert.deepEqual(liveJobs(rows, seen, { leader: 100, from: t }, ['cmd:kill -0 303']).map((row) => row.pid).sort(), [201, 303],
    'a probed pid started inside an open window is the session\'s');
});

test('RP-7: liveJobsOf answers every leader of the session id from one table at most a sample old; stillRunning reads a keep\'s jobs by pid and start time', async () => {
  const { reaper, box, wind, at } = stubReaper();
  let reads = 0;
  const counting = new SessionReaper({
    table: async () => { reads += 1; return box.table; }, now: () => at(), end: async () => 'exited',
  });
  const start = at();
  box.table = [
    { pid: 500, ppid: 1, pgid: 500, startedMs: start - 1_000, command: 'claude -p' },
    { pid: 501, ppid: 500, pgid: 501, startedMs: start + 1_000, command: 'sleep 600' },
  ];
  counting.begin(500, { sessionId: 'sid-a' });
  await counting.observe();
  // The resume: another leader under the same session id.
  counting.begin(510, { sessionId: 'sid-a' });
  box.table = [{ pid: 501, ppid: 1, pgid: 501, startedMs: start + 1_000, command: 'sleep 600' }];
  wind(REAP_SAMPLE_MS + 1);
  const first = await counting.liveJobsOf('sid-a');
  assert.deepEqual(first.map((job) => [job.pid, job.command]), [[501, 'sleep 600']]);
  assert.equal(first[0]!.startedAt, new Date(start + 1_000).toISOString());
  const readsBefore = reads;
  assert.equal((await counting.liveJobsOf('sid-a')).length, 1);
  assert.equal(reads, readsBefore, 'a table read inside the sample window is reused');
  assert.deepEqual(await counting.liveJobsOf('sid-unknown'), [], 'a session the reaper never saw: nothing it can vouch for');
  box.table = [];
  assert.equal((await counting.stillRunning(first)).length, 1, 'inside the window the reading stands');
  wind(REAP_SAMPLE_MS + 1);
  assert.deepEqual(await counting.stillRunning(first), [], 'read afresh, the job is gone');
  box.table = [{ pid: 501, ppid: 1, pgid: 501, startedMs: start + 90_000, command: 'sleep 600' }];
  wind(REAP_SAMPLE_MS + 1);
  assert.deepEqual(await counting.stillRunning(first), [], 'a recycled pid is not the job');
  counting.stop();
  reaper.stop();
});

/* ------------------------------------------------------------------ *
 * RP-8 — a lingering leader (steady-console phase 15, #503)
 * ------------------------------------------------------------------ */

const dueLingerers = (reaper: SessionReaper): Promise<void> =>
  (reaper as unknown as { endDueLingerers(): Promise<void> }).endDueLingerers();

test('RP-8: a lingering leader is its session\'s job, and is ended with its group once its ceiling passes — session.reaped {when: lingered} (#503)', async () => {
  const { reaper, box, ended, wind, at } = stubReaper();
  const t = at();
  const leader = { pid: 700, ppid: 1, pgid: 700, startedMs: t, command: 'claude -p --output-format stream-json' };
  const shell = { pid: 701, ppid: 700, pgid: 700, startedMs: t + 1_000, command: 'bash -c npm run build' };
  try {
    reaper.begin(700, { sessionId: 'sid-linger', slug: 'demo', phase: 3 });
    box.table = [leader, shell];
    await reaper.observe();
    assert.deepEqual(await reaper.liveJobsOf('sid-linger'), [], 'before it lingers: its group dies with it, so no job outlives it');
    reaper.linger(700, t + 600_000);
    wind(REAP_SAMPLE_MS + 1);
    assert.deepEqual((await reaper.liveJobsOf('sid-linger')).map((job) => job.pid), [700],
      'lingering: the leader is the job — the top, not the shell it waits on below it');
    wind(300_000);
    await dueLingerers(reaper);
    assert.deepEqual(ended, [], 'inside its ceiling nothing is ended');
    wind(300_000);
    await dueLingerers(reaper);
    assert.deepEqual(ended, [700], 'past its ceiling: the leader, through the ladder, with its group');
    const said = recent(200).filter((entry) => entry.event === 'session.reaped' && entry.data?.leader === 700);
    assert.deepEqual(said.map((entry) => [entry.data?.when, entry.data?.why]), [['lingered', 'ceiling']]);
    assert.deepEqual(said[0]!.data?.pids, [700, 701]);
    assert.deepEqual(await reaper.ended(700), [], 'the close that follows finds it judged once');
    await dueLingerers(reaper);
    assert.deepEqual(ended, [700], 'and the ceiling never ends it twice');
  } finally { reaper.stop(); }
});

test('RP-8: endLingering before a boarding ends it now; one that never lingered, or already closed, is left alone (#503)', async () => {
  const { reaper, box, ended, at } = stubReaper();
  const t = at();
  try {
    reaper.begin(710, { sessionId: 'sid-board' });
    box.table = [{ pid: 710, ppid: 1, pgid: 710, startedMs: t, command: 'claude -p' }];
    await reaper.observe();
    assert.deepEqual(await reaper.endLingering(710, 'boarding'), [], 'a session that never lingered is not the runner\'s to end');
    assert.deepEqual(ended, []);
    reaper.linger(710, t + 600_000);
    const reaped = await reaper.endLingering(710, 'boarding');
    assert.deepEqual([reaped.map((row) => row.pid), ended], [[710], [710]]);
    const said = recent(200).filter((entry) => entry.event === 'session.reaped' && entry.data?.leader === 710);
    assert.deepEqual(said.map((entry) => [entry.data?.when, entry.data?.why]), [['lingered', 'boarding']]);
    // A leader that closed on its own before the boarding: the close judged it.
    reaper.begin(720, { sessionId: 'sid-closed' });
    box.table = [{ pid: 720, ppid: 1, pgid: 720, startedMs: t, command: 'claude -p' }];
    reaper.linger(720, t + 600_000);
    box.table = [];
    await reaper.ended(720);
    assert.deepEqual(await reaper.endLingering(720, 'verification'), []);
    assert.deepEqual(ended, [710]);
  } finally { reaper.stop(); }
});

test('RP-8: a lingering session that parked spares what it detached, as #409\'s rule spares it; one that did not loses its orphans (#503)', async () => {
  for (const parked of [true, false]) {
    const { reaper, box, ended, wind, at } = stubReaper();
    const t = at();
    const leader = { pid: 800, ppid: 1, pgid: 800, startedMs: t, command: 'claude -p' };
    // A suite the session detached on purpose: its own group, under a shell of the session's.
    const detached = { pid: 802, ppid: 801, pgid: 802, startedMs: t + 1_000, command: 'npx playwright test --reporter=line' };
    try {
      reaper.begin(800, { sessionId: `sid-park-${parked}` });
      box.table = [leader, { pid: 801, ppid: 800, pgid: 800, startedMs: t + 500, command: 'zsh' }, detached];
      await reaper.observe();
      reaper.linger(800, t + 600_000, { spare: parked });
      // Its shell went; the detached job is an orphan now.
      box.table = [leader, { ...detached, ppid: 1 }];
      wind(600_001);
      await dueLingerers(reaper);
      if (parked) {
        assert.deepEqual(ended, [800], 'the leader ends at its ceiling; the job its park waits on is spared');
        wind(60 * 60_000);
        assert.deepEqual(await reaper.sweep(), [], 'and the sweep keeps sparing it inside the spare window');
      } else {
        assert.deepEqual(ended, [800, 802], 'no park: the orphaned suite is reaped with it');
      }
    } finally { reaper.stop(); }
  }
});
