/**
 * Whose problem a red post-finish lint is — #225's rule, widened (steady-console
 * phase 4, #510).
 *
 * `validate.sh` lints the WHOLE plan, so the verdict a finishing phase reads
 * counts every phase's handoff. #225 exempted one shape of someone else's
 * problem — a sibling still live between scaffolding its handoff `complete` and
 * writing the body — and charged the finishing phase for everything else. So a
 * green, verified phase was still marked `failed`, charged and halted for
 * another phase's handoff whose lock had lapsed, or for a live sibling's
 * `in-progress` handoff missing its boot section (#510: phase 6 of a run failed
 * over phases 3's and 5's handoffs, and phase 8's finish an hour earlier was not
 * charged for the same line).
 *
 * The rule now: the verdict's COUNTED lines split three ways —
 *   - `own`: a handoff problem of the finishing phase (`handoff-scaffold-complete`
 *     naming it, or a `✗ phase-NN-….md:` line about its file);
 *   - `others`: another phase's handoff problems, by phase, each with `live`
 *     (that lane is mid-write, #225's shape) — that phase's warning, never this
 *     one's failure;
 *   - `structure`: every other counted line, plus any count the lines do not
 *     account for — the conservative side.
 * The phase is charged when `own` or `structure` is not empty.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseHandoff } from '../parse/handoff.ts';
import { readLock } from '../store.ts';

/** How many problem lines a halt and a record keep (#487), and how long each may be. */
export const LINT_KEPT_LINES = 20;
export const LINT_KEPT_CHARS = 300;

/**
 * How long a red post-finish lint waits for the console's lock mirrors to
 * settle before its second read (#487) — the second read runs then whatever
 * the mirrors are doing.
 */
export const LINT_REREAD_WAIT_MS = 30_000;

/** The phase a problem line is about: the lint's `phase N: …`, validate's `✗ phase-NN-….md: …`. */
export function issuePhaseOf(line: string): number | undefined {
  const text = line.trim().replace(/^[✗⚠]\s*/, '');
  const lint = /^phase (\d+):/.exec(text);
  if (lint) return Number(lint[1]);
  const file = /^phase-(\d+)[^\s:]*\.md:/.exec(text);
  return file ? Number.parseInt(file[1]!, 10) : undefined;
}

/**
 * The phase whose HANDOFF a counted line is about — the lint's
 * `phase N: handoff-scaffold-complete …` or validate's `✗ phase-NN-….md: …` —
 * else undefined: every other line is about the plan.
 */
export function handoffProblemPhase(line: string): number | undefined {
  const text = line.trim();
  const scaffold = /^phase (\d+): handoff-scaffold-complete\b/.exec(text);
  if (scaffold) return Number(scaffold[1]);
  const file = /^✗\s*phase-(\d+)[^\s:]*\.md:/.exec(text);
  return file ? Number.parseInt(file[1]!, 10) : undefined;
}

/** A line printed beside the verdict that it never counts: an advisory (`F15 phase 3: …`) or a warning (`⚠ …`). */
function advisory(line: string): boolean {
  return /^F\d+\b/.test(line) || /^⚠/.test(line);
}

/** Another phase's handoff problems, as the finishing phase's lint read them. */
export type SiblingProblems = { phase: number; live: boolean; lines: string[] };

/** `lintCharge`'s answer — see the module comment. */
export type LintCharge = {
  own: string[];
  others: SiblingProblems[];
  structure: string[];
  /** Every counted line, the charged ones first (own, structure), then the others' by phase — the halt's order. */
  counted: string[];
  /** `own` or `structure` is not empty. */
  charged: boolean;
};

/**
 * Split a red verdict's counted lines into this phase's, the plan's and the
 * other phases' (#510). `lint.summary` is `readLint`'s verdict line, whose count
 * every line is accounted for against; `halfWritten(M)` answers whether phase
 * M's lane is live and its handoff still the scaffold (#225's `live`).
 *
 * Which lines are counted: a `VALIDATE FAIL` counts its `✗` lines; a
 * `LINT FAIL` counts its issue lines, which it prints last, just above the
 * verdict, after the advisories it never counts. A verdict whose count cannot
 * be read — or a count the lines fall short of — charges the difference.
 */
