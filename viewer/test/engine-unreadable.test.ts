/**
 * Unreadable is never an answer (steady-console phase 2 — #473, #497, #474,
 * N-54): one result type for every engine read, a retry for the reads, no
 * cached failure, a load-aware ceiling and one subprocess for identical reads.
 *
 * EU-1  a read script that dies once is answered by its retry.
 * EU-2  one that dies twice resolves `unreadable` (`attempts: 2`) with two
 *       `engine.died` warn lines.
 * EU-3  a WRITE script that dies is classified and logged, never run again —
 *       through the pool and outside it.
 * EU-4  a keyed read that died is not served from the cache to the next ask;
 *       and `service.lint()` read again after `BOARD_RETRY_MS` returns the
 *       new verdict.
 * EU-5  the rule: what is unreadable, what is an answer, and the sentence.
 * EU-6  under a load of 3.0 per CPU the board ceiling is twice
 *       `ENGINE_TIMEOUT_MS`, and the spawn runs under it; a timed-out read is
 *       retried once.
 * EU-7  five identical un-keyed reads queued behind a full pool start ONE
 *       subprocess; a read that has started is never joined.
 *
 * Every script is a stub under a temp scripts dir, so nothing here reads a
 * real plan, and every seam it narrows is restored after it.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ENGINE_READ_SCRIPTS, ENGINE_RETRY_BACKOFF_MS, ENGINE_TIMEOUT_MS, LINT_TIMEOUT_MS, ceilingFor, describeUnreadable,
  engineLoadFactor, engineQueue, engineRead, invalidate, readMemoryBlock, run, runOutsidePool,
  setEngineLoadProbe, setEngineRetryBackoff, setEngineTimeouts, unreadableOf, type EngineResult, type Unreadable,
} from '../server/engine.ts';
import { type Entry, configureLog, revertLevel } from '../server/log.ts';

const dir = mkdtempSync(join(tmpdir(), 'pc-engine-unreadable-'));

// Every attempt in this file is short: the back-off is not what is under test.
setEngineRetryBackoff(10);
setEngineLoadProbe(() => 0);

test.after(() => {
  setEngineRetryBackoff(null);
  setEngineLoadProbe(null);
  setEngineTimeouts(null);
  revertLevel();
  configureLog(null);
  rmSync(dir, { recursive: true, force: true });
});

/** Point the log at a fresh file; read back the `engine.died` lines written to it. */
function deaths(): () => Entry[] {
  revertLevel();
  const file = join(dir, `log-${Math.random().toString(36).slice(2)}.ndjson`);
  configureLog(file);
  return () => {
    let raw: string;
    try { raw = readFileSync(file, 'utf8'); } catch { return []; }
    return raw.trimEnd().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Entry)
      .filter((entry) => entry.event === 'engine.died');
  };
}

/**
 * A scripts dir holding `name`, whose body sees `$S` (a state dir), `$N` (this
 * call's 1-based number — every call appends to `$S/calls`) and its args.
 */
function stub(name: string, body: string): { scripts: string; root: string; state: string; calls: () => number } {
  const scripts = mkdtempSync(join(dir, 'scripts-'));
  const root = mkdtempSync(join(dir, 'root-'));
  const state = mkdtempSync(join(dir, 'state-'));
  writeFileSync(join(scripts, name), `S="${state}"\necho x >> "$S/calls"\nN=$(wc -l < "$S/calls" | tr -d ' ')\n${body}\n`);
  const calls = (): number => (existsSync(join(state, 'calls')) ? readFileSync(join(state, 'calls'), 'utf8').trim().split('\n').length : 0);
  return { scripts, root, state, calls };
}

/** The #509 signature: exit 139 and not one byte on either stream. */
const DIES = 'exit 139';

/* ------------------------------------------------------------------ *
 * EU-1 … EU-3 — the retry, and only for reads
 * ------------------------------------------------------------------ */

