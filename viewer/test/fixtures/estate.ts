/**
 * A console's whole estate, generated (steady-console phase 6).
 *
 * The event loop's cost is a function of what a console has accumulated, and
 * a test root with two plans and one run cannot show it: the reads that copy
 * and the builds that repeat are free on an empty disk. This builds the shape
 * the hub's console had on 2026-12-06 — two hundred plans, most of them
 * closed; a hundred and sixty-five run files from 50 KB to 900 KB; a hundred
 * and twelve issue ledgers; a human-steps ledger of 660 KB — so a test can
 * count what one event costs on it.
 *
 * Everything is deterministic (a seeded generator decides every size), and
 * the stub engine counts its calls in a file, so "no engine call for a plan
 * whose revision did not move" is a number a test reads.
 *
 * The caller imports `./state-sandbox.ts` FIRST: this module writes through the
 * runner's own state module, under the console's state directory.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { INSTANCE_STATE_DIR } from '../../server/config.ts';
import { HUMAN_STEP_LINE_VERSION, HUMAN_STEPS_FILE, HumanStepLedger, sanitiseStep } from '../../server/human-steps.ts';
import { appendRuling, rulingsFile } from '../../server/runner/rulings.ts';
import { runDir } from '../../server/runner/run-paths.ts';
import { flushRunSaves, listRuns, newRun, phaseRecord, saveRun, type RunState } from '../../server/runner/state.ts';
import { HANDLED_FILE, HandledLedger } from '../../server/turn/handled.ts';
import { put } from './repo.ts';

export type EstateOptions = {
  /** Where — created if missing. Default: a fresh temp directory. */
  root?: string;
  /** How many plans, and how many of them are closed (`status: complete`). Default 200 and 180. */
  plans?: number;
  closed?: number;
  /** Phases per plan — the low and high bound. Default 6 and 18. */
  phases?: [number, number];
  /** The stored runs by what they ended as. Default 150 finished, 10 stopped and unresolved, 5 waiting on a clock. */
  runs?: { finished?: number; stopped?: number; waiting?: number };
  /** A run file's size, low and high, in bytes. Default 50 KB and 900 KB. */
  runBytes?: [number, number];
  /** How many plans carry an issue ledger. Default 112. */
  issueLedgers?: number;
  /** How many plans carry a rulings ledger, and how many a mailbox. Default 60 and 40. */
  rulingLedgers?: number;
  mailboxes?: number;
  /** The human-steps ledger's size in bytes, and how many of its steps stay open. Default 660 KB and 6. */
  humanStepsBytes?: number;
  openSteps?: number;
  /** The handled ledger's rows. Default 400. */
  handledRows?: number;
  /** The generator's seed. */
  seed?: number;
};

export type EstateRun = { slug: string; id: string; status: string; bytes: number };

export type Estate = {
  root: string;
  /** The stub engine's directory — `scriptsDir` for a `Service`. */
  scriptsDir: string;
  slugs: string[];
  open: string[];
  closed: string[];
  runs: EstateRun[];
  humanStepsFile: string;
  handledFile: string;
  /** Every engine call so far, one argv per line (`<script> <args…>`). */
  engineCalls(): string[];
  /** Forget the calls counted so far. */
  resetEngineCalls(): void;
  cleanup(): void;
};

/** mulberry32 — small, seeded, good enough to spread sizes. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (rand: () => number, lo: number, hi: number): number => Math.floor(lo + rand() * (hi - lo + 1));

function planText(slug: string, phases: number, closed: boolean): string {
  const rows = Array.from({ length: phases }, (_, i) => {
    const n = i + 1;
    return `| ${n} | step ${n} | ${n === 1 ? '—' : String(n - 1)} | — | app | it works |`;
  }).join('\n');
  const details = Array.from({ length: phases }, (_, i) =>
    `### Phase ${i + 1} — step ${i + 1}\n- **Size:** S\n- **Verification:** \`true\`\n`).join('\n');
  return `---
slug: ${slug}
created: 2026-10-01
status: ${closed ? 'complete' : 'active'}
phases: ${phases}
handoffs: docs/handoffs/${slug}/
memory: project_${slug}
---

# ${slug}

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
${rows}

## Phases

${details}`;
}

/**
 * The stub engine. Every call appends its argv to `calls.log`; the board read
 * (`--memory-block`) answers every phase done for a closed plan and the first
 * half done for an open one, from `boards/<slug>`; the rest answer the way an
 * idle plan does. Bash 3.2 only.
 */
