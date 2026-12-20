/**
 * Compaction options per run, per plan and per phase (console-token-usage C1,
 * findings.md A1).
 *
 * Since CLI 2.1.334 a native-1M model's own auto-compact window is 400K, so a
 * session the console left to the CLI compacted at ≈ 368K, and the console's
 * 0.6 × notice and 0.8 × checkpoint — judged against a 1M window — never
 * fired: the `console` arm CLEARED `CLAUDE_CODE_AUTO_COMPACT_WINDOW` and so
 * broke its own contract. Four arms now, and one resolver the spawn and the
 * lane's context stages both ask:
 *
 *   CO-1 the size grammar — a token count, `<n>k`, `<n>m`, inside the CLI's floor and 1M;
 *   CO-2 the spec grammar — `native [<size>]`, `auto`, `console`, `alternate`, a bare size;
 *   CO-3 precedence, most specific first — the run's per-phase option, the plan's
 *        bullet, the plan's line, the run's word, then `native` at 350,000;
 *   CO-4 an invalid spec is silence, a size alone is `native`, and a level that
 *        names no size takes the one the levels under it name;
 *   CO-5 the window per arm — `native` capped at the model's, `console` the
 *        model's own, `auto` cleared — and the one variable `compactionEnv` sets;
 *   CO-6 the plan's bullet and line as the parser reads them, and as the
 *        service hands them to the runner;
 *   CO-7 every phase spawn carries the resolved window and journals
 *        `phase.compaction-arm {arm, mode, window, source}`;
 *   CO-8 the lane's context stages judge the phase's own arm, at the window it compacts at;
 *   CO-9 the compaction hooks ride every run's settings: any phase may compact;
 *   CO-10 `auto` is the CLI's OWN window, by flag (console-token-followups
 *        item 6): a cleared variable alone left whatever a settings file
 *        saved to decide, and `/autocompact` or `/config` in any session on
 *        the same config dir saves one there — `--autocompact auto` beats
 *        every settings scope; a CLI known to be older than the flag gets none.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AUTOCOMPACT_CLI_FLOOR, COMPACTION_MODES, COMPACTION_WINDOW_MAX, COMPACTION_WINDOW_MIN, DEFAULT_COMPACTION, DEFAULT_COMPACTION_WINDOW,
  compactionSizeOf, compactionSpecOf, resolveCompaction,
} from '../shared/run-settings.js';
import { compactionEnv, compactionFlag } from '../server/runner/errors.ts';
import { parsePlan } from '../server/parse/plan.ts';
import { driveOnce } from './phase-spawn-env.ts';

process.env.PHASE_CONSOLE_LOG = '';
// The suite may itself be running under an autopilot, whose exported identity
// would otherwise reach the runner under test.
for (const key of ['PE_WORKTREE', 'PE_BRANCH', 'PE_SCOPE', 'PE_OWNER', 'PE_SESSION_ID']) {
  delete process.env[key];
}

const { SKILL_DIR } = await import('../server/config.ts');
const { Runner } = await import('../server/runner/runner.ts');
const { Service } = await import('../server/service.ts');

const OPUS_1M = 'claude-opus-5-5[1m]';

/* ------------------------------------------------------------------ *
 * CO-1, CO-2 — the grammar a plan writes
 * ------------------------------------------------------------------ */

test('CO-1: the size grammar — a token count, <n>k or <n>m in any case, inside the CLI floor and 1M', () => {
  assert.equal(COMPACTION_WINDOW_MIN, 100_000, "the CLI's own floor");
  assert.equal(COMPACTION_WINDOW_MAX, 1_000_000);
  assert.equal(DEFAULT_COMPACTION_WINDOW, 350_000, 'the measured optimum (findings.md A1)');
  for (const [text, tokens] of [
    ['350000', 350_000], ['350k', 350_000], ['350K', 350_000], ['1m', 1_000_000], ['1M', 1_000_000],
    ['100k', 100_000], ['100000', 100_000], ['1000k', 1_000_000],
  ] as const) {
    assert.equal(compactionSizeOf(text), tokens, text);
  }
  assert.equal(compactionSizeOf(400_000), 400_000, 'a number from a door reads the same');
  for (const text of ['99999', '50k', '1001k', '2m', '1.5m', '350,000', '350_000', 'k', '', '-350k', '350kb', 'm1']) {
    assert.equal(compactionSizeOf(text), undefined, `"${text}" is not a size`);
  }
  for (const value of [350_000.5, 0, Number.NaN, null, undefined, true]) {
    assert.equal(compactionSizeOf(value as never), undefined, String(value));
  }
});