test('EU-1: a read script that dies once is answered by its retry — one engine.died warn line, retrying', async () => {
  const s = stub('phase-graph.sh', `if [ "$N" = 1 ]; then ${DIES}; fi\necho "done: 1"`);
  const died = deaths();
  const result = await run({ scriptsDir: s.scripts, root: s.root }, 'phase-graph.sh', ['alpha', '--memory-block']);
  assert.equal(result.code, 0);
  assert.equal(result.unreadable, undefined, 'the retry answered: this result is readable');
  assert.deepEqual(readMemoryBlock(result).done, [1]);
  assert.equal(s.calls(), 2);
  const lines = died();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].level, 'warn');
  assert.deepEqual(
    [lines[0].data?.script, lines[0].data?.mode, lines[0].data?.slug, lines[0].data?.why, lines[0].data?.code, lines[0].data?.attempt, lines[0].data?.retrying],
    ['phase-graph.sh', '--memory-block', 'alpha', 'crash-exit', 139, 1, true],
  );
});

test('EU-2: a read that dies twice resolves unreadable (attempts: 2) with two engine.died warn lines', async () => {
  const s = stub('phase-graph.sh', DIES);
  const died = deaths();
  const result = await run({ scriptsDir: s.scripts, root: s.root }, 'phase-graph.sh', ['alpha', '--memory-block']);
  assert.equal(s.calls(), 2, 'tried once more, and no more — the vetted bash makes a second death the rare one');
  const u = unreadableOf(result);
  assert.ok(u);
  assert.deepEqual(
    { why: u.why, code: u.code, signal: u.signal, attempts: u.attempts, script: u.script, mode: u.mode, stderrTail: u.stderrTail },
    { why: 'crash-exit', code: 139, signal: null, attempts: 2, script: 'phase-graph.sh', mode: '--memory-block', stderrTail: '' },
  );
  assert.deepEqual(engineRead(result), { kind: 'unreadable', unreadable: u });
  const board = readMemoryBlock(result);
  assert.equal(board.unreadable, u, 'the board carries it');
  assert.equal(board.error, 'phase-graph.sh --memory-block died with exit 139, twice, with no output');
  assert.equal(board.timedOut, undefined, 'a death is not a timeout');
  assert.deepEqual(died().map((l) => [l.level, l.data?.attempt, l.data?.retrying]), [['warn', 1, true], ['warn', 2, false]]);
});

test('EU-3: a write script that dies is not run again — through the pool or outside it — and is still stamped and logged', async () => {
  assert.ok(!ENGINE_READ_SCRIPTS.has('phase-lock.sh'));
  assert.deepEqual([...ENGINE_READ_SCRIPTS].sort(), ['next-phase-prompt.sh', 'phase-graph.sh', 'validate.sh']);
  const pooled = stub('phase-lock.sh', DIES);
  const died = deaths();
  const result = await run({ scriptsDir: pooled.scripts, root: pooled.root }, 'phase-lock.sh', ['alpha', 'release', '3']);
  assert.equal(pooled.calls(), 1, 'a write that died may have written: never twice');
  assert.equal(result.unreadable?.attempts, 1);
  assert.equal(result.unreadable?.mode, 'release');
  const outside = stub('phase-lock.sh', 'kill -SEGV $$');
  const claim = await runOutsidePool({ scriptsDir: outside.scripts, root: outside.root }, 'phase-lock.sh', ['alpha', 'claim', '3']);
  assert.equal(outside.calls(), 1);
  assert.deepEqual([claim.unreadable?.why, claim.unreadable?.signal, claim.unreadable?.code], ['signal', 'SIGSEGV', null]);
  assert.deepEqual(died().map((l) => [l.data?.mode, l.data?.why, l.data?.retrying]), [['release', 'crash-exit', false], ['claim', 'signal', false]]);
});

/* ------------------------------------------------------------------ *
 * EU-4 — no cached failure
 * ------------------------------------------------------------------ */

test('EU-4: a keyed read that died is not served from the cache to the next ask; a readable one still is', async () => {
  invalidate();
  const s = stub('phase-graph.sh', `if [ "$N" -le 2 ]; then ${DIES}; fi\necho off`);
  const opts = { scriptsDir: s.scripts, root: s.root };
  const key = { slug: 'alpha', revision: 1 };
  const dead = await run(opts, 'phase-graph.sh', ['alpha', '--qa-mode'], key);
  assert.equal(dead.unreadable?.attempts, 2);
  const next = await run(opts, 'phase-graph.sh', ['alpha', '--qa-mode'], key);
  assert.notEqual(next, dead, '#497: the dead read left the cache the moment it resolved');
  assert.equal(next.stdout.trim(), 'off');
  assert.equal(s.calls(), 3);
  const again = await run(opts, 'phase-graph.sh', ['alpha', '--qa-mode'], key);
  assert.equal(again, next, 'the readable answer is the revision\'s, cached as before');
  assert.equal(s.calls(), 3);
});

