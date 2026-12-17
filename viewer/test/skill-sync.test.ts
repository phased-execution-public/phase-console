/**
 * The SKILL's documents, asserted against the console's code.
 *
 * `docs-parity.test.ts` pins the *product* docs — `docs/`, the in-app guide, the
 * three EN/FA pairs' structure. It deliberately stops at prose meaning, and it
 * never reads `SKILL.md` for anything but backticked paths. But `SKILL.md` and
 * `references/*.md` are the documents a SESSION is booted with: they are not
 * marketing about the console, they are the instructions a model follows, and a
 * false sentence there is executed rather than merely read.
 *
 * Phase 10 of phase-console-commerce inventoried every mechanical claim those
 * documents make and found the drift had the shape it always has — a count that
 * outlived the thing counted, a list that was complete on the day it was
 * written, a behaviour that was reversed in code and left standing in prose:
 *
 *   - the worktree paragraph still said linked worktrees "refuse on a
 *     superproject … so a monorepo-of-submodules plan gains nothing", six months
 *     after `runner/worktree.ts` grew the MIRROR that mounts the sub-repositories
 *     a scope names. A session reading it would not ask for lanes it can have.
 *   - `--lint` was documented as gating on three things when it gates on five
 *     (F20's table shape and F21's unbelievable cells arrived later, and both
 *     are explicitly "F1 tier").
 *   - `phase-outcome.sh` grew a sixth status (`no-defect`) and the documents —
 *     and the script's own header comment — went on saying five.
 *   - `phase-lane.sh` shipped, was used in Mode 2, and never reached the
 *     §Helper scripts list that is supposed to be the complete one.
 *
 * WHAT THIS DOES NOT CHECK, so a later phase knows what stays hand-maintained:
 * prose meaning, whether an explanation is a GOOD explanation, the Persian
 * translations' fluency (only that they carry the same untranslatable tokens —
 * `docs-parity.test.ts` owns their structure), and any claim about behaviour
 * that nothing in code names. The rule for extending this file is the rule that
 * produced it: assert only what the code can be asked, and derive the expected
 * value from the code rather than restating it here — a guard that hardcodes the
 * number it is guarding is a second copy of the drift.
 */

// Sandbox first: the directive below is read from the runner itself.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { contextWrapupNotice, unattendedDirective, VERIFY_TIMEOUT_MS } from '../server/runner/runner-core.ts';
import { DEFAULT_WAIT_BUDGET_MS, WAIT_MAX_PER_PHASE } from '../server/runner/wait-budget.ts';
import {
  CONTEXT_CHECKPOINT_FRACTION, CONTEXT_WINDOW_1M, CONTEXT_WRAPUP_FRACTION, RESUME_WRAPUP_MARGIN,
  newTokenCounters, resumePolicy,
} from '../server/runner/usage.ts';
import { parsePlan, verifyTimeoutFor } from '../server/parse/plan.ts';
import { loadSizing } from '../server/analysis/graph.ts';
import { FORECAST_UNIT, shippedContextModel } from '../server/analysis/sizing-model.ts';
import { fileURLToPath } from 'node:url';

import { localNudgeAfterMs } from '../server/runner/liveness.ts';
import { parseWatchRef, WATCH_REF_MAX, WATCH_SCHEMES } from '../server/watch-refs.ts';
import { STALL_DEFAULTS, STALL_LOCAL_JOB_MS } from '../shared/attention-model.js';
import { SITUATIONS, EXIT_SUB_KINDS } from '../shared/situation-model.js';
import { RUNG_VEHICLES } from '../shared/ladder-model.js';
import { MECHANISMS, HALT_KINDS, RECOVERY_CLASSES, ACTION_VOCAB } from '../shared/recovery-model.js';
import { BOARD_BUCKETS, WAIT_REASONS } from '../shared/status-vocab.js';
import { HANDOFF_STATUSES, QA_RESULTS, QA_MODES, GATE_KINDS } from '../shared/plan-vocab.js';
import {
  CONSOLE_REPO_KEY, DEFAULT_ISSUE_SEVERITY, ISSUE_BUDGETS, ISSUE_LABELS, ISSUE_REPO_AUTO, ISSUE_SEVERITIES,
  ISSUE_SEVERITY_LABEL_PREFIX, ISSUE_SEVERITY_MEANINGS, ISSUE_SEVERITY_REQUIRED_FOR, ISSUE_TYPES,
} from '../shared/issues-model.js';
import { vettedBash } from '../server/vetted-bash.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => readFileSync(`${root}${rel}`, 'utf8');

/** Number words the documents actually use when they state a count in prose. */
const WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

/** Fenced blocks stripped — a sample plan's `--allow-x` is an example, not a claim. */
const stripFences = (body: string): string => body.replace(/^```[\s\S]*?^```/gm, '');

const referenceDocs = (): string[] =>
  readdirSync(`${root}references`).filter((f) => f.endsWith('.md')).map((f) => `references/${f}`);

/**
 * The documents a SESSION is booted with, as opposed to the ones an operator
 * browses. This is the set whose falsehoods get executed.
 */
const SESSION_DOCS = (): string[] => ['SKILL.md', ...referenceDocs()];

/**
 * Where the skill's text lives since measured-console phase 3 (the lean skill): a core a session holds
 * whole, three mode files each read only in its mode, and the script index. A hold below reads the file
 * its paragraph moved to — never a looser reading of the old one.
 */
const SKILL_CORE = 'SKILL.md';
const MODE_PLAN = 'references/mode-plan.md';
const MODE_START = 'references/mode-phase-start.md';
const MODE_FINISH = 'references/mode-phase-finish.md';
const MODE_FILES = [MODE_PLAN, MODE_START, MODE_FINISH] as const;
const SCRIPT_INDEX = 'references/scripts.md';
/**
 * What CLAUDE.md held until measured-console phase 5: the pointer file, and the two files its body
 * moved to whole. Every check that read CLAUDE.md reads all three, so a paragraph it held is held
 * wherever it now lives.
 */
const CLAUDE_DOCS = ['CLAUDE.md', 'viewer/docs/architecture.md', 'docs/invariants.md'] as const;
/** The skill a session reads: the core, the three modes and the script index, as one text. */
const skillText = (): string => [SKILL_CORE, ...MODE_FILES, SCRIPT_INDEX].map((doc) => read(doc)).join('\n\n');

/* ------------------------------------------------------------------ *
 * 1. Capability flags
 * ------------------------------------------------------------------ */

/**
 * Every `!pro:` region of a body, as character spans — what the free build
 * strips. Control-tower phase 115 made the flag count differ by EDITION (the
 * ninth, `--allow-issues`, is Pro), and only Pro regions exist — there is no
 * free-only marker. So a count stated INSIDE a Pro region is the whole tree's,
 * and one stated outside every region is what every tree carries: the free
 * number. In the free tree there are no regions and the two are one.
 */
const proSpans = (body: string): Array<[number, number]> => {
  const spans: Array<[number, number]> = [];
  let open = -1;
  for (const m of body.matchAll(/!pro:(start|end)/g)) {
    if (m[1] === 'start' && open < 0) open = m.index ?? 0;
    else if (m[1] === 'end' && open >= 0) {
      spans.push([open, m.index ?? 0]);
      open = -1;
    }
  }
  return spans;
};
const insidePro = (spans: Array<[number, number]>, at: number): boolean => spans.some(([a, b]) => at > a && at < b);

/**
 * Lifted from `shared/capability-model.js`, the list config.ts's CAPABILITY_FLAGS is built from — the same source
 * `docs-parity.test.ts` reads, on purpose. That file asks whether the GUIDE is
 * right; this one asks whether the SKILL is, and they must not disagree about
 * where the truth lives. Each row knows whether it sits in a Pro region.
 */
const capabilityRows = (): Array<{ flag: string; pro: boolean }> => {
  const src = read('viewer/shared/capability-model.js');
  const from = src.indexOf('export const CAPABILITY_WORDS');
  const block = src.slice(from, src.indexOf(']);', from));
  const spans = proSpans(block);
  const rows = new Map<string, boolean>();
  for (const m of block.matchAll(/--allow-[a-z-]+/g)) {
    if (!rows.has(m[0])) rows.set(m[0], insidePro(spans, m.index ?? 0));
  }
  return [...rows].map(([flag, pro]) => ({ flag, pro }));
};
const capabilityFlags = (): string[] => capabilityRows().map((row) => row.flag).sort();
/** The flags every edition carries — the count a sentence outside a Pro region states. */
const freeCapabilityFlags = (): string[] => capabilityRows().filter((row) => !row.pro).map((row) => row.flag).sort();

/** Each written-out count in `body` with the number it must be: the whole tree's inside a Pro region, else the free one. */
function* statedCounts(body: string, patterns: RegExp[]): Generator<{ word: string; want: number; where: string }> {
  const spans = proSpans(body);
  const all = capabilityFlags().length;
  const free = freeCapabilityFlags().length;
  for (const pattern of patterns) {
    for (const m of body.matchAll(pattern)) {
      const pro = insidePro(spans, m.index ?? 0);
      yield { word: m[1], want: pro ? all : free, where: pro ? 'inside a Pro region' : 'outside every Pro region' };
    }
  }
}

test('the script index names every capability flag and states the right count', () => {
  const flags = capabilityFlags();
  assert.ok(flags.length >= 5, 'CAPABILITY_WORDS did not parse out of shared/capability-model.js');

  const skill = read(SCRIPT_INDEX);
  for (const flag of flags) {
    assert.ok(skill.includes(`\`${flag}\``), `${SCRIPT_INDEX} never names ${flag}`);
  }

  // "Seven flags each unlock one act, and all seven default off." The count is
  // stated twice in that one sentence, which is why the pattern takes both.
  const patterns = [
    /\b(two|three|four|five|six|seven|eight|nine|ten)\s+flags\b/gi,
    /\ball\s+(two|three|four|five|six|seven|eight|nine|ten)\s+default\s+off\b/gi,
  ];
  let stated = 0;
  for (const { word, want, where } of statedCounts(skill, patterns)) {
    stated++;
    assert.equal(WORDS[word.toLowerCase()], want, `${SCRIPT_INDEX} says '${word} flags' ${where}; that edition has ${want}`);
  }
  assert.ok(stated >= 2, `${SCRIPT_INDEX} should state the flag count; found ${stated} statements`);
});