test('CO-2: the spec grammar — native [<size>], auto, console, alternate, or a bare size meaning native', () => {
  assert.deepEqual([...COMPACTION_MODES], ['native', 'auto', 'console', 'alternate']);
  assert.equal(DEFAULT_COMPACTION, 'native');
  const cases: [string, object][] = [
    ['native', { compaction: 'native' }],
    ['native 300k', { compaction: 'native', compactionWindow: 300_000 }],
    ['`native` 300K — the measured optimum', { compaction: 'native', compactionWindow: 300_000 }],
    ['Native, the default', { compaction: 'native' }],
    ['auto', { compaction: 'auto' }],
    ['**console**', { compaction: 'console' }],
    ['alternate — both arms in one run', { compaction: 'alternate' }],
    ['350k', { compaction: 'native', compactionWindow: 350_000 }],
    ['`1m`', { compaction: 'native', compactionWindow: 1_000_000 }],
    ['450000 tokens', { compaction: 'native', compactionWindow: 450_000 }],
  ];
  for (const [text, spec] of cases) assert.deepEqual(compactionSpecOf(text), spec, text);
  // Silence, every one: a word off the list, a size out of bounds or not a
  // size, and a size after a word that takes none.
  for (const text of ['native 50k', 'native 9x', 'native 2m', '50k', 'auto 300k', 'console 1m', 'sometimes', 'CLI', '', '   ']) {
    assert.equal(compactionSpecOf(text), undefined, `"${text}" is no spec`);
  }
  assert.equal(compactionSpecOf(undefined), undefined);
  assert.equal(compactionSpecOf(null), undefined);
});

/* ------------------------------------------------------------------ *
 * CO-3, CO-4 — the five levels
 * ------------------------------------------------------------------ */

test('CO-3: precedence, most specific first — the per-phase option, the bullet, the line, the run, the default', () => {
  const at = { phase: 3, model: OPUS_1M, modelWindow: 1_000_000 };
  const option = { compaction: 'console' };
  const planPhase = 'auto';
  const planLine = 'native 300k';
  const run = { compaction: 'alternate', compactionWindow: 400_000 };
  assert.deepEqual(resolveCompaction({ ...at, option, planPhase, planLine, run }),
    { arm: 'console', mode: 'console', window: 1_000_000, source: 'phase-option' });
  assert.deepEqual(resolveCompaction({ ...at, planPhase, planLine, run }),
    { arm: 'auto', mode: 'auto', window: null, source: 'phase' });
  assert.deepEqual(resolveCompaction({ ...at, planLine, run }),
    { arm: 'native', mode: 'native', window: 300_000, source: 'plan' });
  // The run's `alternate`: phase 3 is odd, so native — at the run's own window.
  assert.deepEqual(resolveCompaction({ ...at, run }),
    { arm: 'native', mode: 'alternate', window: 400_000, source: 'run' });
  assert.deepEqual(resolveCompaction({ ...at, phase: 4, run }),
    { arm: 'console', mode: 'alternate', window: 1_000_000, source: 'run' });
  assert.deepEqual(resolveCompaction(at),
    { arm: 'native', mode: 'native', window: 350_000, source: 'default' });
  assert.deepEqual(resolveCompaction(),
    { arm: 'native', mode: 'native', window: 350_000, source: 'default' }, 'nothing known: native at the default, uncapped');
});