/* ------------------------------------------------------------------ *
 * EU-5 — the rule and the sentence
 * ------------------------------------------------------------------ */

const result = (fields: Partial<EngineResult>): EngineResult => ({ code: 0, stdout: '', stderr: '', ms: 5, timedOut: false, ...fields });

test('EU-5: a timeout, a signal, an exit of 128 or above, exit 70 and a spawn that never started are unreadable — a non-zero exit with words is an answer', () => {
  const why = (fields: Partial<EngineResult>) => unreadableOf(result(fields))?.why ?? null;
  assert.equal(why({ code: 1, timedOut: true, signal: 'SIGKILL' }), 'timeout');
  assert.equal(why({ code: 1, signal: 'SIGSEGV' }), 'signal');
  assert.equal(why({ code: 139 }), 'crash-exit');
  assert.equal(why({ code: 128 }), 'crash-exit');
  assert.equal(why({ code: 70 }), 'unrun');
  assert.equal(why({ code: 1, spawnError: 'spawn /bin/bash EAGAIN' }), 'spawn-failed');
  // Answers, every one: the engine said what it meant.
  assert.equal(why({ code: 0, stdout: 'done: 1' }), null);
  assert.equal(why({ code: 0 }), null, 'an empty exit-0 read is its reader\'s to judge (phase 3), never the wrapper\'s');
  assert.equal(why({ code: 1, stderr: 'ERROR: no such plan' }), null);
  assert.equal(why({ code: 1, stdout: 'LINT FAIL: 2 problem(s)' }), null);
  assert.equal(why({ code: 1, stdout: 'blocked: phase 2 not done' }), null, 'a closed gate');
  assert.equal(why({ code: 1, stdout: 'open' }), null, '--closed\'s open');
  assert.equal(why({ code: 2 }), null);
  assert.equal(why({ code: 127 }), null);
  assert.equal(engineRead(result({ code: 1, stderr: 'ERROR: x' })).kind, 'ok');
});

test('EU-5: the Unreadable a result carries, and describeUnreadable\'s sentence for each why', () => {
  const tail = 'x'.repeat(3000) + '\nlast words';
  const u = unreadableOf(result({ code: 70, stderr: tail, ms: 1234 }));
  assert.ok(u);
  assert.equal(u.stderrTail.length, 2048, 'the last 2,048 characters');
  assert.ok(u.stderrTail.endsWith('last words'));
  assert.equal(unreadableOf(result({ code: 139, stdout: 'only stdout' }))?.stderrTail, 'only stdout', 'stderr, else stdout');
  const base: Unreadable = { why: 'crash-exit', code: 139, signal: null, timedOut: false, stderrTail: '', ms: 900, attempts: 1, script: 'phase-graph.sh', mode: '--deps' };
  assert.equal(describeUnreadable(base), 'phase-graph.sh --deps died with exit 139, with no output');
  assert.equal(describeUnreadable({ ...base, why: 'signal', code: null, signal: 'SIGSEGV', attempts: 2, stderrTail: 'a\nb\n' }),
    'phase-graph.sh --deps died on SIGSEGV, twice — b');
  assert.equal(describeUnreadable({ ...base, why: 'timeout', code: null, timedOut: true, ms: 45_200 }), 'phase-graph.sh --deps timed out after 45 s, with no output');
  assert.equal(describeUnreadable({ ...base, why: 'unrun', code: 70, script: 'validate.sh', mode: '', stderrTail: 'VALIDATE UNRUN: x' }),
    'validate.sh could not run (exit 70) — VALIDATE UNRUN: x');
  assert.equal(describeUnreadable({ ...base, why: 'spawn-failed', code: null, stderrTail: 'spawn /bin/bash EAGAIN' }),
    'phase-graph.sh --deps could not be started — spawn /bin/bash EAGAIN');
});

