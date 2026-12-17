#!/usr/bin/env node
/**
 * stress-files — run named test files K copies at once for R rounds beside a
 * CPU load this script starts and stops itself (steady-console phase 44).
 *
 * Eight reds were met under machine load and recorded, never fixed: each phase
 * that met one re-ran the file alone, saw it green and called it a flake. A red
 * that only load reproduces is reproduced here, on purpose, so a fix can be
 * proved by the same stress on the head that turned the base red.
 *
 *   node viewer/scripts/stress-files.mjs [flags] <test file>...
 *
 *   --copies K     copies of the file started at once, each its own `node --test` (12)
 *   --rounds R     rounds per file (5); a file's verdict is its red copies of K × R
 *   --load N       busy-loop processes started beside the copies (the machine's cores)
 *   --minutes M    the most one file may take, its rounds together (10); a round still
 *                  running at the bound is cut, and its copies count as cut, not green
 *   --commit SHA   run the files in an export of this repository at SHA (`git archive`,
 *                  kept under --trees), its node_modules linked from this tree
 *                  when the lockfiles agree and installed when they do not
 *   --trees DIR    where --commit's exports are kept (the OS temp dir). A console whose
 *                  code sits under the temp dir never writes a heartbeat (`fromTempPrefix`
 *                  in `server/fleet.ts`), so a file that reads one runs from an export
 *                  kept anywhere else
 *   --tree DIR     run the files in another checkout of this repository
 *   --json FILE    write the rows (one per file) as JSON
 *
 * A file is named as the suite names it, relative to `viewer/` (`test/x.test.ts`);
 * a `viewer/` prefix is dropped. Each copy runs with the tree's own suite flags,
 * read from its `viewer/package.json` `test` script — the timeout, the force exit,
 * any preload and the suite ledger — so a base and a head are each stressed under
 * the flags they shipped with. A copy is red when it exits non-zero or its ledger
 * row shows fewer tests finished than enqueued (a file that stopped part way).
 *
 * Files run one at a time. The load starts before a file's first round and stops
 * after its last; every copy and every load process is its own process group and
 * the whole group is killed when it ends, on a cut and on this script's own exit,
 * so the script leaves no process behind.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VIEWER = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(VIEWER, '..');

function usage(message) {
  if (message) process.stderr.write(`stress-files: ${message}\n`);
  process.stderr.write(
    'usage: node viewer/scripts/stress-files.mjs [--copies K] [--rounds R] [--load N] [--minutes M] ' +
      '[--commit SHA [--trees DIR] | --tree DIR] [--json FILE] <test file>...\n',
  );
  process.exit(2);
}

function parseArgs(argv) {
  const opts = {
    copies: 12,
    rounds: 5,
    load: availableParallelism(),
    minutes: 10,
    commit: null,
    trees: join(tmpdir(), 'stress-files-trees'),
    tree: null,
    json: null,
    files: [],
  };
  const number = (flag, value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) usage(`${flag} wants a number, got ${value}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => (i + 1 < argv.length ? argv[++i] : usage(`${arg} wants a value`));
    if (arg === '--copies') opts.copies = Math.max(1, Math.floor(number(arg, value())));
    else if (arg === '--rounds') opts.rounds = Math.max(1, Math.floor(number(arg, value())));
    else if (arg === '--load') opts.load = Math.floor(number(arg, value()));
    else if (arg === '--minutes') opts.minutes = number(arg, value());
    else if (arg === '--commit') opts.commit = value();
    else if (arg === '--trees') opts.trees = resolve(value());
    else if (arg === '--tree') opts.tree = resolve(value());
    else if (arg === '--json') opts.json = resolve(value());
    else if (arg === '--help' || arg === '-h') usage();
    else if (arg.startsWith('--')) usage(`unknown flag ${arg}`);
    else opts.files.push(arg.replace(/^(\.\/)?viewer\//, ''));
  }
  if (!opts.files.length) usage('name at least one test file');
  if (opts.commit && opts.tree) usage('--commit and --tree name two trees; give one');
  return opts;
}

const git = (dir, ...args) =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** The tree to run in, and the commit it is: this checkout, another, or an export of a commit. */
function treeFor(opts) {
  if (opts.tree) {
    const dirty = git(opts.tree, 'status', '--porcelain').length > 0;
    return { dir: opts.tree, commit: git(opts.tree, 'rev-parse', 'HEAD'), dirty };
  }
  if (!opts.commit)
    return {
      dir: REPO,
      commit: git(REPO, 'rev-parse', 'HEAD'),
      dirty: git(REPO, 'status', '--porcelain').length > 0,
    };
  const commit = git(REPO, 'rev-parse', '--verify', `${opts.commit}^{commit}`);
  const dir = join(opts.trees, commit);
  if (!existsSync(join(dir, '.stress-ready'))) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    process.stdout.write(`stress-files: exporting ${commit.slice(0, 12)} to ${dir}\n`);
    execFileSync('sh', ['-c', 'git -C "$1" archive "$2" | tar -x -C "$3"', 'export', REPO, commit, dir], {
      stdio: 'inherit',
    });
    const lock = (root) => readFileSync(join(root, 'viewer', 'package-lock.json'), 'utf8');
    if (lock(REPO) === lock(dir) && existsSync(join(VIEWER, 'node_modules'))) {
      symlinkSync(join(VIEWER, 'node_modules'), join(dir, 'viewer', 'node_modules'), 'dir');
    } else {
      execFileSync('npm', ['--prefix', join(dir, 'viewer'), 'ci', '--no-audit', '--no-fund'], {
        stdio: 'inherit',
      });
    }
    writeFileSync(join(dir, '.stress-ready'), `${commit}\n`);
  }
  return { dir, commit, dirty: false };
}