test('a Pro flag is named only inside a Pro region, so the free tree never states it (phase 115)', () => {
  const pro = capabilityRows().filter((row) => row.pro).map((row) => row.flag);
  for (const doc of ['SKILL.md', SCRIPT_INDEX, ...CLAUDE_DOCS]) {
    const body = read(doc);
    const spans = proSpans(body);
    for (const flag of pro) {
      for (const m of body.matchAll(new RegExp(flag, 'g'))) {
        assert.ok(insidePro(spans, m.index ?? 0), `${doc} names ${flag} outside a Pro region — the free tree would ship it`);
      }
    }
  }
});

test('the flag that switches something OFF is never counted among the ones that switch things on', () => {
  // `--no-converge` is a real flag and is NOT a capability flag: it turns the
  // convergence loop's automatic triggers off. Counting it would make seven
  // eight, which is exactly the arithmetic that produced the "six"/"seven"
  // disagreement between SKILL.md and CLAUDE.md this phase closed.
  const flags = capabilityFlags();
  assert.ok(!flags.includes('--no-converge'), '--no-converge must not be a CAPABILITY_FLAG');
  assert.ok(
    read('viewer/server/config.ts').includes("'--no-converge'"),
    'config.ts must still parse --no-converge',
  );
  // Asserted as the arithmetic rather than as a phrasing: a document may
  // describe the flag however it likes, but it may not present it as one of the
  // capability flags — that is what would make the count wrong.
  for (const doc of ['SKILL.md', SCRIPT_INDEX, ...CLAUDE_DOCS]) {
    const body = read(doc);
    assert.doesNotMatch(
      body, /--no-converge[^.\n]{0,80}\b(unlocks?|enables?|allows?) /i,
      `${doc} describes --no-converge as if it unlocked an act; it only switches one off`,
    );
  }
});

test('CLAUDE.md and SKILL.md agree with config.ts about how many flags there are', () => {
  for (const doc of [...CLAUDE_DOCS, 'SKILL.md', SCRIPT_INDEX]) {
    const body = stripFences(read(doc));
    const counts = [/\b(two|three|four|five|six|seven|eight|nine|ten)\s+(?:capability\s+)?(?:flags|switches)\b/gi];
    for (const { word, want, where } of statedCounts(body, counts)) {
      assert.equal(WORDS[word.toLowerCase()], want, `${doc} says '${word}' ${where}, where that edition has ${want} capability flags`);
    }
  }
});

/* ------------------------------------------------------------------ *
 * 2. The scripts list
 * ------------------------------------------------------------------ */

const shippedScripts = (): string[] =>
  readdirSync(`${root}scripts`).filter((f) => f.endsWith('.sh')).sort();

/** The script index's §Helper scripts onward — the list that claims to be complete (it moved out of SKILL.md). */
const helperSection = (): string => {
  const index = read(SCRIPT_INDEX);
  const from = index.indexOf('## Helper scripts');
  assert.ok(from > 0, `${SCRIPT_INDEX} lost its §Helper scripts section`);
  return index.slice(from);
};

test('every script that ships is named in SKILL.md §Helper scripts', () => {
  // The section documents three classes and says so: verbs you call, the three
  // that are sourced or hooked rather than called, and the maintainer-only pair.
  // All three belong in the list — the failure this pins is `phase-lane.sh`,
  // which shipped, was cited in Mode 2, and never reached the section that is
  // supposed to be the complete one.
  const section = helperSection();
  for (const script of shippedScripts()) {
    assert.ok(
      section.includes(script),
      `scripts/${script} ships but ${SCRIPT_INDEX} §Helper scripts never names it`,
    );
  }
});

test('every script SKILL.md and references/ name actually exists', () => {
  const shipped = new Set(shippedScripts());
  // `run-tests.sh` lives in tests/, not scripts/ — the documents cite it as
  // `tests/run-tests.sh`, so it is matched by path rather than by bare name.
  const elsewhere = new Set(['run-tests.sh']);
  for (const doc of SESSION_DOCS()) {
    for (const m of read(doc).matchAll(/(?:scripts\/)([a-z0-9-]+\.sh)/g)) {
      assert.ok(
        shipped.has(m[1]) || elsewhere.has(m[1]),
        `${doc} cites scripts/${m[1]}, which does not exist`,
      );
    }
  }
});

/** Mode 2 — the procedure a session follows while it is BUILDING — is its own file. */
const mode2Section = (): string => {
  const mode2 = read(MODE_START);
  assert.ok(mode2.startsWith('# Mode 2'), `${MODE_START} lost its Mode 2 heading`);
  return mode2;
};

/** Whitespace folded and the markdown emphasis dropped — what a sentence SAYS. */
const flat = (text: string): string => text.replace(/[`*]/g, '').replace(/\s+/g, ' ');


test('references/plan-format.md shows the Issues: line and the per-phase bullet as examples', () => {
  // Phase 2 wrote the directive's grammar; an author still needs to SEE the two
  // shapes — the plan-wide line and the phase's own override — to write one.
  const doc = read('references/plan-format.md');
  assert.match(doc, /\*\*Issues:\*\* (?:off|draft|file)\b/, 'no plan-wide `**Issues:** <word>` example');
  assert.match(doc, /- \*\*Issues:\*\* (?:off|draft|file)\b/, 'no per-phase `- **Issues:** <word>` example');
});

test('references/plan-format.md states the push shapes the grammar reads (steady-console phase 9, N-2)', () => {
  // fleet-zero-2026-12's row was read for no phase: one comma-joined clause
  // under `deny, except …`, its branch written before the verb. An author
  // writes a row that the console can read only if the doc says what it reads.
  const doc = flat(read('references/plan-format.md'));
  const from = doc.indexOf('How permission.destructive reads a push');
  assert.ok(from >= 0, 'plan-format.md lost §How `permission.destructive` reads a push');
  const section = doc.slice(from, doc.indexOf('Later answers never edit this table', from));
  assert.match(section, /A clause is read item by item/, 'never says a clause is read item by item');
  assert.match(section, /own phase list scopes that item alone/, 'never says an item\'s phases scope it alone');
  assert.match(section, /A LEADING list \(Phases 4\/17 —\) still scopes every item/, 'never says a leading list scopes the clause');
  assert.match(section, /deny, except, deny except and except what … names: at the head of a clause/, 'never names the openers');
  assert.match(section, /the \(exact\) run-branch push\(es\)/, 'never names the run branch written before its verb');
  assert.match(section, /the hub main push in Phases 24 and 28 is the trunk for those phases alone/, 'never names a trunk written before its verb');
});

test('references/plan-format.md states the verify environment a mirror and an export give a line (steady-console phase 19)', () => {
  // #515, #516, #524: the baseline paragraph and F52 say where a line runs
  // and what it reads there. A plan author reads these sentences, not
  // verify.ts, so they are held here.
  const doc = flat(read('references/plan-format.md'));
  const from = doc.indexOf('A red the phase inherited is not its own.');
  assert.ok(from >= 0, 'plan-format.md lost the baseline paragraph');
  const section = doc.slice(from, doc.indexOf('The pass goes on past a red that is not the phase\'s own', from));
  assert.match(section, /a superproject's checkout holds each submodule its lines enter, at its boarding head/, 'never says a superproject is exported with the submodules its lines enter');
  assert.match(section, /a run mirror's mount stands in the mirror's layout/, 'never says a mount\'s export stands in the mirror\'s layout');
  assert.doesNotMatch(section, /is measured before boarding/, 'still says a superproject is measured before boarding');
  assert.match(section, /gitignored in its repository, absent from the run's checkout and present at the same place in the shared one, is environment/, 'never says a gitignored file only the shared checkout holds is environment');
  assert.match(section, /worktreeinclude with the console's worktreeCopyEnv on/, 'never names the .worktreeinclude remedy');
  assert.match(section, /A reader of docs\/ runs at the docs root in any run mirror/, 'never says a docs reader runs at the docs root');
  assert.match(doc, /A line that reads the shared checkout ON PURPOSE .* ends # shared-root, and F52 leaves it be/, 'F52 never names the # shared-root marker');
  assert.match(flat(read('scripts/lints.env')), /trailing # shared-root, and F52 leaves it alone/, 'lints.env F52 never names the # shared-root marker');
});

test('references/plan-format.md states the order a baseline line runs in and the # port-bound marker (steady-console phase 20)', () => {
  // #428, #430, #696, #697: the runner's pre-boot comment and this paragraph
  // carry one ordering contract; a plan author marks a line that binds a port.
  const doc = flat(read('references/plan-format.md'));
  const from = doc.indexOf('A red the phase inherited is not its own.');
  assert.ok(from >= 0, 'plan-format.md lost the baseline paragraph');
  const section = doc.slice(from, doc.indexOf('What a red is compared by', from));
  assert.match(section, /The order a baseline line runs in: a reused line is not run; an ordinary line runs beside the session/, 'never states the ordering contract');
  assert.match(section, /asks for urgent: false — and when it has not started by the verdict, its request is withdrawn and it is deferred/, 'never says a heavy line the verdict began before is deferred');
  assert.match(section, /only when the verdict's own run of it is red on its final attempt/, 'never says when a deferred heavy line is measured');
  assert.match(section, /A port-bound line never runs beside a live session of the run in its repository/, 'never states the port-bound rule');
  assert.match(section, /trailing comment is # port-bound, with its ports if you know them \(# port-bound 3100-3106\)/, 'never names the # port-bound marker');
  assert.match(section, /five minutes or less it runs BEFORE the boarding/, 'never says a cheap port-bound line runs before the boarding');
  assert.match(section, /deferred and runs FIRST in the verdict's pass/, 'never says a long port-bound line runs first in the verdict');
  assert.match(section, /A partial's next attempt boards while the baseline goes on/, 'never says a partial boards beside its baseline');
  assert.match(section, /otherwise holds only the Setup lines that start a service/, 'never says which Setup lines key a reuse');
  assert.doesNotMatch(section, /is measured before boarding/, 'a superproject is not measured before boarding');
});

/* ------------------------------------------------------------------ *
 * 3. The CLI verbs
 * ------------------------------------------------------------------ */

/**
 * Every verb `bin/phase-console.mjs` answers to: the ones handled above the
 * tables, which never reach one and so cannot be read off one — plus, in this
 * tree, the two fleet tables themselves. The free bin is the five-verb
 * override: it has neither table, and `free-tree-shape.test.ts` (a proPath, so
 * it grades the free bin from outside) is what asserts they are gone.
 */
const consoleVerbs = (): Set<string> => {
  const bin = read('bin/phase-console.mjs');
  const early = [...bin.matchAll(/\[\s*'([a-z][a-z-]+)'\s*,\s*'--[a-z-]+'\s*\]\.includes\(args\[0\]\)/g)]
    .map((m) => m[1]);
  const trio = [...bin.matchAll(/\[\s*'(install-hooks)'\s*,\s*'(uninstall-hooks)'\s*,\s*'(hooks-status)'\s*\]/g)]
    .flatMap((m) => [m[1], m[2], m[3]]);
  // A verb with its own dispatch arm (`if (args[0] === 'sessions')` in both trees, two more in Pro) is as
  // real as a table entry. Reading only the tables sent a phase-20 doc to a spelling around a verb that exists.
  const dispatched = [...bin.matchAll(/args\[0\] === '([a-z][a-z-]+)'/g)].map((m) => m[1]);
  const verbs = new Set([...early, ...trio, ...dispatched]);
  return verbs;
};

test('the bin still answers to the verbs the documents send people to', () => {
  const verbs = consoleVerbs();
  // Sanity: the parse found what this tree's bin actually holds rather than an
  // empty slice. `install-skill` is in both trees; the fleet verbs are Pro.
  const sanity = ['install-skill'];
  for (const expected of sanity) {
    assert.ok(verbs.has(expected), `verb parse missed '${expected}' — the extractor drifted`);
  }

  const cited = new Set<string>();
  for (const doc of [...SESSION_DOCS(), ...CLAUDE_DOCS, 'README.md', 'USAGE.md']) {
    // Two tightenings the public repository's NAME forced, since it is
    // `phased-execution-public/phase-console`: a slug is not the binary, so a
    // preceding `/` disqualifies the match, and a verb sits on the SAME line as
    // the command, so the gap is horizontal whitespace rather than `\s`. Without
    // the first, every mention of the repository read as a verb call; without
    // the second, the next line's first word did — which is how the rename made
    // `claude plugin marketplace add …/phase-console` demand a `claude` verb.
    for (const m of read(doc).matchAll(/(?<![\w/-])phase-console(?:\.mjs)?[ \t]+([a-z][a-z-]*)/g)) {
      cited.add(m[1]);
    }
  }
  // Words that follow the binary in prose rather than naming a verb.
  const prose = new Set(['is', 'and', 'or', 'to', 'the', 'a', 'can', 'runs', 'reads', 'home']);
  for (const verb of cited) {
    if (prose.has(verb)) continue;
    assert.ok(
      verbs.has(verb),
      `the documents say \`phase-console ${verb}\`, which the bin does not answer to`,
    );
  }
});