/* ------------------------------------------------------------------ *
 * EU-6 — the load-aware ceiling, and a timeout retried
 * ------------------------------------------------------------------ */

test('EU-6: the ceiling is timeoutFor × min(2, max(1, load per CPU)) — twice ENGINE_TIMEOUT_MS at 3.0 per CPU', (t) => {
  t.after(() => setEngineLoadProbe(() => 0));
  const board = ['alpha', '--memory-block'];
  setEngineLoadProbe(() => 3.0);
  assert.equal(engineLoadFactor(), 2);
  assert.equal(ceilingFor('phase-graph.sh', board), 2 * ENGINE_TIMEOUT_MS);
  assert.equal(ceilingFor('validate.sh', ['alpha']), 2 * LINT_TIMEOUT_MS);
  setEngineLoadProbe(() => 1.5);
  assert.equal(ceilingFor('phase-graph.sh', board), 1.5 * ENGINE_TIMEOUT_MS);
  setEngineLoadProbe(() => 0.25);
  assert.equal(ceilingFor('phase-graph.sh', board), ENGINE_TIMEOUT_MS, 'a quiet machine never SHORTENS a ceiling');
  setEngineLoadProbe(() => Number.NaN);
  assert.equal(engineLoadFactor(), 1);
  assert.equal(ENGINE_RETRY_BACKOFF_MS, 2_000);
});

test('EU-6: the spawn runs under that ceiling — at 3.0 per CPU a read that outlasts its plain ceiling by half answers on its first attempt', async (t) => {
  setEngineTimeouts({ board: 2_000 });
  setEngineLoadProbe(() => 3.0);
  t.after(() => { setEngineTimeouts(null); setEngineLoadProbe(() => 0); });
  const s = stub('phase-graph.sh', 'sleep 3\necho "done: 4"');
  const died = deaths();
  const answered = await run({ scriptsDir: s.scripts, root: s.root }, 'phase-graph.sh', ['alpha', '--memory-block']);
  assert.equal(answered.timedOut, false, 'killed at the plain 2 s ceiling — the load factor never reached the spawn');
  assert.deepEqual(readMemoryBlock(answered).done, [4]);
  assert.equal(s.calls(), 1);
  assert.deepEqual(died(), []);
});

test('EU-6: a read that TIMES OUT is retried once, under the ceiling of its own start', async (t) => {
  setEngineTimeouts({ board: 400 });
  t.after(() => setEngineTimeouts(null));
  const s = stub('phase-graph.sh', 'if [ "$N" = 1 ]; then sleep 5; fi\necho "done: 2"');
  const died = deaths();
  const answered = await run({ scriptsDir: s.scripts, root: s.root }, 'phase-graph.sh', ['alpha', '--memory-block']);
  assert.equal(answered.timedOut, false);
  assert.deepEqual(readMemoryBlock(answered).done, [2]);
  assert.deepEqual(died().map((l) => [l.data?.why, l.data?.retrying]), [['timeout', true]]);
});

/* ------------------------------------------------------------------ *
 * EU-7 — identical reads queued behind a full pool share one subprocess
 * ------------------------------------------------------------------ */