test('CO-4: an invalid spec is silence; a size alone is native; a level naming no size takes the one below it', () => {
  const at = { phase: 2, model: OPUS_1M, modelWindow: 1_000_000 };
  // Each invalid level falls through to the next, down to the default.
  assert.deepEqual(resolveCompaction({
    ...at, option: { compaction: 'pigeon', compactionWindow: 10 }, planPhase: 'native 50k', planLine: 'sometimes',
    run: { compaction: 'pigeon' as never, compactionWindow: 2_000_000 },
  }), { arm: 'native', mode: 'native', window: 350_000, source: 'default' });
  assert.deepEqual(resolveCompaction({ ...at, planPhase: 'console 1m', planLine: 'auto' }),
    { arm: 'auto', mode: 'auto', window: null, source: 'plan' }, 'a size after a word that takes none voids the bullet');
  // A size alone, at every level, is native at that size.
  assert.deepEqual(resolveCompaction({ ...at, option: { compactionWindow: 500_000 }, planLine: 'console' }),
    { arm: 'native', mode: 'native', window: 500_000, source: 'phase-option' });
  assert.deepEqual(resolveCompaction({ ...at, planPhase: '250k', run: { compaction: 'console' } }),
    { arm: 'native', mode: 'native', window: 250_000, source: 'phase' });
  assert.deepEqual(resolveCompaction({ ...at, run: { compactionWindow: 450_000 } }),
    { arm: 'native', mode: 'native', window: 450_000, source: 'run' });
  // A level that names no size takes the next size down: the line's, then the run's.
  assert.deepEqual(resolveCompaction({ ...at, planPhase: 'native', planLine: '300k', run: { compactionWindow: 400_000 } }),
    { arm: 'native', mode: 'native', window: 300_000, source: 'phase' });
  assert.deepEqual(resolveCompaction({ ...at, option: { compaction: 'native' }, run: { compactionWindow: 400_000 } }),
    { arm: 'native', mode: 'native', window: 400_000, source: 'phase-option' });
  // `alternate` on an even phase is the console arm, whatever size rides with it.
  assert.deepEqual(resolveCompaction({ ...at, planLine: 'alternate', run: { compactionWindow: 400_000 } }),
    { arm: 'console', mode: 'alternate', window: 1_000_000, source: 'plan' });
  // A session with no phase (a reviewer, the evaluator) reads alternate as console.
  assert.deepEqual(resolveCompaction({ phase: null, run: { compaction: 'alternate' }, modelWindow: 1_000_000 }),
    { arm: 'console', mode: 'alternate', window: 1_000_000, source: 'run' });
});

/* ------------------------------------------------------------------ *
 * CO-5 — the window each arm hands the CLI
 * ------------------------------------------------------------------ */