/* ------------------------------------------------------------------ *
 * 4. The lint ids
 * ------------------------------------------------------------------ */

/** The advisory ids `phase-graph.sh` actually prints — each one names itself. */
const emittedAdvisories = (): Set<string> => {
  const src = read('scripts/phase-graph.sh');
  return new Set([...src.matchAll(/printf '(F\d+) /g)].map((m) => m[1]));
};

/**
 * The GATING ids — the class that cannot be read off the output, because a
 * gating issue prints its sentence without an id.
 *
 * Derived rather than listed: `compute_issues` is the one function whose result
 * decides `--lint`'s exit code, so whatever it calls is what gates. Each of
 * those producers carries an `# Fnn:` header, and that header is the register.
 * Listing the ids here instead would make this guard a second copy of the very
 * thing it guards — which is how F20 and F21 came to be undocumented for their
 * whole existence while three older ids were recited everywhere.
 */
const documentedGating = (): Set<string> => {
  const src = read('scripts/phase-graph.sh');
  const from = src.indexOf('compute_issues() {');
  assert.ok(from > 0, 'phase-graph.sh no longer has compute_issues()');
  const body = src.slice(from, src.indexOf('\n}', from));
  const producers = [...body.matchAll(/^\s*(?:if )?([a-z_]+)\b/gm)]
    .map((m) => m[1])
    .filter((n) => !['return', 'if', 'then', 'fi', 'printf', 'while', 'read', 'done'].includes(n));

  const ids = new Set<string>();
  for (const fn of producers) {
    const at = src.indexOf(`\n${fn}() {`);
    if (at < 0) continue;
    // Walk back over the contiguous comment block that introduces it.
    const before = src.slice(0, at).split('\n');
    for (let i = before.length - 1; i >= 0 && before[i].startsWith('#'); i--) {
      for (const m of before[i].matchAll(/\bF(\d+)\b/g)) ids.add(`F${m[1]}`);
    }
  }
  return ids;
};

/**
 * Every F id the scripts know about at all — gating, advisory, and the
 * design-rule citations (`F5` single-source-of-truth, `F13` never hardcode a
 * home path) that are not lints but ARE part of the vocabulary a document may
 * legitimately cite. The point of this set is to catch an invented id.
 */
const knownFIds = (): Set<string> => {
  const ids = new Set<string>();
  for (const f of readdirSync(`${root}scripts`).filter((n) => n.endsWith('.sh'))) {
    for (const m of read(`scripts/${f}`).matchAll(/\bF(\d{1,2})\b/g)) ids.add(`F${m[1]}`);
  }
  return ids;
};

test('the advisory family the documents name is exactly the one the engine emits', () => {
  const emitted = emittedAdvisories();
  assert.ok(emitted.size >= 6, `expected several advisories, parsed ${emitted.size}`);

  // The family's sentence moved with validate.sh's entry into the script index (measured-console phase 3).
  const skill = read(SCRIPT_INDEX);
  // SKILL.md states the family in ONE bolded span — `**advisory family F15–F19,
  // F22–F23, F28**` — of ranges and, since 5.1.0, standalone ids: F28 joined a
  // family that had been contiguous, and expanding ranges alone would have read
  // the new member as absent while it sat in the sentence being read.
  //
  // The span is what is parsed, and not the whole document, because the reverse
  // assertion below is the load-bearing one: every id NAMED must be emitted, and
  // sweeping standalone ids out of the whole file would collect F14 and F24 from
  // the gating sentence beside it and fail on lints that correctly do not warn.
  // In Pro a second span names the Pro tree's own advisories — `**Pro advisory F44**`
  // (one-pool phase 4) — inside a `!pro:` region, so the free tree, whose engine
  // does not emit them, does not name them either.
  const span = [
    /\*\*advisory family ([^*]+)\*\*/.exec(skill)?.[1] ?? '',
    ...[...skill.matchAll(/\*\*Pro advisory ([^*]+)\*\*/g)].map((m) => m[1]),
  ].join(', ');
  const named = new Set<string>();
  for (const m of span.matchAll(/F(\d+)\s*[–-]\s*F?(\d+)/g)) {
    for (let n = Number(m[1]); n <= Number(m[2]); n++) named.add(`F${n}`);
  }
  for (const m of span.replace(/F\d+\s*[–-]\s*F?\d+/g, ' ').matchAll(/\bF(\d+)\b/g)) {
    named.add(`F${m[1]}`);
  }
  assert.ok(named.size > 0, 'SKILL.md no longer states the advisory family in one bolded span');

  for (const id of emitted) {
    assert.ok(named.has(id), `${id} is emitted as an advisory but SKILL.md's family omits it`);
  }
  for (const id of named) {
    assert.ok(emitted.has(id), `SKILL.md's advisory family claims ${id}, which nothing emits`);
  }
});

test('every F id the session documents cite is one the engine really has', () => {
  const known = knownFIds();
  assert.ok(known.has('F1') && known.has('F20'), 'the F register did not parse');
  for (const doc of SESSION_DOCS()) {
    for (const m of read(doc).matchAll(/\bF(\d{1,2})\b/g)) {
      assert.ok(
        known.has(`F${m[1]}`),
        `${doc} cites lint F${m[1]}, which phase-graph.sh neither emits nor registers`,
      );
    }
  }
});

test('the script index names every GATING lint, not only the three that predate the rest', () => {
  // The claim under guard is the one `--lint`'s own description makes: what
  // makes it exit non-zero. F20 (the table's shape) and F21 (cells it could not
  // believe) are explicitly "F1 tier" in the engine and were missing from every
  // document for as long as they have existed.
  const skill = read(SCRIPT_INDEX);
  for (const id of documentedGating()) {
    assert.ok(skill.includes(id), `${SCRIPT_INDEX} never names gating lint ${id}`);
  }
});

/* ------------------------------------------------------------------ *
 * 5. phase-outcome.sh's statuses
 * ------------------------------------------------------------------ */

/** The statuses the script will actually accept, read off its own case arm. */
const outcomeStatuses = (): string[] => {
  const src = read('scripts/phase-outcome.sh');
  const m = src.match(/^\s*(complete\|[a-z|-]+)\)\s*:\s*;;/m);
  assert.ok(m, 'phase-outcome.sh no longer has a parseable status case arm');
  return m![1].split('|');
};

test('SKILL.md documents every outcome status the script accepts', () => {
  const statuses = outcomeStatuses();
  assert.ok(statuses.length >= 5, `parsed only ${statuses.length} statuses`);
  const skill = read('SKILL.md');
  for (const status of statuses) {
    assert.ok(skill.includes(status), `phase-outcome.sh accepts '${status}'; SKILL.md never says so`);
  }
});

test('nothing claims a status count the script disagrees with', () => {
  const n = outcomeStatuses().length;
  // The script's own header said "the five statuses above" while listing six —
  // a comment is a document too, and this is the one that misled the writers.
  for (const doc of [...SESSION_DOCS(), 'scripts/phase-outcome.sh']) {
    const body = read(doc);
    for (const m of body.matchAll(
      /\b(two|three|four|five|six|seven|eight)\s+(?:outcome\s+)?statuses\b(.{0,24})/gis,
    )) {
      // "the three statuses that PARK" is a true claim about a SUBSET, and the
      // documents make it deliberately. Only an unqualified count is a claim
      // about the whole vocabulary.
      if (/\b(that|which)\b/i.test(m[2])) continue;
      assert.equal(
        WORDS[m[1].toLowerCase()], n,
        `${doc} says '${m[1]} statuses'; phase-outcome.sh accepts ${n}`,
      );
    }
  }
});

/* ------------------------------------------------------------------ *
 * 6. The vocabularies
 * ------------------------------------------------------------------ */

/**
 * A vocabulary is guarded two ways, because the documents get them wrong two
 * ways: they misstate the COUNT, and they list the WORDS and miss one.
 */
const VOCABULARIES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['BOARD_BUCKETS', BOARD_BUCKETS],
  ['HANDOFF_STATUSES', HANDOFF_STATUSES],
  ['QA_RESULTS', QA_RESULTS],
  ['QA_MODES', QA_MODES],
  ['GATE_KINDS', GATE_KINDS],
  ['WAIT_REASONS', WAIT_REASONS],
  ['SITUATIONS', SITUATIONS],
  ['EXIT_SUB_KINDS', EXIT_SUB_KINDS],
  ['RUNG_VEHICLES', RUNG_VEHICLES],
  ['RECOVERY_CLASSES', RECOVERY_CLASSES],
  ['MECHANISMS', Object.keys(MECHANISMS)],
  ['HALT_KINDS', HALT_KINDS],
  ['ACTION_VOCAB', Object.keys(ACTION_VOCAB)],
];

test('every vocabulary this file guards still exists and is non-empty', () => {
  for (const [name, words] of VOCABULARIES) {
    assert.ok(words.length > 0, `${name} is empty — the shared owner moved or was renamed`);
  }
});

test('the board buckets and handoff statuses SKILL.md lists are the shared owners\' own', () => {
  // These two are the load-bearing pair: the board's five buckets and the four
  // writable handoff words are different vocabularies that a reader conflates,
  // which is why SKILL.md spells both out and why both are pinned here.
  const skill = read('SKILL.md');
  for (const bucket of BOARD_BUCKETS) {
    assert.ok(
      new RegExp(`\`?${bucket}\`?`).test(skill),
      `board bucket '${bucket}' is never named in SKILL.md`,
    );
  }
  for (const status of HANDOFF_STATUSES) {
    assert.ok(skill.includes(status), `handoff status '${status}' is never named in SKILL.md`);
  }
  // Spelled as ONE backticked span with pipes inside — `complete | in-progress
  // | blocked | pending` — which is how SKILL.md writes it and how the order
  // stays visible. The order matters: it is the owner's, and `new-handoff.sh`
  // documents its default (`complete`) as the first of them.
  assert.match(
    skill, new RegExp(`\\*\\*\`${HANDOFF_STATUSES.join(' \\| ')}\`\\*\\*`),
    'SKILL.md no longer lists the writable handoff statuses in the owner\'s order',
  );
  for (const [, word] of skill.matchAll(/\b(two|three|four|five|six|seven|eight)\s+board\s+buckets?\b/gi)) {
    assert.equal(WORDS[word.toLowerCase()], BOARD_BUCKETS.length, `SKILL.md miscounts the board buckets`);
  }
});

test('the gate kinds and QA words the documents use are the ones the code has', () => {
  // Two different vocabularies that the documents (and this guard's first draft)
  // conflate: GATE_TYPES are the words a plan WRITES after `Gate-check:`, and
  // GATE_KINDS are the categories `--gate-kind` ANSWERS with. `manual` is a
  // type and never a kind; `human` is a kind and never a type. Both are read
  // from their own owner — scripts/gates.env is the single source the bash
  // engine and viewer/server/analysis/gates.ts already share.
  const types = new Set(
    (read('scripts/gates.env').match(/^GATE_TYPES="([^"]+)"/m)?.[1] ?? '').split(/\s+/).filter(Boolean),
  );
  assert.ok(types.size >= 8, 'GATE_TYPES did not parse out of scripts/gates.env');
  for (const doc of SESSION_DOCS()) {
    for (const m of read(doc).matchAll(/\bGate-check:\s*`?([a-z]+)/g)) {
      assert.ok(
        types.has(m[1]),
        `${doc} documents a Gate-check type '${m[1]}' that scripts/gates.env has no word for`,
      );
    }
  }
  const skill = skillText();
  for (const kind of GATE_KINDS) {
    assert.ok(skill.includes(kind), `gate kind '${kind}' is never named in the skill`);
  }
  for (const result of QA_RESULTS) {
    assert.ok(skill.includes(result), `QA result '${result}' is never named in the skill`);
  }
  for (const mode of QA_MODES) {
    if (mode === 'unknown') continue; // an internal answer, never a plan directive
    assert.ok(skill.includes(mode), `QA mode '${mode}' is never named in the skill`);
  }
});

/* ------------------------------------------------------------------ *
 * 7. The worktree story
 * ------------------------------------------------------------------ */

test('the worktree paragraph names the mirror, and no document still says a superproject gains nothing', () => {
  // `runner/worktree.ts` refuses a PLAIN linked worktree on a superproject and
  // then mounts the sub-repositories the scope names instead. Both halves must
  // survive an edit: a document that keeps only the refusal tells a session it
  // cannot have lanes it can have, and one that keeps only the mirror hides the
  // three refusals that are still real.
  const impl = read('viewer/server/runner/worktree.ts');
  for (const reason of ['has-submodules', 'root-scoped', 'scope-unmapped']) {
    assert.ok(impl.includes(reason), `worktree.ts no longer names the refusal '${reason}'`);
  }
  assert.match(impl, /MIRROR|mirror/, 'worktree.ts no longer implements a mirror');

  const planFormat = read('references/plan-format.md');
  assert.match(planFormat, /mirror/i, 'references/plan-format.md lost the mirror');

  const skill = read(MODE_PLAN);
  assert.match(
    skill, /mirror/i,
    `${MODE_PLAN} describes worktrees without naming the mirror — the stale refusal is back`,
  );
  // The exact sentence the drift wore. Pinned as a phrase because the claim is
  // the *conclusion*, and a session acts on the conclusion.
  for (const doc of [...SESSION_DOCS(), ...CLAUDE_DOCS]) {
    assert.doesNotMatch(
      read(doc), /monorepo-of-submodules plan gains nothing/i,
      `${doc} still tells a submodule plan that worktrees buy it nothing`,
    );
  }
});

test('the lane branch the documents promise is the one the code can actually create', () => {
  // `pe/<slug>/p4` is a name git cannot hold while `pe/<slug>` exists, so the
  // hyphen is load-bearing and every document that shows a lane branch shows it.
  const impl = read('viewer/server/runner/worktree.ts');
  assert.match(impl, /pe\/<slug>-p/, 'worktree.ts no longer documents the hyphenated lane branch');
  const skill = read(MODE_PLAN);
  assert.match(skill, /pe\/<slug>-p<N>/, `${MODE_PLAN} no longer shows the hyphenated lane branch`);
  assert.doesNotMatch(
    stripFences(skill).replace(/`pe\/<slug>\/p4` is impossible[^.]*\./g, ''),
    /`pe\/<slug>\/p\d`/,
    `${MODE_PLAN} shows a slash-separated lane branch as if it were creatable`,
  );
});

test('the unattended contract states the wait ceiling beside the flag it bounds (WAI-2)', () => {
  // The session was told "the supervisor RESUMES THIS SESSION when the window
  // elapses" and nothing about a ceiling, which lived only in documents a
  // session is never given — so a correct 48-hour soak was cut to eight in silence.
  const shipped = unattendedDirective('/skill/scripts', 'soak', 16);
  assert.match(shipped, /--wait-minutes <realistic-window>/);
  assert.match(shipped, new RegExp(`at most ${WAIT_MAX_PER_PHASE} waits \\(WAIT_MAX_PER_PHASE\\)`), 'the per-phase cap, by name and value');
  assert.match(shipped, new RegExp(`${DEFAULT_WAIT_BUDGET_MS / 3_600_000}\\.0 h parked in total`), 'the budget\'s value');
  assert.match(shipped, /the console default/, 'and where it came from');
  // …and what happens past it (control-tower phase 45, #59): a watched ref is
  // given what is left, and a spent budget is a park for a person, never a halt.
  assert.match(shipped, /Past what is left, a wait naming a --watch ref the console\s+can poll is given what is left/);
  assert.match(shipped, /parks on a\s+spent budget with a `budgets` errand — never a failure/);
  assert.doesNotMatch(shipped, /waiting-external-timeout/, 'no halt is promised any more');
  // The phase's own allowance is what the session reads when the plan set one.
  const planned = unattendedDirective('/skill/scripts', 'soak', 16, { budgetMs: 72 * 3_600_000, source: 'phase' });
  assert.match(planned, /72 h parked in total\s+\(this phase's `Waits on:` bullet\)/);
  // …and the COUNT a plan raised, with where it came from (control-tower phase 121, #40).
  const raised = unattendedDirective('/skill/scripts', 'soak', 16, {
    budgetMs: 72 * 3_600_000, source: 'phase', waitsMax: 9, waitsSource: 'plan',
  });
  assert.match(raised, /at most 9 waits \(the plan's `Wait count:` line\)/);
  assert.doesNotMatch(raised, /at most 4 waits/);
});

/* ------------------------------------------------------------------ *
 * 8. The closeout, the verification clock and the session count (#153)
 * ------------------------------------------------------------------ */

/**
 * Control-tower phase 89 (#153): three parts of the closeout and sizing
 * guidance disagreed with the console, and each is a sentence a session
 * EXECUTES. Mode 3 forbade `complete` on a red line and said nothing about a
 * line not run at all, so a shop plan's P66 flipped its handoff and INDEX row
 * before its last §Verification line ("owed at idle"): the board read it done
 * and its dependant queued ahead of it for two hours. SKILL.md promised a
 * §Verification command "as long as the plan needs" while the console cut one
 * at 30 minutes (vca P10's hour-long device sweep, exit 124). And the intro and
 * step 6 taught batching phases into one session, which the console never does,
 * beside no word of the context lines it does act on.
 */

/** Formatting is voice, not rule: backticks and bold are folded away, and so is line wrapping. */
const plain = (text: string): string => text.replace(/[`*]/g, '').replace(/\s+/g, ' ');

/** `body` from the first `from` up to the first `to` after it — both must be there. */
const between = (body: string, from: string, to: string): string => {
  const start = body.indexOf(from);
  const end = start < 0 ? -1 : body.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `lost the span from '${from}' to '${to}'`);
  return body.slice(start, end);
};

/** Does `a` occur within `span` characters of `b`? A rule is one sentence, not two facts a page apart. */
const near = (text: string, a: string, b: string, span = 240): boolean => {
  for (let at = text.indexOf(a); at >= 0; at = text.indexOf(a, at + 1)) {
    if (text.slice(Math.max(0, at - span), at + a.length + span).includes(b)) return true;
  }
  return false;
};

/** Mode 3 — the closeout — through step 6: its own file since measured-console phase 3. */
const mode3Section = (): string => between(read(MODE_FINISH), '# Mode 3', "## It's working if");

/** SKILL.md's account of the machinery a supervised session runs inside — the core's contract. */
const consoleSection = (): string => between(read(SKILL_CORE), '## Under Phase Console', '## Modes');

/** The plan's own words (exit criterion 9), pinned as a phrase: the claim is the conclusion. */
const ONE_PHASE = 'the console runs one phase per session; batch only by hand';

test('CO-1: `complete` and the INDEX flip come LAST — a line owed, deferred or skipped is in-progress or partial', () => {
  // The rule is stated in words two owners hold: the handoff statuses and the
  // outcome protocol's. A rule written in a word the code no longer has is the
  // same drift in another shape.
  for (const word of ['complete', 'in-progress']) {
    assert.ok((HANDOFF_STATUSES as readonly string[]).includes(word), `'${word}' is no longer a handoff status`);
  }
  assert.ok(outcomeStatuses().includes('partial'), 'phase-outcome.sh no longer accepts `partial`');

  for (const [where, body] of [
    [`${MODE_FINISH}`, mode3Section()],
    ['references/handoff-format.md', read('references/handoff-format.md')],
  ] as const) {
    const text = plain(body);
    assert.ok(text.includes('owed, deferred or skipped'), `${where} never says that a line not run is not green`);
    for (const word of ['in-progress', 'partial']) {
      assert.ok(
        near(text, 'owed, deferred or skipped', word),
        `${where}: a line owed, deferred or skipped must leave the phase \`${word}\`, in the same sentence`,
      );
    }
    assert.match(
      text, /\bcomplete\b[^.]{0,60}\bINDEX\b[^.]{0,60}\bLAST\b[^.]{0,80}every §Verification line ran green/,
      `${where} must write \`complete\` and the INDEX flip LAST, after every §Verification line ran green`,
    );
  }

  // The checklist a finishing session publishes is where the order is read at
  // the moment it applies — so its handoff step says it too.
  const checklist = between(mode3Section(), '1. VERIFY', '```');
  assert.match(
    checklist, /^3\. Write the handoff[^\n]*`complete`[^\n]*\blast\b/im,
    'Mode 3 checklist step 3 must put `complete` last',
  );
});

test('CO-2: §Verification runs on the console\'s clock — and `Verify timeout:` is shown for a device sweep', () => {
  for (const doc of SESSION_DOCS()) {
    assert.ok(
      !/as long as the plan needs/i.test(read(doc)),
      `${doc} still promises a §Verification command "as long as the plan needs"`,
    );
  }

  const surface = consoleSection();
  const text = plain(surface);
  // The default is the console's constant, not a number typed here.
  const minutes = VERIFY_TIMEOUT_MS / 60_000;
  assert.ok(
    near(text, `${minutes} minutes`, '§Verification'),
    `SKILL.md must say the console cuts a §Verification command at ${minutes} minutes unless told otherwise`,
  );

  // The example bullet, lifted out of SKILL.md itself…
  const example = /`(- \*\*Verify timeout:\*\* [^`]+)`/.exec(surface)?.[1];
  assert.ok(example, 'SKILL.md shows no `- **Verify timeout:** …` bullet');
  assert.ok(near(text, plain(example), 'device sweep'), 'the `Verify timeout:` example is given for a device sweep');

  // …is a line the console actually reads as that phase's limit, and one that
  // raises it past the default — an example under the default would teach nothing.
  const plan = parsePlan([
    '# x', '', '## Phase graph', '',
    '| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |',
    '|------:|-------|-----------|--------------------|-------|---------------|',
    '| 1 | A device sweep | — | — | r | x |', '',
    '## Phases', '', '### Phase 1 — A device sweep', example, '- **Verification:**', '  - `true`', '',
  ].join('\n'), 'x', 'docs/plans/x.md');
  const limit = verifyTimeoutFor(plan, 1);
  assert.equal(limit?.source, 'phase', `the console does not read \`${example}\` as the phase's own limit`);
  assert.ok(limit!.minutes * 60_000 > VERIFY_TIMEOUT_MS, `\`${example}\` does not raise the limit past the default`);
});