/** Wait (bounded) until `ready()` holds, polling the event loop — never longer than `ms`. */
async function until(ready: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('EU-7: five identical un-keyed reads queued behind a full pool start one subprocess, and all five get its answer', async () => {
  const s = stub('phase-graph.sh', 'case "$2" in\n  --hold) while [ ! -f "$3" ]; do sleep 0.02; done; echo held ;;\n  *) echo off ;;\nesac');
  const opts = { scriptsDir: s.scripts, root: s.root };
  const release = join(s.state, 'release');
  // Fill every slot with a read of its own (distinct args: nothing joins them). Runner
  // class: page reads hold at most six slots (steady-console phase 6, N-59).
  const holders = Array.from({ length: engineQueue().max }, (_, i) => run(opts, 'phase-graph.sh', ['alpha', '--hold', release, String(i)], undefined, { class: 'runner' }));
  await until(() => engineQueue().active === engineQueue().max && s.calls() === engineQueue().max);
  const asks = Array.from({ length: 5 }, () => run(opts, 'phase-graph.sh', ['alpha', '--qa-mode']));
  assert.equal(engineQueue().queued, 1, 'four of the five joined the one still waiting for a slot');
  writeFileSync(release, '');
  const answers = await Promise.all(asks);
  await Promise.all(holders);
  assert.equal(s.calls(), engineQueue().max + 1, 'one subprocess for the five');
  for (const answer of answers) assert.equal(answer, answers[0], 'the same result, to every caller that asked before it started');
  assert.equal(answers[0].stdout.trim(), 'off');
});

test('EU-7: a read that has STARTED is never joined — the next identical ask runs its own subprocess', async () => {
  const s = stub('phase-graph.sh', 'mkdir -p "$S/started-$N"\nwhile [ ! -f "$3" ]; do sleep 0.02; done\necho "run $N"');
  const opts = { scriptsDir: s.scripts, root: s.root };
  const release = join(s.state, 'release');
  const first = run(opts, 'phase-graph.sh', ['alpha', '--hold', release]);
  await until(() => existsSync(join(s.state, 'started-1')));
  const second = run(opts, 'phase-graph.sh', ['alpha', '--hold', release]);
  await until(() => existsSync(join(s.state, 'started-2')));
  writeFileSync(release, '');
  const [a, b] = await Promise.all([first, second]);
  assert.notEqual(a, b);
  assert.deepEqual([a.stdout.trim(), b.stdout.trim()], ['run 1', 'run 2'], 'the second asked after the first started: it got its own answer');
});

test('EU-7: a keyed read and a read with extra env are never coalesced — the cache and the env decide those', async () => {
  const s = stub('phase-graph.sh', 'echo "run $N"');
  const opts = { scriptsDir: s.scripts, root: s.root };
  const [a, b] = await Promise.all([
    run(opts, 'phase-graph.sh', ['alpha', '--gate-status', '2'], undefined, { env: { PHASE_EXEC_GATES: '1' } }),
    run(opts, 'phase-graph.sh', ['alpha', '--gate-status', '2']),
  ]);
  assert.notEqual(a, b);
  assert.equal(s.calls(), 2);
});

/* ------------------------------------------------------------------ *
 * EU-4 (service) — `service.lint()` asks again after BOARD_RETRY_MS
 * ------------------------------------------------------------------ */

test('EU-4: a lint that could not run is asked again after BOARD_RETRY_MS, and the new verdict is served', async (t) => {
  const { Service, BOARD_RETRY_MS } = { ...(await import('../server/service.ts')), ...(await import('../server/service-live.ts')) };
  const root = mkdtempSync(join(dir, 'svc-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', 'alpha'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), [
    '# alpha', '', '## Phase graph', '',
    '| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |',
    '|------:|-------|-----------|--------------------|-------|---------------|',
    '| 1 | one | — | — | app | it works |', '',
  ].join('\n'));
  // validate.sh dies twice (one read and its retry), then answers.
  const s = stub('validate.sh', `if [ "$N" -le 2 ]; then ${DIES}; fi\necho "VALIDATE OK — 1 phase"`);
  writeFileSync(join(s.scripts, 'phase-graph.sh'), 'exit 0\n');
  const svc = new Service({ port: 0, host: '127.0.0.1', open: false, scriptsDir: s.scripts, logFile: null } as never);
  (svc as unknown as { push: { announce: () => void } }).push.announce = () => {};
  assert.equal(svc.open(root).ok, true);
  t.after(() => { void (svc as unknown as { close?: () => unknown }).close?.(); });

  const first = await svc.lint('alpha');
  assert.equal(first?.crashed, true, 'the read died twice: could not run');
  assert.equal(first?.unreadable?.attempts, 2);
  assert.equal((await svc.lint('alpha'))?.crashed, true, 'inside BOARD_RETRY_MS the dead verdict is still the answer — the machine is not asked on every request');
  assert.equal(s.calls(), 2);

  // BOARD_RETRY_MS later: asked again, and the engine cache does not answer for it (#497).
  const realNow = Date.now;
  Date.now = () => realNow() + BOARD_RETRY_MS + 1_000;
  t.after(() => { Date.now = realNow; });
  const second = await svc.lint('alpha');
  assert.equal(second?.crashed, false);
  assert.equal(second?.summary, 'VALIDATE OK — 1 phase');
  assert.equal(s.calls(), 3);
});
