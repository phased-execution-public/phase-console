/**
 * The gate-check vocabulary + category split, read from the skill's own
 * `scripts/gates.env` (F5 single-source pattern, like sizing.env) so the
 * console and the bash engine can never disagree about which Gate-check types
 * exist or which category — human / ai / auto — a gate falls into. Status
 * still comes from the engine (`--gate-status`); this module only names the
 * category, which is a property of the plan text, not of the world. Parity
 * with `--gate-kind` is pinned per phase by test/engine-parity.test.ts.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { GATE_KINDS } from '../../shared/plan-vocab.js';

export type GateKind = (typeof GATE_KINDS)[number];

export type GateVocab = {
  types: string[];
  human: string[];
  ai: string[];
  /**
   * `GATE_DEFAULT` — the TYPE a *(GATED)* heading with no Gate-check line reads
   * as. `ai` since 5.0.0 (it was `human`): the sep-review audit's ZTD-5 found
   * 84 of 143 gated headings in the estate demanding a person, 15 of them by
   * that fallback alone. The lint still fails such a heading (F24); the
   * default only answers for the board and the Gate card.
   */
  default: string;
  /**
   * `GATE_NOTE_MAX` — the ONE limit on a gate approval's note, in characters
   * (Unicode code points), read by gate-approve.sh, the console's write route
   * and the Gate card alike (steady-console phase 26, #568): a longer note is
   * refused by all three, never cut.
   */
  noteMax: number;
  /** `GATE_DELEGATION_MAX_DAYS` — how far ahead a delegation's expiry may be (#564). */
  delegationMaxDays: number;
  /** `GATE_DELEGATION_COVERS` — what a grant may cover: `gates` and the three card kinds (N-23). */
  delegationCovers: string[];
};

/**
 * What this module answers when `scripts/gates.env` cannot be read — a packed
 * install whose skill tree resolved elsewhere, most often.
 *
 * Exported so `test/gates-vocab.test.ts` can assert it against the file
 * verbatim, the way `models.env` and `verify.env` are already pinned. Without
 * that test the two copies drift silently and one-sidedly: add a type to
 * `gates.env` and the engine honours it while every install that falls back
 * here answers `human` for it, demanding an operator approval for gates the
 * engine would have let an AI session clear.
 */
export const GATES_ENV_FALLBACK: GateVocab = {
  types: ['phase', 'phases', 'plan', 'cmd', 'date', 'deadline', 'by', 'manual', 'ai', 'landed', 'pr-merged'],
  human: ['manual'],
  ai: ['ai'],
  default: 'ai',
  noteMax: 8000,
  delegationMaxDays: 30,
  delegationCovers: ['gates', 'card-tool', 'card-verify', 'card-question'],
};

const FALLBACK = GATES_ENV_FALLBACK;

function tokens(value: string | undefined): string[] | undefined {
  const list = (value ?? '').trim().split(/\s+/).filter(Boolean);
  return list.length ? list : undefined;
}

/** Read the canonical vocabulary from `scripts/gates.env`. */
export function loadGateVocab(scriptsDir: string): GateVocab {
  try {
    const text = readFileSync(join(scriptsDir, 'gates.env'), 'utf8');
    const values: Record<string, string> = {};
    for (const line of text.split('\n')) {
      const m = /^([A-Z_]+)="([^"]*)"/.exec(line.trim());
      if (m) values[m[1]] = m[2];
    }
    return {
      types: tokens(values.GATE_TYPES) ?? FALLBACK.types,
      human: tokens(values.GATE_TYPES_HUMAN) ?? FALLBACK.human,
      ai: tokens(values.GATE_TYPES_AI) ?? FALLBACK.ai,
      default: tokens(values.GATE_DEFAULT)?.[0] ?? FALLBACK.default,
      noteMax: positive(values.GATE_NOTE_MAX) ?? FALLBACK.noteMax,
      delegationMaxDays: positive(values.GATE_DELEGATION_MAX_DAYS) ?? FALLBACK.delegationMaxDays,
      delegationCovers: tokens(values.GATE_DELEGATION_COVERS) ?? FALLBACK.delegationCovers,
    };
  } catch {
    return { ...FALLBACK, delegationCovers: [...FALLBACK.delegationCovers] };
  }
}

function positive(value: string | undefined): number | undefined {
  const n = Number((value ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * A note's length the way gate-approve.sh counts it: Unicode code points, so a
 * Persian or an accented note is measured in the characters a person typed —
 * the script strips UTF-8 continuation bytes and counts what is left.
 */
export function noteChars(note: string): number {
  return Array.from(note).length;
}

/**
 * Mirrors the engine's `gate_kind`: human for `manual` and for unknown types
 * (fail-safe — and a lint failure); a *(GATED)* phase with no Gate-check line
 * at all reads as `vocab.default` (`ai`, gates.env `GATE_DEFAULT`); ai for the
 * `ai` type; auto for the self-evaluating rest; none when not gated.
 * Deliberately case-sensitive on the type token, exactly like the engine —
 * `Date 2026-01-01` is an unknown type there, so it must be one here too.
 */
export function gateKindOf(gateCheck: string | undefined, gated: boolean, vocab: GateVocab): GateKind {
  if (!gated) return 'none';
  const type = (gateCheck ?? '').trim().split(/\s+/)[0] || vocab.default;
  if (vocab.human.includes(type)) return 'human';
  if (vocab.ai.includes(type)) return 'ai';
  return vocab.types.includes(type) ? 'auto' : 'human';
}