function stubEngine(dir: string): void {
  put(join(dir, 'phase-graph.sh'), `#!/bin/bash
here="$(cd "$(dirname "$0")" && pwd)"
printf '%s\\n' "phase-graph.sh $*" >> "$here/calls.log"
slug="$1"; shift
case "$1" in
  --memory-block)
    if [ -f "$here/boards/$slug" ]; then cat "$here/boards/$slug"; else
      printf 'done: \\nin-progress: \\nstuck: \\nready: \\nwaiting: \\n'; fi ;;
  --gate-status) echo "clear (no gate)" ;;
  --qa-mode) echo "off" ;;
  --repos) echo "app" ;;
  "") if [ -f "$here/boards/$slug" ]; then sed 's/^/  /' "$here/boards/$slug"; fi ;;
  *) : ;;
esac
exit 0
`, 0o755);
  put(join(dir, 'validate.sh'), `#!/bin/bash
here="$(cd "$(dirname "$0")" && pwd)"
printf '%s\\n' "validate.sh $*" >> "$here/calls.log"
echo "OK"
exit 0
`, 0o755);
  for (const name of ['phase-lock.sh', 'next-phase-prompt.sh']) {
    put(join(dir, name), `#!/bin/bash
here="$(cd "$(dirname "$0")" && pwd)"
printf '%s\\n' "${name} $*" >> "$here/calls.log"
exit 0
`, 0o755);
  }
}

function boardLines(phases: number, done: number): string {
  // Comma-separated, as `--memory-block` prints them (`readMemoryBlock` reads `done: 1,2,3`).
  const list = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i).join(',');
  return `done: ${list(1, done)}\nin-progress: \nstuck: \nready: ${done < phases ? done + 1 : ''}\nwaiting: ${list(done + 2, phases)}\n`;
}

/**
 * One stored run, `target` bytes long give or take a line: every phase done (or the
 * first half, for a run that stopped), each phase's verification output the
 * padding — the field a real run file is fat with.
 */
function writeRun(root: string, slug: string, phases: number, status: 'finished' | 'stopped' | 'waiting',
  target: number, createdAt: string, rand: () => number): EstateRun {
  const state = newRun({ slug, root });
  state.createdAt = createdAt;
  const done = status === 'finished' ? phases : Math.max(1, Math.floor(phases / 2));
  const per = Math.max(200, Math.floor(target / phases) - 400);
  const created = Date.parse(createdAt);
  for (let n = 1; n <= phases; n++) {
    const rec = phaseRecord(state, n);
    if (n > done) continue;
    const startedAt = new Date(created + n * 3_600_000).toISOString();
    rec.status = 'done';
    rec.attempts = 1;
    rec.costUsd = Math.round(rand() * 400) / 100;
    rec.startedAt = startedAt;
    rec.endedAt = new Date(Date.parse(startedAt) + 1_800_000).toISOString();
    // Many small objects, not one long string: a real run file is ~58 bytes a
    // node (the hub's largest, 3.2 MB, held 55,578), and what a parse or a
    // clone costs is its node count — one fat string per phase would make the
    // estate's run files ten times cheaper to copy than the ones it stands for.
    const ran = Array.from({ length: Math.max(1, Math.ceil(per / 260)) }, (_, k) => ({
      command: `npm test -- --shard=${k}`, ok: true, code: 0, ms: 1_000 + k,
      output: `ok ${k} - the suite passed on ${slug} phase ${n}; ${k * 7} assertions, 0 failed\n# pass ${k}\n# fail 0`,
    }));
    rec.verification = { ok: true, reason: 'every command passed', ran, notRun: [] };
  }
  if (status === 'finished') {
    state.status = 'finished';
    state.finishedReason = 'every phase is done';
  } else if (status === 'stopped') {
    state.status = 'halted';
    state.stoppedBy = 'operator';
    state.halt = { at: new Date(created + 86_400_000).toISOString(), reason: 'stopped by the operator', kind: 'operator-stop' } as RunState['halt'];
  } else {
    // What a console restart leaves of a run asleep on a clock: `waiting`
    // with its clock, which the first read settles to `paused` on that clock.
    state.status = 'waiting';
    state.waitUntil = new Date(Date.now() + 3 * 3_600_000).toISOString();
    (state as { waitReason?: string }).waitReason = 'external';
  }
  saveRun(state);
  return { slug, id: state.id, status: state.status, bytes: statSync(join(runDir(root, slug), `run-${state.id}.json`)).size };
}