test('CO-5: native is capped at the model window, console is the model’s own window, auto clears — and compactionEnv says so', () => {
  const env = (resolved: { arm: 'native' | 'auto' | 'console'; window: number | null }) =>
    compactionEnv(resolved.arm, resolved.window);
  const window = (over: Record<string, unknown>) => resolveCompaction({ phase: 1, ...over });
  // native: the size, capped at the model's window.
  assert.deepEqual(env(window({ modelWindow: 1_000_000 })), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '350000' });
  assert.deepEqual(env(window({ modelWindow: 200_000, model: 'haiku' })), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' },
    'a 200K model never asks the CLI for 350K');
  assert.deepEqual(env(window({ run: { compactionWindow: 1_000_000 }, modelWindow: 1_000_000 })),
    { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' });
  assert.deepEqual(env(window({ modelWindow: null })), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '350000' },
    'a window nobody can read: native as given');
  // console: the model's OWN window, so the CLI cannot compact before the console's lines.
  assert.deepEqual(env(window({ run: { compaction: 'console' }, modelWindow: 1_000_000 })),
    { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' });
  assert.deepEqual(env(window({ run: { compaction: 'console' }, modelWindow: 200_000 })),
    { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' });
  assert.deepEqual(env(window({ run: { compaction: 'console' }, modelWindow: null, model: 'opus[1m]' })),
    { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' }, 'unknown window, a [1m] model: the full million');
  const unknown = env(window({ run: { compaction: 'console' }, modelWindow: null, model: 'opus' }));
  assert.ok('CLAUDE_CODE_AUTO_COMPACT_WINDOW' in unknown && unknown.CLAUDE_CODE_AUTO_COMPACT_WINDOW === undefined,
    'unknown window and no [1m]: cleared rather than guessed');
  // auto: cleared — `undefined` drops an inherited value from the spawn.
  const auto = env(window({ run: { compaction: 'auto' }, modelWindow: 1_000_000 }));
  assert.ok('CLAUDE_CODE_AUTO_COMPACT_WINDOW' in auto && auto.CLAUDE_CODE_AUTO_COMPACT_WINDOW === undefined,
    'auto clears an inherited window');
  // alternate, per phase.
  assert.deepEqual(env(resolveCompaction({ phase: 1, run: { compaction: 'alternate' }, modelWindow: 1_000_000 })),
    { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '350000' });
  assert.deepEqual(env(resolveCompaction({ phase: 2, run: { compaction: 'alternate' }, modelWindow: 1_000_000 })),
    { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' });
});

/* ------------------------------------------------------------------ *
 * CO-6 — the plan's bullet and line
 * ------------------------------------------------------------------ */

const PLAN = `---
slug: demo
status: active
phases: 4
---

# demo

## Session budget

> **Target model:** \`opus\` · **Budget:** ~200K · **Compaction:** native 300k

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | one | — | — | app | it works |
| 2 | two | 1 | — | app | it works |
| 3 | three | 2 | — | app | it works |
| 4 | four | 3 | — | app | it works |

## Phases

### Phase 1 — one
- **Size:** S

### Phase 2 — two
- **Size:** S
- **Compaction:** auto

### Phase 3 — three
- **Size:** S
- **Compaction:** \`1m\` — the whole window

### Phase 4 — four
- **Size:** S
- **Compaction:** native 50k
`;

test('CO-6: the plan’s line and a phase’s bullet are read as specs; an invalid one is silence', () => {
  const plan = parsePlan(PLAN, 'demo', '/x/docs/plans/demo.md');
  assert.deepEqual(plan.sessionBudget.compaction, { compaction: 'native', compactionWindow: 300_000 },
    'the line, even mid-line behind a ` · `');
  assert.equal(plan.phases[1]?.compaction, undefined, 'no bullet');
  assert.deepEqual(plan.phases[2]?.compaction, { compaction: 'auto' });
  assert.deepEqual(plan.phases[3]?.compaction, { compaction: 'native', compactionWindow: 1_000_000 });
  assert.equal(plan.phases[4]?.compaction, undefined, 'a size under the floor voids the bullet');
  const own = parsePlan(PLAN.replace('**Compaction:** native 300k', 'nothing more').replace('\n### Phase 2', '\n**Compaction:** console\n\n### Phase 2'), 'demo', '/x');
  assert.equal(own.sessionBudget.compaction, undefined, 'a line outside §Session budget is no plan line');
  const line = parsePlan(PLAN.replace('· **Compaction:** native 300k', '\n\n**Compaction:** console'), 'demo', '/x');
  assert.deepEqual(line.sessionBudget.compaction, { compaction: 'console' }, 'a line of its own');
  const typo = parsePlan(PLAN.replace('native 300k', 'sometimes'), 'demo', '/x');
  assert.equal(typo.sessionBudget.compaction, undefined, 'a word off the list is silence');
});

test('CO-6: the service hands the runner both levels — the phase’s bullet and the plan’s line', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-compaction-plan-'));
  try {
    mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
    writeFileSync(join(root, 'docs', 'plans', 'demo.md'), PLAN, 'utf8');
    const svc = new Service({
      port: 0, host: '127.0.0.1', open: false, allowWrites: false, allowRun: true, allowAgent: false,
      scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null, converge: false,
    } as never);
    svc.push.announce = (() => null) as typeof svc.push.announce;
    try {
      assert.equal(svc.open(root).ok, true);
      type Defaults = (slug: string, phase: number) => { compaction?: unknown } | undefined;
      const defaults = (svc as unknown as { makeRunner(): { deps: { phaseDefaults: Defaults } } }).makeRunner().deps.phaseDefaults;
      const line = { compaction: 'native', compactionWindow: 300_000 };
      assert.deepEqual(defaults('demo', 1)?.compaction, { plan: line });
      assert.deepEqual(defaults('demo', 2)?.compaction, { phase: { compaction: 'auto' }, plan: line });
      assert.deepEqual(defaults('demo', 3)?.compaction, { phase: { compaction: 'native', compactionWindow: 1_000_000 }, plan: line });
      assert.deepEqual(defaults('demo', 4)?.compaction, { plan: line });
    } finally { svc.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/* ------------------------------------------------------------------ *
 * CO-7 — the spawn, through the real Runner
 * ------------------------------------------------------------------ */

/** The four fields C1 names, off one `phase.compaction-arm` line. */
const armOf = (line: Record<string, unknown> | undefined) =>
  ({ arm: line?.arm, mode: line?.mode, window: line?.window, source: line?.source });

test('CO-7: every phase spawn carries the resolved window and journals phase.compaction-arm — the default included', async () => {
  // Nothing said anywhere: native at 350,000 on the run's `opus` (a 1M window).
  const quiet = await driveOnce();
  assert.equal(quiet.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '350000');
  const arms = quiet.journal('phase.compaction-arm');
  assert.equal(arms.length, 1, 'once per phase spawn');
  assert.deepEqual(armOf(arms[0]), { arm: 'native', mode: 'native', window: 350_000, source: 'default' },
    'journalled at the default too');

  // The plan's line outranks the run's word.
  const plan = await driveOnce({ compaction: 'auto' }, {
    phaseDefaults: () => ({ compaction: { plan: { compaction: 'native', compactionWindow: 300_000 } } }),
  });
  assert.equal(plan.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '300000');
  assert.deepEqual(armOf(plan.journal('phase.compaction-arm')[0]),
    { arm: 'native', mode: 'native', window: 300_000, source: 'plan' });

  // The run's per-phase option beats the plan's bullet: console is the model's own window.
  const option = await driveOnce({ phaseOptions: { 1: { compaction: 'console' } } }, {
    phaseDefaults: () => ({ compaction: { phase: { compaction: 'auto' } } }),
  });
  assert.equal(option.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '1000000');
  assert.deepEqual(armOf(option.journal('phase.compaction-arm')[0]),
    { arm: 'console', mode: 'console', window: 1_000_000, source: 'phase-option' });

  // The plan's bullet `auto`: the variable is cleared, even one the console inherited.
  const inherited = process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '123456';
  try {
    const auto = await driveOnce({}, { phaseDefaults: () => ({ compaction: { phase: { compaction: 'auto' } } }) });
    assert.equal(auto.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined);
    assert.deepEqual(armOf(auto.journal('phase.compaction-arm')[0]),
      { arm: 'auto', mode: 'auto', window: null, source: 'phase' });
  } finally {
    if (inherited === undefined) delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    else process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = inherited;
  }
});

/* ------------------------------------------------------------------ *
 * CO-8 — the lane's context stages
 * ------------------------------------------------------------------ */

test('CO-8: the lane judges the phase’s own arm — a native phase is told at 0.6 × the window it compacts at', async () => {
  const lines: { event: string; data: Record<string, unknown> }[] = [];
  const runner = new Runner({
    scriptsDir: join(SKILL_DIR, 'scripts'),
    onEvent: (name: string, data: { event: string; data: Record<string, unknown> }) => { if (name === 'run:journal') lines.push(data); },
  } as never);
  // The run says `console`; phase 3's own option says native at 300K.
  const state = {
    id: 'r-co8', slug: 'demo', root: '/nonexistent', status: 'running', compaction: 'console',
    phaseOptions: { 3: { compaction: 'native', compactionWindow: 300_000 } },
    phases: {
      3: { phase: 3, status: 'running', sessionId: 's3', model: OPUS_1M },
      4: { phase: 4, status: 'running', sessionId: 's4', model: OPUS_1M },
    },
  };
  const told: { phase: number; text: string }[] = [];
  const bag = runner as unknown as {
    state: unknown; lanes: Map<number, unknown>; noteContext: (phase: number, event: unknown) => void;
    steer: (text: string, by?: string, key?: string, phase?: number) => { ok: boolean };
  };
  bag.state = state;
  bag.steer = (text, _by, _key, phase) => { told.push({ phase: phase ?? 0, text }); return { ok: true }; };
  bag.lanes.set(3, { phase: 3, signals: {} });
  bag.lanes.set(4, { phase: 4, signals: {} });
  const usage = (context: number) => ({ kind: 'usage', call: { input: 1, cacheWrite: 0, cacheRead: 0, output: 1, context }, rebuild: false, totals: { lastContext: context } });

  // 175K is under 0.6 × 300K: nothing yet.
  bag.noteContext(3, usage(175_000));
  assert.equal(told.length, 0);
  // 185K is past it: the native notice, naming the window the CLI compacts at.
  bag.noteContext(3, usage(185_000));
  assert.equal(told.length, 1);
  assert.match(told[0]!.text, /compaction arm is native: the CLI compacts this session at 300k tokens/);
  const notice = lines.find((l) => l.event === 'phase.context-wrapup')?.data;
  assert.equal(notice?.arm, 'native');
  assert.equal(notice?.notice, true);
  assert.equal(notice?.compactsAt, 300_000);
  // Phase 4 runs the run's console arm, judged against the model's 1M window: 185K is nothing.
  bag.noteContext(4, usage(185_000));
  assert.equal(told.length, 1, 'a console-arm phase at 185K of 1M is told nothing');
  // And a compaction the hooks report journals the PHASE's arm, not the run's word.
  runner.noteCompactionHook(3, 'PreCompact', 'auto');
  runner.noteCompactionHook(3, 'PostCompact', 'auto');
  bag.noteContext(3, usage(40_000));
  assert.equal(lines.find((l) => l.event === 'phase.compaction')?.data.arm, 'native');
});

/* ------------------------------------------------------------------ *
 * CO-9 — the compaction hooks
 * ------------------------------------------------------------------ */

test('CO-9: the compaction hooks ride every run’s settings — the default’s, and a run that said console or auto', () => {
  const runner = new Runner({ scriptsDir: join(SKILL_DIR, 'scripts') } as never);
  const bag = runner as unknown as { state: unknown; writeSettings(runId: string, token: string, origin: string): string };
  for (const compaction of [undefined, 'console', 'auto']) {
    bag.state = { id: 'r-co9', slug: 'demo', root: '/nonexistent', status: 'running', phases: {}, ...(compaction ? { compaction } : {}) };
    const path = bag.writeSettings('r-co9', 'tok', 'http://127.0.0.1:4130');
    const { hooks } = JSON.parse(readFileSync(path, 'utf8')) as { hooks: Record<string, unknown> };
    assert.ok('PreCompact' in hooks && 'PostCompact' in hooks,
      `compaction ${compaction ?? '(the default)'}: any phase may compact, so both hooks are registered`);
  }
});

/* ------------------------------------------------------------------ *
 * CO-10 — `auto` by flag
 * ------------------------------------------------------------------ */

test('CO-10: compactionFlag — `auto` only, and never on a CLI known to be older than the flag', () => {
  assert.equal(AUTOCOMPACT_CLI_FLOOR, '2.1.221', 'the CLI reference: --autocompact requires v2.1.221 or later');
  assert.equal(compactionFlag('auto', '2.1.353'), 'auto');
  assert.equal(compactionFlag('auto', undefined), 'auto', 'an unknown version gets the flag, as --permission-prompts does');
  assert.equal(compactionFlag('auto', '2.1.220'), null);
  assert.equal(compactionFlag('native', '2.1.353'), null, 'a size rides the variable, which outranks every flag and file');
  assert.equal(compactionFlag('console', '2.1.353'), null);
});

test('CO-10: a phase on `auto` is spawned with --autocompact auto and the variable cleared; a sized arm never with the flag', async () => {
  const auto = await driveOnce({ compaction: 'auto' }, { cliVersion: async () => '2.1.353' });
  assert.equal(auto.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined);
  assert.equal(auto.request.autocompact, 'auto');
  const native = await driveOnce({}, { cliVersion: async () => '2.1.353' });
  assert.equal(native.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '350000');
  assert.equal(native.request.autocompact, undefined);
  const old = await driveOnce({ compaction: 'auto' }, { cliVersion: async () => '2.1.200' });
  assert.equal(old.request.autocompact, undefined, 'the flag would be an unknown option there');
});