test('CO-3: one phase per session, batch only by hand — the context lines, and the measured sizing model', () => {
  const skill = read(SKILL_CORE);
  const intro = plain(between(skill, '# Phased Execution', '## Five artifacts'));
  assert.ok(intro.includes(ONE_PHASE), `the intro must say "${ONE_PHASE}"`);
  const step6 = plain(between(read(MODE_FINISH), '## Step 6', "## It's working if"));
  assert.ok(step6.includes(ONE_PHASE), `Mode 3 step 6 must say "${ONE_PHASE}"`);
  assert.ok(
    plain(between(mode3Section(), '1. VERIFY', '```')).includes(`6. Stop & hand off — ${ONE_PHASE}`),
    'the checklist\'s step 6 must say it too',
  );
  assert.ok(plain(skill).includes(FORECAST_UNIT), `SKILL.md must state the forecast's unit, ${FORECAST_UNIT}`);
  // The sentences that taught batching as the rule, exactly as they drifted.
  const BATCHING_AS_THE_RULE = [
    /several adjacent phases usually/i, /Several phases usually\s+share a session/i,
    /usually\s+several phases batched per session/i, /should share one session/i,
    /Batch \(continue in THIS session\) — the efficient default/, /Stop & hand off, or batch/,
  ];
  for (const doc of SESSION_DOCS()) {
    for (const pattern of BATCHING_AS_THE_RULE) {
      assert.ok(!pattern.test(read(doc)), `${doc} still teaches batching as what a session does: ${pattern}`);
    }
  }

  // The context lines, in the numbers the console acts on (runner/usage.ts).
  const times = (fraction: number): string => `${Number(fraction.toFixed(2))}×`;
  const wrap = times(CONTEXT_WRAPUP_FRACTION);
  const checkpoint = times(CONTEXT_CHECKPOINT_FRACTION);
  const fresh = times(CONTEXT_WRAPUP_FRACTION - RESUME_WRAPUP_MARGIN);
  const surface = plain(consoleSection());
  assert.ok(near(surface, wrap, 'wrap up'), `SKILL.md must state the ${wrap} context wrap-up`);
  // What the wrap-up asks for is what the console's own notice asks for.
  const declared = /partial --reason \w+/.exec(contextWrapupNotice(600_000, CONTEXT_WINDOW_1M))?.[0];
  assert.ok(declared, 'the wrap-up notice no longer asks for a `partial` declaration');
  assert.ok(near(surface, declared, wrap), `SKILL.md's ${wrap} wrap-up must ask for \`${declared}\``);
  assert.ok(near(surface, checkpoint, 'checkpoints'), `SKILL.md must state the ${checkpoint} checkpoint`);
  assert.ok(near(surface, fresh, 'FRESH'), `SKILL.md must state that a session ended at or past ${fresh} boards FRESH`);
  // …and the documented line is where the resume policy really turns: a warm
  // session on the same account, ended at it, is boarded fresh; just under, resumed.
  const endedAt = (context: number) => resumePolicy({
    tokens: [{
      ...newTokenCounters(), lastContext: context, mode: 'phase', sessionId: 's', resumed: false,
      model: 'opus[1m]', window: CONTEXT_WINDOW_1M, account: 'default', endedAt: '2026-09-26T00:00:00.000Z',
    }],
  }, 's', { now: Date.parse('2026-09-26T00:01:00.000Z'), paying: 'default' });
  const line = Math.round(Number(fresh.slice(0, -1)) * CONTEXT_WINDOW_1M);
  assert.deepEqual(
    [endedAt(line).choice, endedAt(line).reason], ['fresh', 'context-wrapup'],
    `a session ended at ${fresh} of its window is not boarded fresh — the documented line is not the policy's`,
  );
  assert.equal(endedAt(line - 10_000).choice, 'resume', `a warm session just under ${fresh} is not resumed`);

  // references/sizing.md carries the measured model (phase 59's), and nothing
  // in it weighs a session at a multiple of its phases' weight any more.
  const sizingDoc = read('references/sizing.md');
  assert.ok(plain(sizingDoc).includes(ONE_PHASE), `references/sizing.md must say "${ONE_PHASE}"`);
  assert.match(sizingDoc, /### The session model: a floor paid once, plus a slope/, 'sizing.md lost the session model');
  const sizing = loadSizing(`${root}scripts`);
  assert.equal(
    sizing.targetPct, CONTEXT_WRAPUP_FRACTION * 100,
    'the share of the window sizing.env sizes a session to is not the console\'s own wrap-up line',
  );
  // What one 1M-window session holds, from the shipped model — the number the
  // file quotes wherever it says how much weight fits.
  const model = shippedContextModel(sizing);
  const fits = Math.round(((CONTEXT_WINDOW_1M * sizing.targetPct) / 100 - model.floor) / model.slope / 1000);
  const quoted = [...sizingDoc.matchAll(/(?:≈|about )(\d+)K of weight/g)].map((m) => Number(m[1]));
  assert.ok(quoted.length > 0, 'sizing.md never says how much weight one session holds');
  for (const k of quoted) {
    assert.equal(k, fits, `sizing.md says ${k}K of weight fits a session; the model says ${fits}K`);
  }
  // The one place the old multiple may appear is the sentence that says it was replaced.
  const current = sizingDoc.replace(/The model it replaced — "[^"]*" —/g, '');
  assert.ok(
    !/≈\s*600K real/.test(current),
    'the budget table still converts ~200K of weight into 600K of real context',
  );
  assert.ok(
    !/≈\s*~?600K real/.test(read('scripts/sizing.env')),
    'scripts/sizing.env still rates BUDGET_BIG as ~600K of real context — the multiple phase 59 retired',
  );
  assert.ok(
    !/~?3\s*×\s*(?:the\s+)?(?:summed\s+)?weight/i.test(current),
    'sizing.md still weighs a session at 3 × its weight outside the sentence that retires it',
  );
});

/* ------------------------------------------------------------------ *
 * SK — the waiting guidance says what the console does (control-tower
 * phase 88, #152). The skill told sessions to wait in ways the console
 * punishes: a nudge "after five minutes" the console gives at ten, a park
 * "far longer" that is 45 minutes, nothing on what a `cmd:` ref may hold, no
 * way to wait on a sibling phase, and a limit ("at most 12 runs") the watch
 * clock no longer has. Every number below is read from the code.
 * ------------------------------------------------------------------ */

/** A duration the way the documents say one. */
const inMinutes = (ms: number): string => `${ms / 60_000} minutes`;

/** The script index's entry for `phase-outcome.sh` (it moved out of SKILL.md §Helper scripts). */
const outcomeEntry = (): string =>
  between(read(SCRIPT_INDEX), '- `scripts/phase-outcome.sh <slug> <N>', '- `scripts/decisions.sh');

/**
 * The watch schemes a text documents, asked of the console's own parser: every
 * backticked `<scheme>:…` sample, its placeholders filled, is handed to
 * `parseWatchRef`, and what comes back is the scheme the console reads it as.
 * A sample the parser refuses documents nothing.
 */
const documentedSchemes = (text: string): Set<string> => {
  const fill: Record<string, string> = {
    repo: 'acme/web', 'owner/repo': 'acme/web', id: '17843290511', n: '4', ISO8601: '2026-09-27T06:00:00Z',
    ISO: '2026-09-27T06:00:00Z', slug: 'demo', phase: '3', N: '3', command: '/usr/bin/true',
    host: 'build-box', unit: 'nightly-build.service',
  };
  const kinds = new Set<string>();
  // Every scheme's prefix (`gh-run` and `gh-pr` are both `gh:`), so a new
  // scheme is looked for the day it ships.
  const prefixes = [...new Set(WATCH_SCHEMES.map((scheme) => scheme.replace(/-.*/, '')))];
  const sampled = new RegExp(`\`((?:${prefixes.join('|')}):[^\`]+)\``, 'g');
  for (const [, sample] of text.matchAll(sampled)) {
    const target = parseWatchRef(sample!.replace(/<([^<>]+)>/g, (whole, name: string) => fill[name] ?? whole));
    if (target) kinds.add(target.kind);
  }
  return kinds;
};

test('SK-1: the nudge and the park on a session\'s own job are stated in the console\'s numbers, by name', () => {
  const text = plain(consoleSection());
  const nudge = inMinutes(localNudgeAfterMs(STALL_DEFAULTS.stallExternalWaitMs));
  const park = inMinutes(STALL_LOCAL_JOB_MS);
  assert.ok(near(text, nudge, 'nudge'), `SKILL.md must say a wait on your own job is nudged at ${nudge}`);
  assert.ok(near(text, park, 'parks the phase'), `SKILL.md must say that wait parks the phase at ${park}`);
  assert.ok(near(text, park, 'stallLocalJobMs'), 'the park names the setting that moves it');
  for (const doc of SESSION_DOCS()) {
    const body = plain(read(doc));
    assert.ok(!/after five minutes draws one nudge/i.test(body), `${doc} still nudges a wait on your own job at five minutes`);
    assert.ok(!/cannot place\s+far longer parks/i.test(body), `${doc} still parks it "far longer", with no number`);
  }
});

test('SK-2: never background a long suite and wait on it in-turn — record proofs, leave long lines to §Verification, declare the wait before the park', () => {
  const text = plain(consoleSection());
  const park = inMinutes(STALL_LOCAL_JOB_MS);
  assert.ok(
    near(text, 'never start a long suite in the background and wait on it in-turn', park),
    'SKILL.md must forbid backgrounding a long suite and waiting on it in-turn, beside the park it earns',
  );
  assert.ok(near(text, 'Record the proofs you already have', 'leave the long lines to §Verification'),
    'SKILL.md must say what to do instead: record proofs, leave long lines to §Verification');
  assert.ok(near(text, 'declare waiting-external with a --watch ref', `BEFORE ${park}`),
    `SKILL.md must say an unavoidable wait is declared with a watch BEFORE ${park}`);
});

test('SK-3: a cmd: probe is self-contained, phase: waits on a sibling, verify: on your own red lines — and every scheme the console parses is documented', () => {
  const skill = plain(outcomeEntry());
  const limit = `${WATCH_REF_MAX.toLocaleString('en-US')} characters`;
  for (const rule of ['absolute paths', 'no shell variables', 'no cd', 'exit 0 only when the thing has happened']) {
    assert.ok(near(skill, 'self-contained', rule), `the phase-outcome.sh entry must say a cmd: probe has ${rule}`);
  }
  assert.ok(near(skill, limit, 'never cuts'), `the entry must state the ${limit} limit and that nothing is cut`);
  assert.ok(near(skill, 'phase:<slug>/<N>', 'sibling'), 'phase: must be named as the way to wait on a sibling');
  assert.ok(near(skill, 'phase:<slug>/<N>', 'grep'), 'phase: must be preferred over a cmd: grep of a handoff');
  assert.ok(near(skill, 'verify:<slug>/<N>', 'red'), 'verify: must be named for your own red lines');
  // The console section's rule 5 carries the same two, where a waiting session reads first.
  const rule5 = plain(consoleSection());
  assert.ok(near(rule5, 'phase:<slug>/<N>', 'sibling'), 'the waiting rules must name phase: for a sibling');

  // Every scheme the console parses, in both places a session looks it up.
  for (const [where, text] of [[`${SCRIPT_INDEX} §phase-outcome.sh`, outcomeEntry()], ['references/plan-format.md', read('references/plan-format.md')]] as const) {
    const documented = documentedSchemes(text);
    for (const scheme of WATCH_SCHEMES) {
      assert.ok(documented.has(scheme), `${where} documents no ${scheme} ref the console would parse`);
    }
  }
  // The plan-format table says what lands AND what un-lands a phase: ref.
  const table = plain(between(read('references/plan-format.md'), '| Ref | Lands when |', '\n\n'));
  assert.ok(near(table, 'phase:', 'reopened'), 'the watch-ref table must say a re-opened phase un-lands its phase: ref');
});

test('SK-4: the stale limits are gone — no "at most 12 runs", no wait that ends in a halt, no ref cut at 200', () => {
  for (const doc of SESSION_DOCS()) {
    const body = plain(read(doc));
    assert.ok(!/at most 12 runs/i.test(body), `${doc} still caps a cmd: watch at 12 runs`);
    assert.ok(!/waiting-external-timeout/.test(body),
      `${doc} still names the waiting-external-timeout halt — a spent wait budget parks for a person`);
    assert.ok(!/\b200 char/i.test(body) && !/cut(?:s)? (?:at|to) 200\b/i.test(body),
      `${doc} still says a watch ref is cut at 200 characters`);
  }
  // …and the script refuses what the skill forbids, rather than cutting it.
  assert.ok(near(plain(outcomeEntry()), 'exits 2', '$'), 'the entry must say a `$` in a cmd: ref exits 2');
});

test('OD-9 (control-tower phase 131, #208): references/console-surface.md says what the code does — the four sentences the owner-desk audit caught', async () => {
  const doc = read('references/console-surface.md').replace(/[`*]/g, '').replace(/\s+/g, ' ');
  const { agentClassOf } = await import('../server/api/actor.ts');
  const { pinnedNotesBlock } = await import('../server/runner/runner-core.ts');
  const { PRESS_DOORS } = await import('../shared/door-model.js');

  // 1. stdin: the runner closes it at the first result, so the doc may not promise it is held open.
  assert.doesNotMatch(doc, /A supervised phase holds its stdin open/, 'the runner closes stdin at the first result');
  assert.match(doc, /keeps its stdin open until its first completed turn/);
  assert.match(read('viewer/server/runner/spawn.ts'), /stdin/, 'the file the doc names is where stdin is handled');

  // 2. `btw` is `cli`: it names itself, and the actor reads that name as the CLI's.
  assert.match(doc, /via is cli for phase-console and btw, which name themselves in their User-Agent/);
  const userAgent = /-A '([^']+)'/.exec(read('bin/btw'))?.[1] ?? '';
  assert.equal(agentClassOf(userAgent), 'cli', 'bin/btw sends a User-Agent the actor reads as the CLI');

  // 3. A script's label is a label: the doc names the door that decides, and every word of it.
  assert.doesNotMatch(doc, /A message a script sent is recorded as the script's, never as the operator's/,
    'a body may say `by: operator`; the door, not the label, is what the console now trusts');
  assert.match(doc, /A label is never who pressed: pressDoor is/);
  assert.match(doc, /A script that says by: operator is recorded local, with its label/);
  const proved = ['session', 'device', 'local'];
  for (const door of proved) {
    assert.ok((PRESS_DOORS as readonly string[]).includes(door), door);
    assert.match(doc, new RegExp(`${door} for |else ${door}`), `the doc says how the ${door} door is proved`);
  }

});

test('EC9 (control-tower phase 148, #208): `phase-console owner status|enroll|lock` exist in both trees\' bins, and USAGE\'s pair names them', async () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const verbs = ['status', 'enroll', 'lock'];
  const module = read('bin/owner-verb.mjs');
  for (const verb of verbs) assert.match(module, new RegExp(`word === '${verb}'`), `owner-verb.mjs answers ${verb}`);
  // In the free tree `bin/phase-console.mjs` IS the override, and `free/` does not ship.
  const bins = ['bin/phase-console.mjs'];
  for (const bin of bins) {
    assert.match(read(bin), /args\[0\] === 'owner'[\s\S]{0,240}bin', 'owner-verb\.mjs'[\s\S]{0,120}ownerVerb\(args\.slice\(1\)/, `${bin} dispatches owner`);
  }
  for (const usage of ['USAGE.md', 'USAGE.fa.md']) {
    const text = read(usage);
    for (const verb of verbs) assert.match(text, new RegExp(`phase-console owner ${verb}`), `${usage} names owner ${verb}`);
  }
  // The verb answers from the real CLI, with no console needed.
  const { execFileSync } = await import('node:child_process');
  const help = execFileSync(process.execPath, [fileURLToPath(new URL('../../bin/phase-console.mjs', import.meta.url)), 'owner', '--help'], { encoding: 'utf8' });
  for (const verb of verbs) assert.match(help, new RegExp(`\\b${verb}\\b`), `owner --help names ${verb}`);
});

test('control-tower phase 149 (#212): `phase-console grants list|revoke|revoke-all` exist in both trees\' bins, and USAGE\'s pair names them', async () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const verbs = ['list', 'revoke', 'revoke-all'];
  const module = read('bin/grants-verb.mjs');
  for (const verb of verbs) assert.match(module, new RegExp(`word === '${verb}'`), `grants-verb.mjs answers ${verb}`);
  // In the free tree `bin/phase-console.mjs` IS the override, and `free/` does not ship.
  const bins = ['bin/phase-console.mjs'];
  for (const bin of bins) {
    assert.match(read(bin), /args\[0\] === 'grants'[\s\S]{0,240}bin', 'grants-verb\.mjs'[\s\S]{0,120}grantsVerb\(args\.slice\(1\)/, `${bin} dispatches grants`);
  }
  for (const usage of ['USAGE.md', 'USAGE.fa.md']) {
    const text = read(usage);
    for (const verb of verbs) assert.match(text, new RegExp(`phase-console grants ${verb}`), `${usage} names grants ${verb}`);
  }
  const { execFileSync } = await import('node:child_process');
  const help = execFileSync(process.execPath, [fileURLToPath(new URL('../../bin/phase-console.mjs', import.meta.url)), 'grants', '--help'], { encoding: 'utf8' });
  for (const verb of verbs) assert.match(help, new RegExp(`\\b${verb}\\b`), `grants --help names ${verb}`);
});


/* ------------------------------------------------------------------ *
 * A person's turn, from the session's side (control-tower phase 140)
 *
 * `references/turn.md` is the detail of SKILL.md's Mode 2 rule. It names every word of the
 * vocabularies a declaration is held to — reasons, kinds, proof types, the guard's rules and exits,
 * the guide's limits, the doors — so each is asserted against its owner here, and every flag the
 * declaration takes is one the script implements, both ways.
 * ------------------------------------------------------------------ */

/** The row of a markdown table whose first cell is `name` in backticks, or undefined. */
const rowOf = (body: string, name: string): string | undefined =>
  body.split('\n').find((line) => line.startsWith(`| \`${name}\` |`));

/** The backticked words of one table cell, in order. */
const ticked = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

/** The flags of phase-outcome.sh that are not a person's turn — a ruling, a proof, progress, a wait. */
const NOT_TURN_FLAGS = new Set([
  '--by', '--cost-if-wrong', '--done', '--exit', '--for', '--in', '--kind', '--label', '--of', '--remember',
  '--until', '--wait-minutes', '--watch',
]);

test('references/turn.md agrees with the code — reasons, kinds, proofs, the guard, the guide, the doors (phase 140)', async () => {
  const turn = read('references/turn.md');
  const {
    WHY_PERSON, REASON_META, KIND_REASONS, PROOF_TYPES, GUARD_RULES, GUARD_REFUSAL_EXIT, G5_SENTENCE,
    GRANT_SCOPES, HOST_COMMANDS, VERDICTS,
  } = await import('../shared/turn-model.js');
  const { HUMAN_STEP_KINDS } = await import('../shared/human-step-model.js');
  const { GUIDE_MAX_STEPS, GUIDE_MAX_BYTES, GUIDE_HEADINGS } = await import('../shared/guide-grammar.js');
  const { PRESS_DOORS, AUTHORITY_VERBS } = await import('../shared/door-model.js');
  const kindReasons = KIND_REASONS as Record<string, readonly string[]>;
  /** One `## ` section of the reference — the reasons and the kinds share two names, so each table is read in its own. */
  const part = (heading: string): string => {
    const at = turn.indexOf(`\n## ${heading}\n`);
    assert.ok(at >= 0, `references/turn.md has a section "## ${heading}"`);
    const next = turn.indexOf('\n## ', at + 4);
    return turn.slice(at, next < 0 ? undefined : next);
  };

  // Every reason: its row, the label the page draws, and an example its own kind allows.
  for (const why of WHY_PERSON) {
    const row = rowOf(part('The reasons'), why);
    assert.ok(row, `references/turn.md has a row for the reason ${why}`);
    assert.ok(row.includes(REASON_META[why].label), `the ${why} row says "${REASON_META[why].label}"`);
    assert.ok(row.includes(`--why ${why}`), `the ${why} row carries an example declaring --why ${why}`);
    const kind = /--act\b/.test(row) ? 'operator-act' : /--step ([a-z-]+)/.exec(row)?.[1];
    assert.ok(kind && kindReasons[kind]?.includes(why), `the ${why} example's kind (${kind}) allows ${why}`);
  }
  // Every kind: its row in the template table, with exactly the reasons the kind allows, default first.
  for (const kind of HUMAN_STEP_KINDS) {
    const row = rowOf(part('A template per kind'), kind);
    assert.ok(row, `references/turn.md has a template row for the kind ${kind}`);
    assert.deepEqual(ticked(row.split('|')[2]), [...kindReasons[kind]], `the ${kind} row lists its reasons in order`);
  }
  for (const type of PROOF_TYPES) assert.ok(turn.includes(`\`${type}\``), `references/turn.md names the proof type ${type}`);
  for (const verdict of VERDICTS) assert.ok(turn.includes(`\`${verdict}\``), `references/turn.md names the verdict ${verdict}`);
  // The guard: every rule a row, the refusal's exit, G5's own words, and the other exits.
  for (const rule of GUARD_RULES) assert.ok(turn.includes(`| ${rule} |`), `references/turn.md has a row for ${rule}`);
  for (const rule of ['G4', 'G5']) {
    const row = turn.split('\n').find((line) => line.startsWith(`| ${rule} |`))!;
    assert.ok(row.split('|').map((c) => c.trim()).includes(String(GUARD_REFUSAL_EXIT)), `the ${rule} row says exit ${GUARD_REFUSAL_EXIT}`);
  }
  assert.ok(turn.includes(G5_SENTENCE.split(':')[0]), 'references/turn.md quotes G5 in its own words');
  for (const exit of [0, 2, 3, GUARD_REFUSAL_EXIT]) assert.ok(turn.includes(`**${exit}**`), `references/turn.md states exit ${exit}`);
  // The guide grammar's limits and headings.
  assert.match(turn, new RegExp(`At most ${GUIDE_MAX_STEPS} steps and ${GUIDE_MAX_BYTES / 1024} KB`));
  for (const heading of Object.values(GUIDE_HEADINGS)) assert.ok(turn.includes(`## ${heading}`), `references/turn.md shows ## ${heading}`);
  for (const field of ['Expect:', 'Warning:', 'Link:']) assert.ok(turn.includes(field), `references/turn.md shows ${field}`);
  // The doors and the authority verbs; the scopes; the never list's host commands.
  for (const door of PRESS_DOORS) assert.ok(rowOf(part('The doors'), door), `references/turn.md has a row for the door ${door}`);
  for (const verb of AUTHORITY_VERBS) assert.ok(turn.includes(`\`${verb}\``), `references/turn.md names the authority verb ${verb}`);
  for (const scope of GRANT_SCOPES) assert.ok(turn.includes(`\`${scope}\``), `references/turn.md names the scope ${scope}`);
  for (const command of HOST_COMMANDS) assert.ok(turn.includes(`\`${command}\``), `references/turn.md names \`${command}\``);
});

test('references/turn.md names every flag of a person\'s turn, and none the script lacks (phase 140)', async () => {
  const { scriptFlags } = await import('./script-flags.ts');
  const turn = read('references/turn.md');
  const flags = scriptFlags(read('scripts/phase-outcome.sh'));
  const missing = [...flags].filter((flag) => !NOT_TURN_FLAGS.has(flag) && !turn.includes(flag)).sort();
  assert.deepEqual(missing, [], `phase-outcome.sh takes these and references/turn.md never says so:\n  ${missing.join('\n  ')}`);
  for (const flag of NOT_TURN_FLAGS) assert.ok(flags.has(flag), `NOT_TURN_FLAGS names ${flag}, which phase-outcome.sh no longer takes`);
  const console = new Set([...read('viewer/server/config.ts').matchAll(/arg === '(--[a-z][a-z0-9-]*)'/g)].map((m) => m[1]));
  const invented = [...new Set(turn.match(/--[a-z][a-z0-9-]*/g) ?? [])].filter((flag) => !flags.has(flag) && !console.has(flag));
  assert.deepEqual(invented, [], `references/turn.md names flags nothing implements: ${invented.join(' ')}`);
});

test('Mode 2\'s rule for a person\'s turn says the four things, and a denied tool is never pressed past (phase 140)', () => {
  const mode2 = read(MODE_START);
  const start = mode2.indexOf("**A person's turn is a human step, not prose.**");
  assert.ok(start >= 0, `${MODE_START} has the person's-turn rule`);
  const rule = mode2.slice(start, mode2.indexOf('**An unrelated problem**', start)).replace(/\s+/g, ' ');
  for (const needle of [
    '`references/turn.md`', '--why', '--guide', '--lang', '**Guide language:**', '--proof-words', 'handled --what', 'exit 4',
  ]) assert.ok(rule.includes(needle), `${MODE_START}'s person's-turn rule names ${needle}`);
  const skill = read(SKILL_CORE);
  const denied = /- \*\*A denied tool is a decision, not a failure\.\*\*[\s\S]*?(?=\n- \*\*)/.exec(skill)?.[0] ?? '';
  assert.ok(denied, 'SKILL.md keeps its denied-tool bullet');
  assert.match(denied, /console-forge/, 'the denied-tool bullet says the session never presses its own console');
  assert.match(denied, /references\/turn\.md/, 'the denied-tool bullet points at the permission block');
});

test('conventions, plan-format and the template carry Your turn as the code reads it (phase 140)', () => {
  const conventions = read('references/conventions.md');
  const turn = conventions.slice(conventions.indexOf("## A person's turn"), conventions.indexOf('\n## ', conventions.indexOf("## A person's turn") + 4));
  assert.ok(turn.includes('`references/turn.md`'), "conventions §A person's turn points at references/turn.md");
  assert.doesNotMatch(turn.replace(/\s+/g, ' '), /push naming \*Open\* and \*I did it\*/, 'a turn\'s push names its buttons by kind since phase 138');
  assert.doesNotMatch(turn.replace(/\s+/g, ' '), /the person types it where the step opens/, 'the console never takes a secret since phase 133');
  assert.ok(read('references/plan-format.md').includes('**Guide language:**'), 'plan-format.md documents the Guide language line');
  const template = read('templates/plan.md');
  assert.match(template, /Human step:\*\*[^\n]*· why: /, "the template's Human step example carries a why:");
  assert.match(template, /Guide language:/, 'the template offers the Guide language line');
});

test('turn-by-turn phase 12: the references and SKILL.md document what 7.1 gave a plan and a session — guide files, the three keys, the errands table, F41–F43 and run requests', async () => {
  const { RUN_ACTS } = await import('../shared/verb-model.js');
  const graph = read('scripts/phase-graph.sh');
  // The three ids and their names, read from the lint's own printf lines.
  const lint = (id: string) => {
    const line = graph.split('\n').find((l) => l.includes('printf') && l.includes(id));
    const name = line && /([a-z]+(?:-[a-z]+){2,}) —/.exec(line)?.[1];
    assert.ok(name, `phase-graph.sh prints ${id} by name`);
    return name!;
  };
  const ids = { F41: lint('F41'), F42: lint('F42'), F43: lint('F43') };
  const docs = {
    'references/turn.md': read('references/turn.md'),
    'references/plan-format.md': read('references/plan-format.md'),
    'the skill (core, modes, script index)': skillText(),
  };
  for (const [file, text] of Object.entries(docs)) {
    for (const [id, name] of Object.entries(ids)) {
      assert.ok(text.includes(id), `${file} names ${id}`);
      assert.ok(text.includes(name), `${file} names ${id} as \`${name}\``);
    }
    for (const key of ['guide:', 'options:', 'recommended:', 'deadline:', '## Operator errands']) {
      assert.ok(text.includes(key), `${file} documents \`${key}\``);
    }
    assert.ok(/--needs run --run-act/.test(text), `${file} documents \`--needs run --run-act\``);
  }
  // The run acts are listed where a session reads how to ask for one.
  for (const act of RUN_ACTS) {
    assert.ok(docs['references/turn.md'].includes(`\`${act}\``), `references/turn.md names the run act ${act}`);
  }
  assert.ok(read('references/conventions.md').includes('`run` with `--run-act <act>`'), 'conventions lists `run` among the blocker short forms');
});

test('steady-console phase 23, #511: F54 errand-due-missing is the engine\'s, catalogued, and the references say it', () => {
  const graph = read('scripts/phase-graph.sh');
  const line = graph.split('\n').find((l) => l.includes('printf') && l.includes('F54'));
  assert.ok(line && line.includes('errand-due-missing'), 'phase-graph.sh prints F54 by name');
  assert.ok(/_advise F54 errand_due_advisories/.test(graph), 'F54 rides the advisory family, never the gate');
  assert.match(read('scripts/lints.env'), /^F54 errand-due-missing advisory$/m, 'lints.env catalogues F54 as an advisory');
  for (const file of ['references/plan-format.md', 'references/scripts.md']) {
    const text = read(file);
    assert.ok(text.includes('F54') && text.includes('errand-due-missing'), `${file} names F54 as \`errand-due-missing\``);
  }
  assert.ok(read('references/plan-format.md').includes('due: phase:<slug>/N'), 'plan-format.md says the fix for an after-row');
});

/* ------------------------------------------------------------------ *
 * The lean skill's shape (measured-console phase 3): a core a session holds whole, a file per mode
 * that a re-attach after compaction keeps whole, the catalogue behind the engine's own --help.
 * ------------------------------------------------------------------ */

/** The size Claude Code keeps whole when it re-attaches a skill file after compaction (5,000 tokens). */
const MODE_FILE_CEILING = 20_480;
const CORE_CEILING = 16_384;
const CORE_LINES = 500;
const DESCRIPTION_CEILING = 1_536;

test('the core fits its ceilings: 16 KB, 500 lines, a description under 1,536 characters', () => {
  const core = read(SKILL_CORE);
  assert.ok(Buffer.byteLength(core) <= CORE_CEILING, `SKILL.md is ${Buffer.byteLength(core)} bytes; the ceiling is ${CORE_CEILING}`);
  const lines = core.split('\n').length - (core.endsWith('\n') ? 1 : 0);
  assert.ok(lines <= CORE_LINES, `SKILL.md is ${lines} lines; the ceiling is ${CORE_LINES}`);
  const description = /^description: "(.*)"$/m.exec(core)?.[1] ?? '';
  assert.ok(description.length > 0, 'SKILL.md carries a quoted description');
  assert.ok(description.length <= DESCRIPTION_CEILING, `the description is ${description.length} characters; the ceiling is ${DESCRIPTION_CEILING}`);
  // Each mode is a pointer in the core: the file it lives in, by name.
  for (const file of MODE_FILES) assert.ok(core.includes(`\`${file}\``), `SKILL.md never points at ${file}`);
  assert.ok(core.includes(`\`${SCRIPT_INDEX}\``), `SKILL.md never points at ${SCRIPT_INDEX}`);
});

test('each mode file fits a compaction re-attach, names its mode, and says what to do first', () => {
  for (const [file, mode] of [[MODE_PLAN, 1], [MODE_START, 2], [MODE_FINISH, 3]] as const) {
    const body = read(file);
    assert.ok(Buffer.byteLength(body) <= MODE_FILE_CEILING, `${file} is ${Buffer.byteLength(body)} bytes; the ceiling is ${MODE_FILE_CEILING}`);
    assert.match(body, new RegExp(`^# Mode ${mode} — `), `${file} opens on its mode's heading`);
    assert.match(body.split('\n').slice(1, 6).join('\n'), /\*\*First:\*\*/, `${file} begins with what to do first`);
    assert.match(body, /^## It's working if$/m, `${file} ends on what "working" looks like`);
  }
});

test('no reference names a viewer/ path — a session needs the rule, not the console\'s source tree', () => {
  for (const doc of referenceDocs()) {
    const hits = read(doc).split('\n').map((line, i) => [i + 1, line] as const).filter(([, line]) => line.includes('viewer/'));
    assert.deepEqual(hits.map(([n]) => `${doc}:${n}`), [], `${doc} names viewer/ paths`);
  }
});

test('every --help line of the engine has a home in the script index', () => {
  const help = execFileSync(vettedBash(), [`${root}scripts/phase-graph.sh`, '--help'], { encoding: 'utf8' });
  const modes = [...help.matchAll(/^ {2}(--[a-z][a-z0-9-]*)/gm)].map((m) => m[1]);
  assert.ok(modes.length >= 50, `parsed only ${modes.length} modes out of --help`);
  const index = read(SCRIPT_INDEX);
  const missing = modes.filter((mode) => !index.includes(`\`${mode}`));
  assert.deepEqual(missing, [], `${SCRIPT_INDEX}'s phase-graph.sh entry never names these --help modes`);
});

test('the core and the mode files steer by target, not prohibition: under 0.5 lines with "never" per KB', () => {
  const docs = [SKILL_CORE, ...MODE_FILES];
  const text = docs.map((doc) => read(doc)).join('\n');
  const lines = text.split('\n').filter((line) => /never/i.test(line)).length;
  const perKb = (lines * 1024) / Buffer.byteLength(text);
  assert.ok(perKb < 0.5, `${lines} lines with "never" over ${Buffer.byteLength(text)} bytes is ${perKb.toFixed(2)} per KB`);
});
