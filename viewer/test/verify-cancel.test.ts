/**
 * *Cancel this verification* (steady-console phase 18, #476).
 *
 * A verdict's §Verification command that runs long had one door on its item —
 * Stop phase — and the runner refused it for a `verifying` phase ("its session
 * already ended, so there is nothing to stop"). So a person watching a suite
 * that would never finish could only wait out its clock. The stop of a phase
 * whose verdict's pass runs now cancels the pass: the command is ended through
 * the ladder, and the phase parks `verify-cancelled` — not red, not charged,
 * nothing ledgered — and Re-check runs the §Verification again.
 *
 * VC-1  the stop of a `verifying` phase answers ok, ends the command (a real
 *       `sleep`) through the ladder, journals `phase.verify-cancelled {by,
 *       command, pid, elapsedMs, limitMs}`, appends no ledger row for the cut
 *       command, parks phase and run `verify-cancelled` with nothing charged,
 *       and a Re-check runs the verification again — to `done`
 * VC-2  `Service.stopRun` (the route's one call) answers the run for that stop,
 *       and refuses a phase `awaiting-verification` naming its sign-off item —
 *       the 409 the route gives every refusal
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import type { VerifyOptions } from '../server/runner/verify.ts';
import type { VerifySummary } from '../server/runner/state.ts';
import { journalFile } from '../server/runner/run-paths.ts';
import { readLedger, verificationsFile } from '../server/runner/verify-ledger.ts';
import { Service } from '../server/service.ts';

const TRASH: string[] = [];
const PIDS: number[] = [];
process.on('exit', () => {
  for (const pid of PIDS) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const dir of TRASH) rmSync(dir, { recursive: true, force: true });
});

/** A plan of one phase, 56, whose session writes the handoff the board reads done. */
function plan(): { root: string; scripts: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-vc-')));
  TRASH.push(root);
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n.done\n');
  writeFileSync(join(scripts, 'phase-graph.sh'), `#!/bin/bash
case "$2" in
  --memory-block) if [ -f "${root}/.done" ]; then echo "done: 56"; echo "ready: "; else echo "done: "; echo "ready: 56"; fi
    echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scripts, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scripts, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: root });
  return { root, scripts };
}

const spawnDone = (root: string) => async () => {
  writeFileSync(join(root, '.done'), '');
  return { signal: { subtype: 'success' as const, code: 0, text: 'done' }, sessionId: 'sid-56', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] };
};

async function until(probe: () => boolean, ms: number, what: string): Promise<void> {
  const giveUp = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > giveUp) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

test('VC-1 (#476): a stop of a verifying phase cancels the pass — the command ended, parked verify-cancelled, nothing charged or ledgered, and Re-check runs it again', { timeout: 60_000 }, async () => {
  const { root, scripts } = plan();
  let lines = ['sleep 300'];
  const runner = new Runner({
    scriptsDir: scripts,
    spawn: spawnDone(root),
    verificationText: () => lines.map((line) => `- \`${line}\``).join('\n'),
  } as never);
  const state = await runner.start({ slug: 'demo', root, autonomy: 'keep-going' } as never);

  // The pass is running the command, and its entry names the command's pid.
  await until(() => typeof runner.current()?.verifying?.['56']?.pid === 'number', 20_000, 'the command\'s process');
  const entry = runner.current()!.verifying!['56']!;
  const pid = entry.pid!;
  PIDS.push(pid);
  assert.notEqual(pid, process.pid, 'the entry\'s pid is the command\'s, not the console\'s');
  assert.equal(entry.consolePid, process.pid);
  assert.ok(alive(pid), 'the command runs');
  assert.equal(state.phases['56'].status, 'verifying');

  assert.deepEqual(runner.stopPhase(56, 'tester'), { ok: true }, 'the stop is answered, not refused');
  await runner.wait();

  const after = runner.current()!;
  const record = after.phases['56'];
  await until(() => !alive(pid), 5_000, 'the command to be gone');
  assert.equal(record.status, 'parked', record.note ?? '');
  assert.equal(after.status, 'parked', 'the run parks with it');
  assert.equal(after.halt?.kind, 'verify-cancelled');
  assert.equal(after.halt?.phase, 56);
  assert.match(record.note ?? '', /§Verification cancelled by tester: `sleep 300` was ended after .* — not a red, and not charged\. Re-check runs/);
  assert.equal(record.reverify?.cause, 'verify-cancelled', 'the proof is owed — reconcile never closes it on the board\'s word');
  assert.equal(after.consecutiveFailures ?? 0, 0, 'no failure charged');
  assert.equal(record.verification, undefined, 'the cut pass wrote no verdict');
  assert.equal(after.verifying, undefined, 'the lane entry is gone');

  const journal = readFileSync(journalFile(root, 'demo', after.id), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const cancelled = journal.filter((line) => line.event === 'phase.verify-cancelled');
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].data.by, 'tester');
  assert.equal(cancelled[0].data.command, 'sleep 300');
  assert.equal(cancelled[0].data.pid, pid);
  assert.equal(typeof cancelled[0].data.elapsedMs, 'number');
  assert.equal(typeof cancelled[0].data.limitMs, 'number');
  assert.equal(journal.filter((line) => line.event === 'phase.verify').length, 0, 'no verdict line');
  const file = verificationsFile(root, 'demo');
  const rows = existsSync(file) ? readLedger(file, 'demo') : [];
  assert.equal(rows.filter((row) => row.command === 'sleep 300').length, 0, 'no ledger row for the cut command');

  // Re-check runs the §Verification again — here, a line that passes.
  lines = ['true'];
  await runner.recover({ slug: 'demo', root, runId: after.id, phase: 56, mode: 'recheck', by: 'tester' } as never);
  await runner.wait();
  const rechecked = runner.current()!;
  assert.equal(rechecked.phases['56'].status, 'done', rechecked.phases['56'].note ?? '');
  assert.equal(rechecked.phases['56'].verification?.ok, true);
  assert.equal(rechecked.phases['56'].reverify, undefined, 'the owed proof is spent');
});

