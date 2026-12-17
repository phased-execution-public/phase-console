/**
 * A phase can wait on its OWN red §Verification lines going green — `verify:<slug>/<N>`
 * (control-tower phase 88, #129's 2026-09-25 11:55:44Z comment).
 *
 * P41 declared a wait on P43's handoff reading `complete`, and a private clone showed it needed
 * THREE siblings' reds cleared (P43's WIP, P50's ratchet, P57's bundle budget). A `phase:` ref on
 * P43 would have landed and re-boarded P41 into two remaining reds. What P41 was really waiting for
 * is its own §Verification passing, and only re-running it can say so.
 *
 * VW-1  the declaring phase's red lines are re-run when the branch head MOVES — never on an
 *       unchanged head — and the ref lands only when every one passes
 * VW-2  the red lines are the console's own verdict, else the session's red proofs — never the
 *       phase's whole §Verification (steady-console phase 18, #492); a verify: ref names the
 *       declaring phase itself
 * VW-3  (#442) a red line re-runs under its OWN limit — a plan `Verify timeout` of 60 minutes
 *       reaches the run as 3,600,000 ms through `verifyLookup`, 1,800,000 only for a line the plan
 *       is silent on and nobody measured — and a line its clock cut reads `pending`, `cut by its
 *       clock at 1h`, never "still red", and is not run again on that head
 * VW-4  (#492) each line is keyed on the head of the repository IT runs in: under `Verify in: .`
 *       a commit in the root alone re-runs nothing, a commit in `sub` re-runs that line and no
 *       other, and the ref lands when every red line has passed at its own repository's head
 * VW-5  (#492) with no console verdict and no red proof the declaration is `refused`, in words
 *       that say how to record the red line, the timer reads `unknown`, and no command runs
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { PhaseRecord, RunState } from '../server/runner/state.ts';
import { ServiceBase } from '../server/service-base.ts';
import { parsePlan } from '../server/parse/plan.ts';
import { VerifyWatch, redLinesOf, type VerifyLookup } from '../server/verify-watch.ts';
import { WatchScheduler } from '../server/watch-scheduler.ts';
import { parseWatchRef, WATCH_SCHEMES } from '../server/watch-refs.ts';

const REF = 'verify:demo/41';
const H0 = 'a'.repeat(40);
const H1 = 'b'.repeat(40);
const H2 = 'c'.repeat(40);

const redRecord = (): PhaseRecord => ({
  phase: 41, status: 'waiting',
  verification: {
    ok: false, reason: 'red', notRun: [],
    ran: [
      { command: 'npm run lint', ok: true, code: 0, ms: 5, output: '' },
      { command: 'npm test', ok: false, code: 1, ms: 9, output: 'not ok 3', tree: { repo: '.', branch: 'pe/demo', head: H0 } },
    ],
  },
} as unknown as PhaseRecord);

test('VW-1: the red lines re-run only when the branch head moves, and the ref lands only when they pass', async () => {
  assert.ok((WATCH_SCHEMES as readonly string[]).includes('verify'));
  const target = parseWatchRef(REF)!;
  assert.deepEqual(target, { kind: 'verify', slug: 'demo', phase: 41, ref: REF });

  let head = H0;
  let green = false;
  const ran: { command: string; cwd: string; head: string }[] = [];
  const watch = new VerifyWatch({
    lookup: () => ({ record: redRecord(), cwd: '/work/tree' }),
    head: async () => head,
    run: async (command, cwd) => { ran.push({ command, cwd, head }); return green ? { ok: true, detail: 'exit 0' } : { ok: false, detail: 'exit 1 — not ok 3' }; },
  });

  const first = await watch.probe(target);
  assert.equal(first.state, 'pending');
  assert.match(first.detail ?? '', /head .*moves/i, 'waiting for the head to move off the red one');
  assert.equal(ran.length, 0, 'an unchanged head runs nothing');

  head = H1;
  const kicked = await watch.probe(target);
  assert.equal(kicked.state, 'pending');
  assert.match(kicked.detail ?? '', /re-running 1 red line/);
  await watch.settled();
  assert.deepEqual(ran.map((r) => r.command), ['npm test'], 'only the red line, never the green one');
  assert.equal(ran[0].cwd, '/work/tree');
  const still = await watch.probe(target);
  assert.equal(still.state, 'pending');
  assert.match(still.detail ?? '', /still red at bbbbbbbb/);
  await watch.probe(target);
  await watch.settled();
  assert.equal(ran.length, 1, 'the same head is not re-run');

  head = H2; green = true;
  await watch.probe(target);
  await watch.settled();
  const landed = await watch.probe(target);
  assert.equal(landed.state, 'landed');
  assert.match(landed.detail ?? '', /npm test @ cccccccc/);
});

test('VW-2: the red lines — the console\'s verdict, else the session\'s red proofs, and never the whole §Verification', () => {
  const fromConsole = redLinesOf(redRecord());
  assert.deepEqual(fromConsole, { lines: [{ line: 'npm test', head: H0 }], from: 'console' });

  const proofs = new Map([
    ['npm test', { command: 'npm test', code: 1, tree: 'd'.repeat(40), head: H1, at: '2026-09-25T11:50:00Z' }],
    ['npm run lint', { command: 'npm run lint', code: 0, tree: 'd'.repeat(40), at: '2026-09-25T11:50:00Z' }],
  ]);
  const bare = { phase: 41, status: 'waiting' } as PhaseRecord;
  assert.deepEqual(redLinesOf(bare, proofs), { lines: [{ line: 'npm test', head: H1 }], from: 'session' });
  assert.deepEqual(redLinesOf(bare, new Map()), { lines: [], from: 'none' }, 'the plan\'s lines are not red lines (#492)');
  assert.deepEqual(redLinesOf(bare), { lines: [], from: 'none' });
});

test('VW-2: a verify: ref names the DECLARING phase — another phase\'s is refused, and the scheduler asks the verify oracle', async () => {
  const run = {
    id: 'r1', slug: 'demo', status: 'running',
    phases: {
      '41': {
        phase: 41, status: 'waiting',
        declared: { status: 'blocked', needs: 'external', watch: [REF, 'verify:demo/43'], at: '2026-09-27T09:59:00Z', parked: 'poll-park' },
      } as unknown as PhaseRecord,
    },
  } as unknown as RunState;
  const asked: string[] = [];
  const scheduler = new WatchScheduler({
    runs: () => [{ slug: 'demo', state: run }],
    verifyProbe: async (target) => { asked.push(target.ref); return { ref: target.ref, state: 'pending', detail: 'waiting for the branch head to move' }; },
    onLanded: () => 'deferred',
  });
  scheduler.open();
  await scheduler.tick();
  const rows = run.phases['41'].watchState!.refs;
  assert.equal(rows.find((r) => r.ref === REF)?.state, 'pending');
  assert.equal(rows.find((r) => r.ref === 'verify:demo/43')?.state, 'refused', 'another phase\'s red lines are not this phase\'s wait');
  assert.deepEqual(asked, [REF]);
  scheduler.close();
});

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

/** `ServiceBase.verifyLookup`, read through a console that holds one run of `demo` with phase 41 red. */
function lookupWith(planText: string, record: PhaseRecord): (slug: string, phase: number) => VerifyLookup | null {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-vw-')));
  TRASH.push(root);
  const plan = parsePlan(planText, 'demo', join(root, 'docs', 'plans', 'demo.md'));
  const state = { id: 'run-vw', slug: 'demo', root, status: 'waiting', phases: { 41: record } } as unknown as RunState;
  const console_ = {
    root: { ok: true, path: root },
    runners: new Map([['demo', { current: () => state }]]),
    store: { get: () => ({ plan }) },
    liveRunIds: () => new Set<string>(),
  };
  const lookup = (ServiceBase.prototype as unknown as { verifyLookup: (slug: string, phase: number) => VerifyLookup | null }).verifyLookup;
  return (slug, phase) => lookup.call(console_, slug, phase);
}