/**
 * The suite's own `node --test` flags, from the tree's `test` script: every
 * `--flag[=value]` it passes, the file operands dropped and the ledger's
 * destination moved to one file per copy.
 */
function suiteFlags(viewerDir) {
  const script = JSON.parse(readFileSync(join(viewerDir, 'package.json'), 'utf8')).scripts?.test ?? '';
  const at = script.indexOf('node --test');
  if (at < 0) throw new Error(`${viewerDir}/package.json's test script runs no \`node --test\``);
  const tokens = script
    .slice(at)
    .match(/"[^"]*"|'[^']*'|\S+/g)
    .slice(1)
    .map((t) => t.replace(/^(["'])(.*)\1$/, '$2'));
  const flags = tokens.filter((t) => t.startsWith('--'));
  const ledger = flags.findIndex(
    (flag, i) => flag.startsWith('--test-reporter-destination=') && /suite-ledger/.test(flags[i - 1] ?? ''),
  );
  return { flags, ledger };
}

const live = new Set();

/** Kill a process group, the group's leader included; gone is fine. */
function killGroup(child) {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* gone */
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* gone */
  }
}

function cleanup() {
  for (const child of live) killGroup(child);
  live.clear();
}
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    cleanup();
    process.exit(130);
  });
}

/** Start `n` busy loops, each its own process group; stop() ends every one. */
function startLoad(n) {
  const spinners = [];
  for (let i = 0; i < n; i++) {
    const child = spawn(process.execPath, ['-e', 'for (;;) {}'], { detached: true, stdio: 'ignore' });
    live.add(child);
    spinners.push(child);
  }
  return () => {
    for (const child of spinners) {
      killGroup(child);
      live.delete(child);
    }
  };
}

/** Sample the 1-minute load average every two seconds until stopped. */
function sampleLoad() {
  const samples = [loadavg()[0]];
  const timer = setInterval(() => samples.push(loadavg()[0]), 2_000);
  return () => {
    clearInterval(timer);
    samples.push(loadavg()[0]);
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    return { start: round1(samples[0]), mean: round1(mean), max: round1(Math.max(...samples)) };
  };
}

const round1 = (n) => Math.round(n * 10) / 10;

/** The ledger row a copy wrote: enqueued and finished, or null when it wrote none. */
function ledgerRow(file) {
  try {
    const line = readFileSync(file, 'utf8').trim().split('\n').find(Boolean);
    if (!line) return null;
    const [, enqueued, finished] = line.split('\t');
    return { enqueued: Number(enqueued), finished: Number(finished) };
  } catch {
    return null;
  }
}

/** One copy: spawned in its own group, its output to a log, settled by exit or by the cut. */
function runCopy({ viewerDir, flags, ledgerAt, file, log, ledger, deadline }) {
  const args = [...flags];
  if (ledgerAt >= 0) args[ledgerAt] = `--test-reporter-destination=${ledger}`;
  return new Promise((resolveCopy) => {
    const out = createWriteStream(log);
    const child = spawn(process.execPath, [...args, file], {
      cwd: viewerDir,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    live.add(child);
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    let cut = false;
    const timer = setTimeout(
      () => {
        cut = true;
        killGroup(child);
      },
      Math.max(0, deadline - Date.now()),
    );
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      // Whatever the copy left running in its group (a console it spawned) goes with it.
      killGroup(child);
      live.delete(child);
      out.end(() => {
        const row = ledgerRow(ledger);
        const gap = Boolean(row && row.finished < row.enqueued);
        const red = !cut && (code !== 0 || signal !== null || !row || gap);
        resolveCopy({ cut, red, code, signal, row, log });
      });
    });
  });
}