export function lintCharge(
  lint: { summary: string; issues: readonly string[] },
  phase: number,
  halfWritten: (sibling: number) => boolean,
): LintCharge {
  const handoffs = /^VALIDATE FAIL: .* — (\d+) handoff problem/.exec(lint.summary);
  const structural = /^LINT FAIL: .* \((\d+) issue/.exec(lint.summary);
  const count = handoffs ? Number(handoffs[1]) : structural ? Number(structural[1]) : null;
  const lines = lint.issues.map((line) => line.trim()).filter((line) => line && !advisory(line));
  const candidates = handoffs ? lines.filter((line) => line.startsWith('✗')) : lines;
  const counted = count !== null && candidates.length > count ? candidates.slice(candidates.length - count) : candidates;

  const own: string[] = [];
  const structure: string[] = [];
  const byPhase = new Map<number, string[]>();
  for (const line of counted) {
    const owner = handoffProblemPhase(line);
    if (owner === undefined) structure.push(line);
    else if (owner === phase) own.push(line);
    else byPhase.set(owner, [...(byPhase.get(owner) ?? []), line]);
  }
  if (count === null) {
    structure.push(`the verdict names no count the console can account for: ${lint.summary || '(no verdict line)'}`);
  } else if (counted.length < count) {
    structure.push(`${count - counted.length} problem(s) the verdict counted but no line named: ${lint.summary}`);
  }
  // A red verdict that names nothing at all (a count of 0) is not anybody
  // else's to excuse: the plan's, and charged.
  if (!own.length && !structure.length && !byPhase.size) {
    structure.push(`the verdict is red and names no problem: ${lint.summary || '(no verdict line)'}`);
  }
  const others = [...byPhase.entries()]
    .sort(([a], [b]) => a - b)
    .map(([sibling, siblingLines]) => ({ phase: sibling, live: halfWritten(sibling), lines: siblingLines }));
  return {
    own,
    others,
    structure,
    counted: [...own, ...structure, ...others.flatMap((sibling) => sibling.lines)],
    charged: own.length > 0 || structure.length > 0,
  };
}

/** The lines a halt and a record keep (#487): at most `LINT_KEPT_LINES`, each cut to `LINT_KEPT_CHARS`. */
export function keptLintLines(lines: readonly string[]): string[] {
  return lines.slice(0, LINT_KEPT_LINES)
    .map((line) => (line.length > LINT_KEPT_CHARS ? `${line.slice(0, LINT_KEPT_CHARS - 1)}…` : line));
}

/**
 * A `plan-lint` halt's sentence (#487): the verdict, then the first two problem
 * lines it was charged for, so the halt card shows them with no client change.
 * Every line rides the halt's `issues` beside it.
 */
export function lintHaltReason(phase: number, summary: string, lines: readonly string[]): string {
  const kept = keptLintLines(lines);
  const quoted = kept.slice(0, 2);
  const more = lines.length - quoted.length;
  return `phase ${phase} left the plan failing validate.sh: ${summary}`
    + (quoted.length ? ` — ${quoted.join('; ')}${more > 0 ? ` (and ${more} more)` : ''}` : '');
}

/**
 * What an UNCHARGED red leaves on the finishing phase's record: its own share is
 * clean, and the verdict's lines are other phases' handoffs — a warning on each.
 */
export function siblingLintSummary(summary: string, siblings: readonly number[]): string {
  const named = siblings.length === 1 ? `phase ${siblings[0]}'s handoff` : `the handoffs of phases ${siblings.join(', ')}`;
  return `${summary} — none of it this phase's: ${named}, a warning on ${siblings.length === 1 ? 'it' : 'each'}`;
}

/**
 * Phase `sibling`'s handoff is half-written: its lock is live (held, lease not
 * elapsed) and its newest handoff's "What this phase did" is still the template.
 */
export function handoffHalfWritten(docsRoot: string, slug: string, sibling: number, now = Date.now()): boolean {
  const handoffs = join(docsRoot, 'docs', 'handoffs');
  const lock = readLock(handoffs, slug, sibling, now);
  if (!lock || lock.expired) return false;
  const dir = join(handoffs, slug);
  if (!existsSync(dir)) return false;
  const files = readdirSync(dir).filter((name) => {
    const m = /^phase-(\d+)-.*\.md$/.exec(name);
    return m !== null && Number.parseInt(m[1]!, 10) === sibling;
  });
  if (!files.length) return false;
  // The newest, as the board reads it (F21's handoff side).
  const newest = files
    .map((name) => ({ name, stat: statSync(join(dir, name)) }))
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0]!;
  const path = join(dir, newest.name);
  const handoff = parseHandoff(readFileSync(path, 'utf8'), slug, newest.name, path, newest.stat);
  return handoff.scaffold;
}