const PLAN = (budget: string, phase: string): string => `# demo

## Session budget
${budget}

## Phase graph
| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 41 | Forty-one | — | — | . | it works |

### Phase 41 — Forty-one
- **Goal:** it works
${phase}- **Verification:**
  - \`npm test\`
  - \`npm run lint\`
`;

test('VW-3 (#442): a red line runs under the plan\'s Verify timeout through verifyLookup — the default only where nobody spoke — and a cut is pending, not red, and not re-run on its head', async () => {
  const target = parseWatchRef(REF)! as Extract<ReturnType<typeof parseWatchRef>, { kind: 'verify' }>;
  // The plan says 60 minutes.
  const said = lookupWith(PLAN('**Verify timeout:** 60m', ''), redRecord());
  assert.equal(said('demo', 41)!.limitMs!('npm test'), 3_600_000);
  // The phase's own word outranks it.
  const own = lookupWith(PLAN('**Verify timeout:** 60m', '- **Verify timeout:** 90m\n'), redRecord());
  assert.equal(own('demo', 41)!.limitMs!('npm test'), 5_400_000);
  // The last pass's stored limit for the line outranks both.
  const stored = { ...redRecord(), verifyLimit: { ms: 1, source: 'history', commands: [{ command: 'npm test', ms: 4_000_000, source: 'history' }] } } as PhaseRecord;
  assert.equal(lookupWith(PLAN('**Verify timeout:** 60m', ''), stored)('demo', 41)!.limitMs!('npm test'), 4_000_000);
  // Silent and never measured: the watch's own default.
  assert.equal(lookupWith(PLAN('', ''), redRecord())('demo', 41)!.limitMs!('npm test'), 1_800_000);

  // The run receives it, and a cut is a cut.
  let head = H0;
  const limits: number[] = [];
  const watch = new VerifyWatch({
    lookup: (slug, phase) => said(slug, phase),
    head: async () => head,
    run: async (_command, _cwd, timeoutMs) => { limits.push(timeoutMs); return { ok: false, timedOut: true, limitMs: timeoutMs, detail: 'exit 143' }; },
  });
  await watch.probe(target);
  head = H1;
  await watch.probe(target);
  await watch.settled();
  assert.deepEqual(limits, [3_600_000], 'the plan\'s limit reached the run');
  const cut = await watch.probe(target);
  assert.equal(cut.state, 'pending');
  assert.match(cut.detail ?? '', /^cut by its clock at 1h/);
  assert.doesNotMatch(cut.detail ?? '', /still red/);
  await watch.probe(target);
  await watch.settled();
  assert.equal(limits.length, 1, 'not run again on that head');
});