/** One file under the stress: its rounds, its load, its verdict. */
async function stressFile(tree, opts, file, logsRoot) {
  const viewerDir = join(tree.dir, 'viewer');
  if (!existsSync(join(viewerDir, file))) throw new Error(`${file} is not in ${viewerDir}`);
  const { flags, ledger: ledgerAt } = suiteFlags(viewerDir);
  const logs = join(logsRoot, file.replace(/[^\w.-]+/g, '_'));
  rmSync(logs, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  const started = Date.now();
  const deadline = started + opts.minutes * 60_000;
  const stopLoad = startLoad(opts.load);
  const stopSampling = sampleLoad();
  const rounds = [];
  try {
    for (let r = 1; r <= opts.rounds && Date.now() < deadline; r++) {
      const copies = await Promise.all(
        Array.from({ length: opts.copies }, (_, c) =>
          runCopy({
            viewerDir,
            flags,
            ledgerAt,
            file,
            deadline,
            log: join(logs, `r${r}-c${c + 1}.log`),
            ledger: join(logs, `r${r}-c${c + 1}.ledger.tsv`),
          }),
        ),
      );
      const red = copies.filter((c) => c.red);
      const cut = copies.filter((c) => c.cut).length;
      rounds.push({ red: red.length, cut, logs: red.map((c) => c.log) });
      process.stdout.write(
        `  round ${r}: ${red.length}/${opts.copies} red${cut ? `, ${cut} cut at the bound` : ''} (load ${round1(loadavg()[0])})\n`,
      );
    }
  } finally {
    stopLoad();
  }
  const load = { ...stopSampling(), processes: opts.load, cores: availableParallelism() };
  const red = rounds.reduce((n, r) => n + r.red, 0);
  return {
    file,
    commit: tree.commit,
    dirty: tree.dirty,
    copies: opts.copies,
    rounds: opts.rounds,
    roundsRun: rounds.length,
    runs: rounds.length * opts.copies,
    red,
    redRounds: rounds.filter((r) => r.red > 0).length,
    cut: rounds.reduce((n, r) => n + r.cut, 0),
    load,
    seconds: Math.round((Date.now() - started) / 1000),
    redLogs: rounds.flatMap((r) => r.logs).slice(0, 5),
    flags: flags.filter((f) => !f.startsWith('--test-reporter')),
  };
}

const opts = parseArgs(process.argv.slice(2));
const tree = treeFor(opts);
const logsRoot = join(
  tmpdir(),
  'stress-files-logs',
  `${tree.commit.slice(0, 12)}${tree.dirty ? '-dirty' : ''}`,
);
const rows = [];
for (const file of opts.files) {
  process.stdout.write(
    `stress-files: ${file} @ ${tree.commit.slice(0, 12)}${tree.dirty ? ' (uncommitted changes)' : ''} — ` +
      `${opts.copies} copies × ${opts.rounds} rounds beside ${opts.load} busy processes, at most ${opts.minutes} min\n`,
  );
  const row = await stressFile(tree, opts, file, logsRoot);
  rows.push(row);
  process.stdout.write(
    `  ${row.file}: red ${row.red}/${row.runs} copies in ${row.redRounds}/${row.roundsRun} rounds` +
      `${row.cut ? `, ${row.cut} cut` : ''} · load 1m ${row.load.start} → mean ${row.load.mean}, max ${row.load.max} on ${row.load.cores} cores` +
      ` · ${row.seconds} s${row.redLogs.length ? ` · first red: ${row.redLogs[0]}` : ''}\n`,
  );
}
if (opts.json) {
  mkdirSync(dirname(opts.json), { recursive: true });
  writeFileSync(
    opts.json,
    `${JSON.stringify({ at: new Date().toISOString(), commit: tree.commit, files: rows }, null, 2)}\n`,
  );
}
cleanup();
process.exit(rows.some((row) => row.red > 0 || row.cut > 0) ? 1 : 0);