/** A human-steps ledger of about `target` bytes, `open` of its steps still open. */
function writeHumanSteps(file: string, target: number, open: number, slugs: readonly string[]): void {
  mkdirSync(join(file, '..'), { recursive: true });
  let clock = Date.parse('2026-11-01T00:00:00Z');
  const ledger = new HumanStepLedger(file, () => new Date(clock));
  const clean = sanitiseStep({
    kind: 'browser-login', title: 'Sign the gh CLI in to the acme org', open_command: 'gh auth login',
    proof: 'cmd:"gh auth status"', lines: ['Open a terminal on the console machine.', 'Run the command, then finish in the browser.'],
  }, 'session')!.step;
  const declared: string[] = [];
  for (let i = 0; existsSync(file) ? statSync(file).size < target : true; i++) {
    clock += 60_000;
    const step = ledger.declare({ slug: slugs[i % slugs.length]!, phase: (i % 9) + 1, birth: 'session', clean: { ...clean, title: `${clean.title} (${i})` } });
    declared.push(step.id);
    // Settled the way most are: notified, then proven.
    for (const state of ['notified', 'proven'] as const) {
      clock += 30_000;
      appendFileSync(file, `${JSON.stringify({ v: HUMAN_STEP_LINE_VERSION, id: step.id, state, at: new Date(clock).toISOString(), by: 'console' })}\n`);
    }
  }
  // …and the newest `open` stay open: declared, never moved.
  for (let i = 0; i < open; i++) {
    clock += 60_000;
    ledger.declare({ slug: slugs[i % slugs.length]!, phase: 1, birth: 'session', clean: { ...clean, title: `${clean.title} (open ${i})` } });
  }
}

/** An issue ledger: `drafts` drafts, every one filed but the last. Raw lines, the bash writer's shape. */
function writeIssueLedger(file: string, slug: string, drafts: number, at: number): void {
  const lines: string[] = [];
  for (let i = 0; i < drafts; i++) {
    const id = `${slug.slice(0, 6)}${String(i).padStart(6, '0')}`;
    const writtenAt = new Date(at + i * 60_000).toISOString();
    lines.push(JSON.stringify({
      version: 1, type: 'issue', id, slug, phase: (i % 5) + 1, action: 'file', repo: 'acme/app',
      title: `The board read times out on ${slug} (${i})`, where: 'viewer/server/engine.ts:427',
      evidence: 'engine.board-timeout 30 s at load 28 — the pool was full', why_unrelated: 'not this phase',
      fix: 'Give the page reads their own class.', labels: ['bug'], written_at: writtenAt,
    }));
    if (i < drafts - 1) {
      lines.push(JSON.stringify({ version: 1, type: 'state', id, state: 'filed', at: writtenAt, by: 'console', number: 1000 + i, url: `https://github.com/acme/app/issues/${1000 + i}` }));
    }
  }
  put(file, `${lines.join('\n')}\n`);
}

/** A mailbox: `count` notes between two sessions, every one delivered. Raw lines. */
function writeMailbox(file: string, slug: string, count: number, at: number): void {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = `m${slug.slice(0, 5)}${String(i).padStart(6, '0')}`;
    const writtenAt = new Date(at + i * 60_000).toISOString();
    lines.push(JSON.stringify({
      version: 1, type: 'message', id, slug, phase: 1, kind: 'note', from: `${slug}/1`, to: `${slug}/2`,
      deliver: 'next-turn', priority: 'normal', text: `the lock file moved under phase 2 (${i})`, written_at: writtenAt,
    }));
    lines.push(JSON.stringify({ version: 1, type: 'delivery', id, at: writtenAt, outcome: 'delivered' }));
  }
  put(file, `${lines.join('\n')}\n`);
}