test('VW-4 (#492): each line is keyed on its own repository\'s head — a root commit re-runs nothing, a commit in sub re-runs that line alone, and it lands at every line\'s own head', async () => {
  const target = parseWatchRef(REF)! as Extract<ReturnType<typeof parseWatchRef>, { kind: 'verify' }>;
  const tree = '/work/tree';
  const record = {
    phase: 41, status: 'waiting',
    verification: {
      ok: false, reason: 'red', notRun: [],
      ran: [
        { command: 'npm run lint', ok: true, code: 0, ms: 5, output: '' },
        { command: 'cd sub && npm test', ok: false, code: 1, ms: 9, output: 'not ok', tree: { repo: 'sub', branch: 'pe/demo', head: 'S0' } },
        { command: 'cd other && npm test', ok: false, code: 1, ms: 9, output: 'not ok', tree: { repo: 'other', branch: 'pe/demo', head: 'O0' } },
      ],
    },
  } as unknown as PhaseRecord;
  const heads: Record<string, string> = { [tree]: 'R0', [`${tree}/sub`]: 'S0', [`${tree}/other`]: 'O0' };
  const green = new Set<string>();
  const ran: string[] = [];
  const { lineDir } = await import('../server/runner/verify.ts');
  const watch = new VerifyWatch({
    lookup: () => ({ record, cwd: tree, dirOf: (command) => lineDir(command, tree).dir }),
    head: async (dir) => heads[dir] ?? null,
    run: async (command) => { ran.push(command); return green.has(command) ? { ok: true } : { ok: false, detail: 'exit 1' }; },
  });
  const ask = async () => { const answer = await watch.probe(target); await watch.settled(); return answer; };

  assert.equal((await ask()).state, 'pending');
  assert.deepEqual(ran, [], 'nothing moved, nothing runs');
  heads[tree] = 'R1';
  assert.equal((await ask()).state, 'pending');
  assert.deepEqual(ran, [], 'a commit in the root alone re-runs nothing');
  heads[`${tree}/sub`] = 'S1';
  green.add('cd sub && npm test');
  await ask();
  assert.deepEqual(ran, ['cd sub && npm test'], 'a commit in sub re-runs that line and no other');
  const half = await ask();
  assert.equal(half.state, 'pending', 'the other line is still red at its own head');
  assert.match(half.detail ?? '', /cd other && npm test/);
  heads[`${tree}/other`] = 'O1';
  green.add('cd other && npm test');
  await ask();
  assert.deepEqual(ran, ['cd sub && npm test', 'cd other && npm test']);
  const landed = await ask();
  assert.equal(landed.state, 'landed', 'every red line passed at its own repository\'s current head');
  assert.equal(ran.length, 2, 'and nothing ran twice');
});

test('VW-5 (#492): no console verdict and no red proof — refused at the declaration, unknown on the timer, and nothing runs', async () => {
  const bare = { phase: 41, status: 'running' } as PhaseRecord;
  const ran: string[] = [];
  const watch = new VerifyWatch({
    lookup: () => ({ record: bare, cwd: '/work/tree', planLines: ['npm test'] }),
    head: async () => H0,
    run: async (command) => { ran.push(command); return { ok: true }; },
  });
  const run = { id: 'r1', slug: 'demo', status: 'running', phases: { 41: bare } } as unknown as RunState;
  const scheduler = new WatchScheduler({
    runs: () => [{ slug: 'demo', state: run }],
    verifyProbe: (target) => watch.probe(target),
    verifyDeclared: (target) => watch.unrecorded(target),
    onLanded: () => 'deferred',
  });
  const declared = await scheduler.probeDeclared('demo', 41, [REF], { budgetMs: 5_000 });
  assert.equal(declared.refs[0]!.state, 'refused');
  assert.match(declared.refs[0]!.detail ?? '', /no red §Verification line of phase 41 is on record/);
  assert.match(declared.refs[0]!.detail ?? '', /phase-outcome\.sh demo 41 verified --command "<line>" --exit <code>/);
  const timer = await watch.probe(parseWatchRef(REF)! as Extract<ReturnType<typeof parseWatchRef>, { kind: 'verify' }>);
  assert.equal(timer.state, 'unknown');
  await watch.settled();
  assert.deepEqual(ran, [], 'no command runs');
});
