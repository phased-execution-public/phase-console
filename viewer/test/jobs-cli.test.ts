/**
 * `server/jobs-cli.ts` — the seat of a session's own long job (steady-console
 * phase 21, #477): the token it writes (the WRAPPER's pid, purpose
 * `session-job`, plan/phase/run from the environment), the marker while it
 * waits, and the release. Each test spawns the CLI as a child over a temporary
 * state home.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'jobs-cli.ts');
const trash: string[] = [];
const kids: ChildProcess[] = [];

test.after(() => {
  for (const kid of kids) { try { kid.kill('SIGKILL'); } catch { /* gone */ } }
  for (const dir of trash) rmSync(dir, { recursive: true, force: true });
});

function machine() {
  const home = mkdtempSync(join(tmpdir(), 'pc-jobs-cli-'));
  trash.push(home);
  const dir = join(home, 'phase-console', 'fleet', 'jobs');
  mkdirSync(dir, { recursive: true });
  const env = { ...process.env, XDG_STATE_HOME: home, PE_SLUG: 'demo', PE_PHASE: '7', PE_RUN_ID: 'run-1' };
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  const start = (...args: string[]) => {
    const kid = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    kids.push(kid);
    const done = new Promise<number | null>((resolve) => kid.on('exit', (code, signal) => resolve(code ?? (signal ? 128 : null))));
    return { kid, done };
  };
  const tokens = () => readdirSync(dir).filter((name) => !name.startsWith('.'));
  const markers = () => (existsSync(join(dir, '.waiting')) ? readdirSync(join(dir, '.waiting')) : []);
  return { dir, run, start, tokens, markers };
}

/** Poll for a condition, bounded, never a fixed sleep. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test('jobs-cli acquire: a free seat writes a session-job token held by the WRAPPER pid, and release removes it', () => {
  const { dir, run, tokens, markers } = machine();
  const wrapper = spawn('sleep', ['30']);
  kids.push(wrapper);
  const out = run('acquire', '--id', 'job-1', '--pid', String(wrapper.pid), '--command', 'npm test', '--budget', '1');
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), 'job-1');
  assert.deepEqual(tokens(), ['session-job-1.json']);
  const token = JSON.parse(readFileSync(join(dir, 'session-job-1.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(
    [token.id, token.instance, token.slug, token.phase, token.runId, token.purpose, token.command, token.pid],
    ['job-1', 'session', 'demo', 7, 'run-1', 'session-job', 'npm test', wrapper.pid],
  );
  assert.deepEqual(markers(), [], 'seated: no marker');
  assert.equal(run('release', '--id', 'job-1', '--pid', String(wrapper.pid)).status, 0);
  assert.deepEqual(tokens(), []);
  assert.equal(run('release', '--id', 'job-1', '--pid', String(wrapper.pid)).status, 0, 'a release with nothing to release still exits 0');
});

test('jobs-cli acquire: a full budget waits behind a waiting marker, then seats when the holder ends', async () => {
  const { dir, run, start, tokens, markers } = machine();
  const holder = spawn('sleep', ['30']);
  const wrapper = spawn('sleep', ['30']);
  kids.push(holder, wrapper);
  writeFileSync(join(dir, 'hub-other.json'), `${JSON.stringify({
    id: 'other', instance: 'hub', slug: 'x', phase: 1, purpose: 'baseline', command: 'npm test', pid: holder.pid, at: new Date().toISOString(),
  })}\n`);
  const { done, kid } = start('acquire', '--id', 'job-2', '--pid', String(wrapper.pid), '--command', 'soak', '--budget', '1');
  await until(() => markers().length === 1, 'the waiting marker');
  const marker = JSON.parse(readFileSync(join(dir, '.waiting', markers()[0]!), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(
    [marker.id, marker.purpose, marker.slug, marker.phase, marker.urgent, marker.loadHeld, marker.reason, marker.pid],
    ['job-2', 'session-job', 'demo', 7, false, false, 'budget', wrapper.pid],
  );
  assert.equal(typeof marker.since, 'number');
  assert.deepEqual(tokens(), ['hub-other.json'], 'no seat while it waits');
  holder.kill();
  assert.equal(await done, 0);
  assert.deepEqual(tokens(), ['session-job-2.json'], 'the dead holder\'s token is reclaimed, the seat is taken');
  assert.deepEqual(markers(), [], 'the marker goes with the seat');
  void kid;
  run('release', '--id', 'job-2', '--pid', String(wrapper.pid));
});

test('jobs-cli acquire: SIGTERM while waiting removes the marker and exits 143; a dead wrapper exits 1', async () => {
  const { dir, start, markers } = machine();
  const holder = spawn('sleep', ['30']);
  const wrapper = spawn('sleep', ['30']);
  kids.push(holder, wrapper);
  writeFileSync(join(dir, 'hub-other.json'), `${JSON.stringify({
    id: 'other', instance: 'hub', slug: 'x', phase: 1, purpose: 'baseline', command: 'c', pid: holder.pid, at: new Date().toISOString(),
  })}\n`);
  const first = start('acquire', '--id', 'job-3', '--pid', String(wrapper.pid), '--command', 'c', '--budget', '1');
  await until(() => markers().length === 1, 'the marker');
  first.kid.kill('SIGTERM');
  assert.equal(await first.done, 143);
  assert.deepEqual(markers(), []);
  const second = start('acquire', '--id', 'job-4', '--pid', String(wrapper.pid), '--command', 'c', '--budget', '1');
  await until(() => markers().length === 1, 'the second marker');
  wrapper.kill();
  assert.equal(await second.done, 1);
  assert.deepEqual(markers(), []);
});

test('jobs-cli: an unknown verb or flag exits 2 with the usage', () => {
  const { run } = machine();
  for (const args of [['bogus'], [], ['acquire', '--nope', 'x'], ['acquire', '--pid', '12'], ['release', '--id', 'a']]) {
    const out = run(...args);
    assert.equal(out.status, 2, `${args.join(' ')}: ${out.stderr}`);
    assert.match(out.stderr, /usage: jobs-cli\.ts acquire/);
  }
});