test('VC-2 (#476): Service.stopRun answers the run for a verdict\'s pass, and refuses awaiting-verification naming its sign-off item', { timeout: 30_000 }, async () => {
  const { root, scripts } = plan();
  let release: () => void = () => {};
  const runner = new Runner({
    scriptsDir: scripts,
    spawn: spawnDone(root),
    verify: async (_text: string, opts: VerifyOptions): Promise<VerifySummary> => {
      opts.onStart?.('pnpm verify:local', 0, 1);
      opts.onChild?.(4242, 'pnpm verify:local', 'verify');
      await new Promise<void>((resolve) => {
        release = resolve;
        opts.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      return { ok: false, reason: 'stopped', notRun: [], ran: [{ command: 'pnpm verify:local', ok: false, code: 143, ms: 5, output: '' }] };
    },
    verificationText: () => '- `pnpm verify:local`',
  } as never);
  await runner.start({ slug: 'demo', root, autonomy: 'keep-going' } as never);
  await until(() => runner.current()?.verifying?.['56']?.pid === 4242, 10_000, 'the verdict\'s pass');

  const service = { liveRunner: () => runner } as unknown as Service;
  const stopRun = Service.prototype.stopRun;

  // A card asks a person: nothing runs, so the stop is refused — by name.
  const record = runner.current()!.phases['56'];
  record.status = 'awaiting-verification';
  await assert.rejects(
    stopRun.call(service, 'demo', 56),
    /phase 56 is waiting on a person, not running a command — answer its sign-off item on Your turn/,
  );
  record.status = 'verifying';

  // The verdict's pass: answered with the run, and the pass is cancelled.
  const answered = await stopRun.call(service, 'demo', 56);
  assert.equal(answered?.id, runner.current()!.id);
  release();
  await runner.wait();
  assert.equal(runner.current()!.halt?.kind, 'verify-cancelled');
  assert.equal(runner.current()!.phases['56'].status, 'parked');
});
