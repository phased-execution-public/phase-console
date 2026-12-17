/**
 * The seat of a session's own long job (steady-console phase 21, #477).
 *
 *   node viewer/server/jobs-cli.ts acquire --id <id> --pid <wrapperPid> --command <text> [--budget <n>]
 *   node viewer/server/jobs-cli.ts release --id <id> --pid <wrapperPid>
 *
 * `scripts/phase-job.sh` reaches the machine's heavy-job budget through this
 * one file and never re-implements the lock: it is the `MachineJobs` protocol
 * (`load-reading.ts`) with the WRAPPER's pid as the holder, so a seat lapses
 * with the job that took it. `acquire` writes a waiting marker under
 * `<stateHome>/fleet/jobs/.waiting/` and keeps it current while the job waits
 * (polled every `HEAVY_JOB_POLL_MS`, every `HEAVY_LOCK_RETRY_MS` after a busy
 * lock), asks the machine hold as a `heavy` start, and — seated — removes the
 * marker (the store does it under its lock), prints the id and exits 0. The
 * wrapper's pid dying while it waits exits 1; SIGTERM / SIGINT exit 143 / 130;
 * both remove the marker first. `release` removes the token and any marker of
 * that id, and exits 0 when there was none. An unknown verb or flag exits 2.
 *
 * Identity of the job comes from the session's environment: `PE_SLUG`,
 * `PE_PHASE` (a number, else none) and `PE_RUN_ID`; the console is `session`.
 * `--budget` is a TEST knob (the budget is otherwise `heavyJobBudget` of this
 * machine's cores, the console's own rule); `phase-job.sh` forwards the
 * environment variable `PE_JOB_BUDGET` as that flag. No HTTP route and no
 * journal event: the token and the marker are the record.
 */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';

import { heavyJobBudget } from '../shared/orchestration-model.js';
import { MachineJobs, type HeavyJobWaiter } from './load-reading.ts';
import { pidAlive } from './pid.ts';
import { HEAVY_JOB_POLL_MS, HEAVY_LOAD_WAIT_MAX_MS, HEAVY_LOCK_RETRY_MS } from './runner/scheduler.ts';

const USAGE = [
  'usage: jobs-cli.ts acquire --id <id> --pid <wrapperPid> --command <text> [--budget <n>]',
  '       jobs-cli.ts release --id <id> --pid <wrapperPid>',
].join('\n');

function fail(message: string): never {
  process.stderr.write(`jobs-cli: ${message}\n${USAGE}\n`);
  process.exit(2);
}

/** `--flag value` pairs; anything else is a usage error. */
function flags(argv: string[], allowed: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]!;
    if (!name.startsWith('--') || !allowed.includes(name.slice(2))) fail(`unknown flag ${name}`);
    const value = argv[i + 1];
    if (value === undefined) fail(`${name} needs a value`);
    out[name.slice(2)] = value;
  }
  return out;
}

function pidOf(text: string | undefined): number {
  const pid = Number(text);
  if (!Number.isInteger(pid) || pid <= 1) fail('--pid must be the wrapper process id');
  return pid;
}

/** This checkout's git common directory, resolved — what a gates hold compares; none outside a repository. */
function commonDir(): string[] {
  try {
    const out = execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out ? [realpathSync(resolve(out))] : [];
  } catch {
    return [];
  }
}

const sleep = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });

async function acquire(argv: string[]): Promise<void> {
  const opts = flags(argv, ['id', 'pid', 'command', 'budget']);
  const id = opts.id;
  if (!id) fail('--id is required');
  const pid = pidOf(opts.pid);
  const env = process.env;
  const budget = opts.budget !== undefined ? Number(opts.budget) : heavyJobBudget(availableParallelism());
  if (!Number.isFinite(budget)) fail('--budget must be a number');
  const phaseText = env.PE_PHASE;
  const phase = phaseText !== undefined && phaseText !== '' && Number.isInteger(Number(phaseText)) ? Number(phaseText) : null;
  const token = {
    id, instance: 'session', slug: env.PE_SLUG ?? '', phase, runId: env.PE_RUN_ID || undefined,
    purpose: 'session-job', command: opts.command ?? '',
  };
  const store = new MachineJobs(env, { pid });
  const repos = commonDir();
  const began = Date.now();
  const leave = (code: number): never => { store.dequeue(id); process.exit(code); };
  process.on('SIGTERM', () => leave(143));
  process.on('SIGINT', () => leave(130));

  for (;;) {
    if (!pidAlive(pid)) leave(1);
    let held = false;
    const waiter = (reason: 'budget' | 'hold'): HeavyJobWaiter => ({
      // A job the release gate's hold keeps would not take a seat now: marked held, so the
      // machine's line never counts it ahead of a job the hold spares (#434).
      ...token, since: began, urgent: false, loadHeld: reason === 'hold', reason,
    });
    let retry = HEAVY_JOB_POLL_MS;
    if (held) {
      store.enqueue(waiter('hold'));
    } else {
      const out = store.acquire(token, budget, { waiter: waiter('budget'), now: Date.now(), boundMs: HEAVY_LOAD_WAIT_MAX_MS });
      if (out.ok) { process.stdout.write(`${id}\n`); process.exit(0); }
      store.enqueue(waiter('budget'));
      if (out.locked) retry = HEAVY_LOCK_RETRY_MS;
    }
    await sleep(retry);
  }
}

function release(argv: string[]): void {
  const opts = flags(argv, ['id', 'pid']);
  if (!opts.id) fail('--id is required');
  const store = new MachineJobs(process.env, { pid: pidOf(opts.pid) });
  store.release(opts.id);
  store.dequeue(opts.id);
}

const [verb, ...rest] = process.argv.slice(2);
if (verb === 'acquire') await acquire(rest);
else if (verb === 'release') release(rest);
else fail(verb ? `unknown verb ${verb}` : 'a verb is required');