export function buildEstate(opts: EstateOptions = {}): Estate {
  const rand = prng(opts.seed ?? 20261206);
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'pc-estate-'));
  const scriptsDir = mkdtempSync(join(tmpdir(), 'pc-estate-engine-'));
  stubEngine(scriptsDir);
  mkdirSync(join(scriptsDir, 'boards'), { recursive: true });

  const plans = opts.plans ?? 200;
  const closedCount = Math.min(plans, opts.closed ?? 180);
  const [phaseLo, phaseHi] = opts.phases ?? [6, 18];
  const slugs: string[] = [];
  const closed: string[] = [];
  const open: string[] = [];
  const phaseCount = new Map<string, number>();
  for (let i = 0; i < plans; i++) {
    const isClosed = i < closedCount;
    const slug = `${isClosed ? 'closed' : 'open'}-${String(i).padStart(3, '0')}`;
    const phases = between(rand, phaseLo, phaseHi);
    phaseCount.set(slug, phases);
    slugs.push(slug);
    (isClosed ? closed : open).push(slug);
    put(join(root, 'docs', 'plans', `${slug}.md`), planText(slug, phases, isClosed));
    mkdirSync(join(root, 'docs', 'handoffs', slug), { recursive: true });
    writeFileSync(join(scriptsDir, 'boards', slug), boardLines(phases, isClosed ? phases : Math.floor(phases / 2)));
  }

  // The runs. Finished ones over the closed plans first (a closed plan has one
  // or two), then the open ones; the stopped and the waiting ones on open plans.
  const [lo, hi] = opts.runBytes ?? [50_000, 900_000];
  const runs: EstateRun[] = [];
  const base = Date.parse('2026-10-02T00:00:00Z');
  let day = 0;
  const finished = opts.runs?.finished ?? 150;
  const stopped = opts.runs?.stopped ?? 10;
  const waiting = opts.runs?.waiting ?? 5;
  const finishedOn = [...closed, ...open];
  for (let i = 0; i < finished; i++) {
    const slug = finishedOn[i % finishedOn.length]!;
    runs.push(writeRun(root, slug, phaseCount.get(slug)!, 'finished', between(rand, lo, hi), new Date(base + (day++) * 3_600_000).toISOString(), rand));
  }
  for (let i = 0; i < stopped + waiting; i++) {
    const slug = open[i % Math.max(1, open.length)]!;
    runs.push(writeRun(root, slug, phaseCount.get(slug)!, i < stopped ? 'stopped' : 'waiting',
      between(rand, lo, hi), new Date(base + (day++) * 3_600_000).toISOString(), rand));
  }
  // A restarted console's first reads settle the waiting runs onto their
  // clocks and write that; done here, so the estate is at rest before a test.
  for (const slug of new Set(runs.filter((r) => r.status === 'waiting').map((r) => r.slug))) listRuns(root, slug, null);
  flushRunSaves();
  for (const run of runs) {
    try { run.status = (JSON.parse(readFileSync(join(runDir(root, run.slug), `run-${run.id}.json`), 'utf8')) as RunState).status; }
    catch { /* a run file the settle could not reach keeps its written word */ }
  }

  // The ledgers.
  const at = Date.parse('2026-11-01T00:00:00Z');
  const ledgerOn = [...open, ...closed];
  for (let i = 0; i < Math.min(opts.issueLedgers ?? 112, ledgerOn.length); i++) {
    const slug = ledgerOn[i]!;
    writeIssueLedger(join(runDir(root, slug), 'issues.ndjson'), slug, between(rand, 2, 12), at + i * 3_600_000);
  }
  for (let i = 0; i < Math.min(opts.rulingLedgers ?? 60, ledgerOn.length); i++) {
    const slug = ledgerOn[i]!;
    const file = rulingsFile(root, slug);
    for (let r = 0; r < between(rand, 2, 10); r++) {
      appendRuling(file, {
        slug, phase: (r % 5) + 1, kind: 'ambiguity', what: `read the exit criterion one way (${r})`, why: 'the plan admitted two readings',
        by: 'session', at: new Date(at + i * 3_600_000 + r * 60_000).toISOString(),
      });
    }
  }
  for (let i = 0; i < Math.min(opts.mailboxes ?? 40, ledgerOn.length); i++) {
    const slug = ledgerOn[i]!;
    writeMailbox(join(runDir(root, slug), 'messages.ndjson'), slug, between(rand, 2, 8), at + i * 3_600_000);
  }
  const humanStepsFile = join(INSTANCE_STATE_DIR, HUMAN_STEPS_FILE);
  rmSync(humanStepsFile, { force: true });
  rmSync(`${humanStepsFile}.1`, { force: true });
  writeHumanSteps(humanStepsFile, opts.humanStepsBytes ?? 660_000, opts.openSteps ?? 6, open.length ? open : slugs);
  const handledFile = join(INSTANCE_STATE_DIR, HANDLED_FILE);
  rmSync(handledFile, { force: true });
  let handledClock = at;
  const handled = new HandledLedger(handledFile, () => new Date(handledClock));
  for (let i = 0; i < (opts.handledRows ?? 400); i++) {
    handledClock += 300_000;
    handled.record({ source: 'ladder', what: `the ladder retried phase ${(i % 9) + 1} after a rate limit`, slug: slugs[i % slugs.length], phase: (i % 9) + 1 });
  }

  const callsLog = join(scriptsDir, 'calls.log');
  return {
    root, scriptsDir, slugs, open, closed, runs, humanStepsFile, handledFile,
    engineCalls: () => (existsSync(callsLog) ? readFileSync(callsLog, 'utf8').split('\n').filter(Boolean) : []),
    resetEngineCalls: () => rmSync(callsLog, { force: true }),
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
      rmSync(scriptsDir, { recursive: true, force: true });
    },
  };
}
