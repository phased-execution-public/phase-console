/**
 * The guarded write verbs.
 *
 * Writing is off unless the server was started with `--allow-writes`, every
 * argument is validated against a strict shape before it reaches a script, and
 * `--git` is never passed — so the console can scaffold and record, but can
 * never commit, push, or touch a remote. Arguments are passed as an argv array
 * (never a shell string), so nothing here can be turned into shell injection.
 */

import { existsSync } from 'node:fs';
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

import { openerCandidates } from './platform.ts';
import {
  CLOSED_PLAN_STATUSES,
  HANDOFF_STATUSES,
  QA_RESULTS, QA_DIRECTIVES,
} from '../shared/plan-vocab.js';
import { DECISION_KEYS } from '../shared/decisions-model.js';
import { LANDING_STATES } from '../shared/landing-model.js';
import { log } from './log.ts';
import { shell } from './shell.ts';
import { vettedBash, withVettedShell } from './vetted-bash.ts';
import { GATES_ENV_FALLBACK, noteChars } from './analysis/gates.ts';
import { DELEGATION_COVERS } from '../shared/door-model.js';

export type WriteAction =
  | 'new-plan' | 'new-handoff' | 'qa-record' | 'gate-approve' | 'lock-claim' | 'lock-release'
  | 'close-plan' | 'reopen-plan' | 'open-editor' | 'qa-mode' | 'decisions-promote' | 'decisions-answer'
  | 'landing-record' | 'wait-budget' | 'gate-delegate';

export type WriteRequest = {
  action: WriteAction;
  slug?: string;
  phase?: number;
  title?: string;
  status?: string;
  result?: string;
  report?: string;
  /** Which review produced a QA verdict — chosen by the caller, never here. */
  round?: number;
  owner?: string;
  /** Why a plan is being closed — recorded in its front matter, one line. */
  reason?: string;
  /** Who cleared a gate — a name, not the owner's account/session pair. */
  by?: string;
  qa?: boolean;
  force?: boolean;
  /**
   * Optional qualification for a lock-claim: which branch and working tree the
   * claim rides (`--branch`/`--worktree`). Passed through VERBATIM when the
   * caller states them — never invented server-side: a console claim is made
   * on the OPERATOR's behalf, and stamping a run's branch onto it would be one
   * actor asserting another's facts. A bare claim stays unqualified, which
   * collides with everything — the deliberate, conservative default.
   */
  branch?: string;
  worktree?: string;
  /** Un-approve a gate: the row flips to `revoked` and the gate is back in force. */
  revoke?: boolean;
  /**
   * The door a gate approval goes through (control-tower phase 107, #174):
   * `console` only for a PERSON's press — the Gate card from a browser, a
   * phone's signed Approve, a chat act a person confirmed. gate-approve.sh
   * records it in the row, and a MANUAL gate counts no other door's row.
   * Absent means no door is claimed. Only `Service.approveGate` sets it, from
   * the request's own person test: `/api/write` deletes it from a body and
   * sends a gate approval through that same door (control-tower phase 129,
   * #218).
   */
  door?: 'console';
  /**
   * A delegate's approval (steady-console phase 26, #564): the grant it is made
   * under, as `gate-approve.sh --delegation`. Only `Service.approveGate` sets
   * it, once the grant is read live and reaching the gate; the row's Door then
   * reads `delegated:<id>`.
   */
  delegation?: string;
  /**
   * `gate-delegate` — a delegation granted (`delegate`, `expires`, and the
   * optional `phases`, `class`, `covers`) or ended (`revokeDelegation`). Only
   * `Service.grantGateDelegation` / `revokeGateDelegation` set them, after the
   * door check: a grant goes through the console's door only for a person's press.
   */
  delegate?: string;
  expires?: string;
  phases?: number[];
  class?: string;
  covers?: string[];
  revokeDelegation?: string;
  path?: string;
  /**
   * The QA directive to write (`qa-mode`): `on`/`off` for the plan (no
   * `phase`) or for one phase; `inherit` removes a phase's own bullet. The
   * WRITER's words — what the engine reads back is `QA_MODES`.
   */
  mode?: string;
  /**
   * The wait budget to write (`wait-budget`, control-tower phase 14): the
   * WHOLE budget in minutes — the caller adds the raise — for one phase's
   * `Waits on:` max (`phase`) or the plan's `Wait budget:` line (no phase),
   * and the refs a phase with no `Waits on:` bullet yet should name.
   */
  minutes?: number;
  refs?: string[];
  /**
   * The ruling to promote (`decisions-promote`): its ledger id, the decision
   * key its row goes under, and the ledger it is read from — passed to the
   * script as `PE_RULINGS_FILE` so the console and `decisions.sh` read ONE
   * file (the console resolves the ledger through `instances.mjs`, the script
   * through `instance.sh`; a sandboxed test redirects only the first).
   */
  rulingId?: string;
  key?: string;
  ledger?: string;
  /** `decisions-answer` (control-tower phase 133): the answer's words, and what backs it. */
  value?: string;
  evidence?: string;
  /**
   * The landing ledger row to record (`landing-record`): the state — one of
   * `LANDING_STATES` — and the cells `phase-landing.sh` takes. `reason` is the
   * row's note. The repo key is the mount's root-relative path and MAY be
   * empty (a plain repository, or the root itself), which is why it is a
   * separate field rather than folded into `path`.
   */
  state?: string;
  repo?: string;
  ref?: string;
  sha?: string;
  pr?: string;
};

export type WriteOutcome = {
  ok: boolean;
  /** Exactly what ran, for the confirmation dialog and the result panel. */
  command: string;
  code: number;
  stdout: string;
  stderr: string;
  /**
   * The write was killed at its ceiling (steady-console phase 45, #663). A
   * killed script has written neither stream, so without this the event said
   * nothing at all.
   */
  timedOut?: boolean;
  /** The shell's own words when the script did not exit by itself (`timed out after 20000ms`). */
  error?: string;
};

const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;
const TITLE = /^[a-z0-9][a-z0-9-]{1,63}$/;
/** A gate approver: a short human name, not the OWNER account/session pair.
 * The first character must not be a dash — an option-shaped name would read
 * as a flag by any hand that later pastes the recorded value into a shell. */
const GATE_BY = /^[\w.@+][\w .@+-]{0,63}$/;
const HANDOFF_STATUS: readonly string[] = HANDOFF_STATUSES;
const QA_RESULT: readonly string[] = QA_RESULTS;
const QA_DIRECTIVE: readonly string[] = QA_DIRECTIVES;
const OWNER = /^[\w.@+-]{1,64}\/[\w.@+-]{1,64}$/;
/** `active` is deliberately absent: reopening is its own action, not a status. */
const CLOSE_STATUS: readonly string[] = CLOSED_PLAN_STATUSES;
const REASON_MAX = 200;
/** A grant's id, as gate-approve.sh stamps it: twelve hex characters. */
const GRANT_ID = /^[0-9a-f]{12}$/;
/** An expiry gate-approve.sh takes: `Nd`, a UTC date, or a UTC instant to the minute or the second. */
const EXPIRES = /^(?:[1-9][0-9]{0,2}d|\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?Z)?)$/;
/** A grant's class: one word of a gate's `Gate-check: manual <text>`. */
const CLASS_WORD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/**
 * The ONE limit on a gate approval's note (#568): `GATE_NOTE_MAX` from
 * `scripts/gates.env`, counted in characters as the script counts them, and a
 * longer note REFUSED here — never cut. The text is otherwise whole: its line
 * breaks are the person's paragraphs, and the script keeps them in the note's
 * own file.
 */
export function gateNote(raw: unknown, max: number = GATES_ENV_FALLBACK.noteMax): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new WriteError('A gate note is text.');
  if (raw.includes('\u0000')) throw new WriteError('A gate note cannot hold a NUL character.');
  const chars = noteChars(raw);
  if (chars > max) {
    throw new WriteError(`The note is ${chars} characters, over the limit of ${max} — shorten it; a note is never cut.`);
  }
  return raw.trim() ? raw : '';
}

/**
 * One line, no `#`, no runaway length — the same shape `close-plan.sh` enforces
 * before it writes. Duplicated rather than delegated because a validated request
 * is the contract at this boundary: the script is the last guard, not the first.
 */
function cleanReason(raw?: string, max = REASON_MAX): string {
  return (raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/#/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * A QA waiver's reason is bounded at 280, not at `REASON_MAX`.
 *
 * The other three layers — the client textarea, the `qa-waive` route and
 * `qa-record.sh` itself — all agree on 280, and this door silently cut at 200
 * first, so an operator's last eighty characters vanished between the box they
 * typed in and the file (QA round 1, L5). `REASON_MAX` stays where it is: it
 * bounds a plan's `closed_reason` and a gate note, which are different fields
 * in different files.
 */
const WAIVER_REASON_MAX = 280;

export class WriteError extends Error {}

function requireSlug(slug?: string): string {
  if (!slug || !SLUG.test(slug)) throw new WriteError('Slug must be kebab-case: lowercase letters, digits and dashes.');
  return slug;
}

/** The largest wait budget the writer accepts — thirty days; a longer one is a typo, not a wait. */
const WAIT_BUDGET_MAX_MIN = 30 * 24 * 60;

function requirePhase(phase?: number): number {
  if (!Number.isInteger(phase) || (phase as number) < 1 || (phase as number) > 999) {
    throw new WriteError('Phase must be a whole number between 1 and 999.');
  }
  return phase as number;
}

/**
 * The environment of a person's gate approval through the console
 * (control-tower phase 107, #174): the console's door named, and every marker
 * gate-approve.sh reads as a SESSION emptied — the console speaks for the
 * person who pressed, not for whatever shell it was started from.
 */
export const GATE_DOOR_CONSOLE_ENV: Readonly<Record<string, string>> = Object.freeze({
  PE_GATE_DOOR: 'console',
  PE_OWNER: '',
  PE_OUTCOME_FILE: '',
  PE_SESSION_KIND: '',
  CLAUDECODE: '',
});

/**
 * The environment of a DELEGATE's approval through the console (steady-console
 * phase 26, #564): no door named and every session marker emptied — the
 * console has already read the grant live and reaching the gate, and the
 * row's Door reads `delegated:<id>`, never a person's.
 */
export const GATE_DELEGATE_ENV: Readonly<Record<string, string>> = Object.freeze({
  PE_GATE_DOOR: '',
  PE_OWNER: '',
  PE_OUTCOME_FILE: '',
  PE_SESSION_KIND: '',
  CLAUDECODE: '',
});

export type WritePlan = {
  script: string;
  args: string[];
  description: string;
  /** Extra environment for the script, over the process's own. */
  env?: Record<string, string>;
  /** The work-state file this write leaves, when it is not its script's usual one (`MIRRORED_FILES`). */
  mirror?: MirroredFile;
  /** The write's ceiling when it is not the usual 20 s — the landing record's is longer (#663). */
  timeoutMs?: number;
};

/** Translate a request into the exact script invocation, or refuse it. */
export function planWrite(request: WriteRequest, opts: { root: string; docsDir?: string; noteMax?: number }): WritePlan {
  switch (request.action) {
    case 'new-plan': {
      const slug = requireSlug(request.slug);
      if (opts.docsDir && existsSync(join(opts.docsDir, 'plans', `${slug}.md`))) {
        throw new WriteError(`docs/plans/${slug}.md already exists.`);
      }
      return { script: 'new-plan.sh', args: [slug], description: `Scaffold docs/plans/${slug}.md` };
    }

    case 'new-handoff': {
      const slug = requireSlug(request.slug);
      const phase = requirePhase(request.phase);
      const title = (request.title ?? '').trim();
      if (!TITLE.test(title)) throw new WriteError('Title must be kebab-case, e.g. cart-api-endpoint.');
      const status = request.status ?? 'complete';
      if (!HANDOFF_STATUS.includes(status)) throw new WriteError(`Status must be one of ${HANDOFF_STATUS.join(', ')}.`);
      const args = [slug, String(phase), title, status];
      if (request.qa) args.push('--qa');
      if (request.force) args.push('--force');
      return {
        script: 'new-handoff.sh',
        args,
        description: `Scaffold the phase ${phase} handoff for ${slug} (${status})`,
      };
    }

    case 'qa-record': {
      const slug = requireSlug(request.slug);
      const phase = requirePhase(request.phase);
      const result = request.result ?? '';
      if (!QA_RESULT.includes(result)) throw new WriteError(`QA result must be one of ${QA_RESULT.join(', ')}.`);
      const report = (request.report ?? '').trim();
      if (!report || isAbsolute(report) || normalize(report).startsWith('..')) {
        throw new WriteError('Report must be a relative path inside the handoff folder.');
      }
      const args = [slug, String(phase), result, '--report', report];
      // A round the CALLER chose, because the only caller that passes one is
      // the QA-recovery loop, which has already asked the one chooser. This
      // door never numbers a round itself — a second opinion about which round
      // this is has been the defect four times (Phase 4, QA rounds 1-4).
      if (typeof request.round === 'number' && Number.isInteger(request.round) && request.round >= 1) {
        if (result === 'pending') throw new WriteError('A pending row is roundless — a round is a review that happened.');
        if (request.round > 999_999) throw new WriteError('Round is limited to six digits.');
        args.push('--round', String(request.round));
      }
      // `waived` only, exactly as the script refuses it, so the reason is
      // rejected HERE with a sentence rather than by an exit code the browser
      // would render as "the write failed".
      const why = cleanReason(request.reason, WAIVER_REASON_MAX);
      if (why) {
        if (result !== 'waived') throw new WriteError('A reason is only recorded with a waiver.');
        args.push('--reason', why);
      }
      return {
        script: 'qa-record.sh',
        args,
        description: `Record QA ${result} for ${slug} phase ${phase}`,
      };
    }

    case 'gate-approve': {
      const slug = requireSlug(request.slug);
      const phase = requirePhase(request.phase);
      const by = (request.by ?? '').trim();
      if (by && !GATE_BY.test(by)) {
        throw new WriteError('Who approved must be 1-64 characters: letters, digits, spaces, dots, @, + or dashes.');
      }
      // The whole note (#568): the one limit, refused over it, never cut.
      const note = gateNote(request.reason, opts.noteMax);
      const args = [slug, String(phase)];
      if (by) args.push('--by', by);
      if (note) args.push('--note', note);
      if (request.revoke) args.push('--revoke');
      const delegation = (request.delegation ?? '').trim();
      if (delegation) {
        if (!GRANT_ID.test(delegation)) throw new WriteError('A delegation is named by its grant id: twelve hex characters.');
        if (request.revoke) throw new WriteError('A revoke needs no delegation: closing a gate is anybody\'s.');
        if (!by) throw new WriteError('A delegate\'s approval names the delegate (`by`).');
        args.push('--delegation', delegation);
      }
      return {
        script: 'gate-approve.sh',
        args,
        description: request.revoke
          ? `Revoke the phase ${phase} gate approval on ${slug}`
          : `Approve the phase ${phase} gate on ${slug}${by ? ` as ${by}` : ''}${delegation ? ` under delegation ${delegation}` : ''}`,
        // The door is stated, never inherited: the console's own environment
        // may carry a session's markers (a console started from inside a
        // Claude Code session) or a stray `PE_GATE_DOOR`, and neither is a
        // fact about THIS press. A person's press clears them and names the
        // console; a delegate's press — its grant already read live and
        // reaching the gate — clears them and names NO door, so the row says
        // `delegated:<id>` and never a person's; anything else names no door.
        env: delegation ? GATE_DELEGATE_ENV : request.door === 'console' ? GATE_DOOR_CONSOLE_ENV : { PE_GATE_DOOR: '' },
      };
    }

    case 'gate-delegate': {
      // A delegation of a plan's manual gates (steady-console phase 26, #564):
      // granted through the console's door for a PERSON's press only — the
      // script refuses any other door and writes nothing — or ended from any.
      const slug = requireSlug(request.slug);
      const by = (request.by ?? '').trim();
      if (by && !GATE_BY.test(by)) {
        throw new WriteError('Who granted it must be 1-64 characters: letters, digits, spaces, dots, @, + or dashes.');
      }
      const revoke = (request.revokeDelegation ?? '').trim();
      if (revoke) {
        if (!GRANT_ID.test(revoke)) throw new WriteError('A delegation is named by its grant id: twelve hex characters.');
        return {
          script: 'gate-approve.sh',
          args: [slug, '--revoke-delegation', revoke, ...(by ? ['--by', by] : [])],
          description: `End delegation ${revoke} of ${slug}'s gates`,
          mirror: 'gate-delegations.md',
          env: request.door === 'console' ? GATE_DOOR_CONSOLE_ENV : { PE_GATE_DOOR: '' },
        };
      }
      const delegate = (request.delegate ?? '').trim();
      if (!GATE_BY.test(delegate)) {
        throw new WriteError('The delegate is named: 1-64 characters — letters, digits, spaces, dots, @, + or dashes.');
      }
      const expires = (request.expires ?? '').trim();
      if (!EXPIRES.test(expires)) {
        throw new WriteError('A delegation needs an expiry: `7d`, a UTC date (2026-12-20) or instant (2026-12-20T18:00Z).');
      }
      const args = [slug, '--delegate', delegate, '--expires', expires];
      if (request.phases?.length) {
        if (!request.phases.every((phase) => Number.isInteger(phase) && phase >= 1 && phase <= 999)) {
          throw new WriteError('A delegation\'s phases are whole numbers between 1 and 999.');
        }
        args.push('--phases', [...new Set(request.phases)].join(','));
      }
      const cls = (request.class ?? '').trim();
      if (cls) {
        if (!CLASS_WORD.test(cls)) throw new WriteError('A delegation\'s class is one word of the gate\'s text.');
        args.push('--class', cls);
      }
      if (request.covers?.length) {
        const unknown = request.covers.filter((word) => !(DELEGATION_COVERS as readonly string[]).includes(word));
        if (unknown.length) throw new WriteError(`A delegation covers ${DELEGATION_COVERS.join(', ')} — not ${unknown.join(', ')}.`);
        args.push('--covers', [...new Set(request.covers)].join(','));
      }
      if (by) args.push('--by', by);
      return {
        script: 'gate-approve.sh',
        args,
        description: `Delegate ${slug}'s gates to ${delegate} until ${expires}`,
        mirror: 'gate-delegations.md',
        env: request.door === 'console' ? GATE_DOOR_CONSOLE_ENV : { PE_GATE_DOOR: '' },
      };
    }

    case 'lock-claim':
    case 'lock-release': {
      const slug = requireSlug(request.slug);
      const phase = requirePhase(request.phase);
      const owner = (request.owner ?? '').trim();
      if (!OWNER.test(owner)) throw new WriteError('Owner must look like "account/session".');
      const verb = request.action === 'lock-claim' ? 'claim' : 'release';
      const args = [slug, verb, String(phase), '--owner', owner];
      if (verb === 'claim') {
        const branch = (request.branch ?? '').trim().slice(0, 256);
        const worktree = (request.worktree ?? '').trim().slice(0, 256);
        if (branch && !branch.includes('\n')) args.push('--branch', branch);
        if (worktree && !worktree.includes('\n')) args.push('--worktree', worktree);
      }
      // `--force` on either verb now. Release used to refuse it, which left a
      // live claim releasable only from a terminal — fine while a claim was
      // decoration, a dead end once it started blocking runs. The console asks
      // for confirmation before it ever sets this.
      if (request.force) args.push('--force');
      return {
        script: 'phase-lock.sh',
        args,
        description: `${verb === 'claim' ? 'Claim' : 'Release'} the phase ${phase} lock on ${slug} as ${owner}`,
      };
    }

    case 'close-plan': {
      const slug = requireSlug(request.slug);
      const status = request.status ?? 'abandoned';
      if (!CLOSE_STATUS.includes(status)) {
        throw new WriteError(`Status must be one of ${CLOSE_STATUS.join(', ')}. Use the reopen action to reopen a plan.`);
      }
      const reason = cleanReason(request.reason);
      // The script refuses a reasonless close unless forced; refuse it here too,
      // where the message can say what to do about it.
      if (!reason && !request.force) {
        throw new WriteError('Say why the plan is being closed — a closed plan with no reason tells the next reader nothing.');
      }
      const args = [slug, '--status', status];
      if (reason) args.push('--reason', reason);
      if (!reason && request.force) args.push('--force');
      return {
        script: 'close-plan.sh',
        args,
        description: `Close ${slug} as ${status}${reason ? ` — ${reason}` : ''}`,
      };
    }

    case 'reopen-plan': {
      const slug = requireSlug(request.slug);
      return {
        script: 'close-plan.sh',
        args: [slug, '--reopen'],
        description: `Reopen ${slug} (status: active)`,
      };
    }

    case 'qa-mode': {
      // The plan file already carries both switches and the engine has read
      // them for months (`**QA gate:** on|off` in §Session budget, `- **QA:**
      // on|off` in a phase's block); until 2026-09-07 the console could only
      // ACTIVATE (`new-handoff --qa`), never turn the gate off and never per
      // phase — the inbox told the operator to hand-edit the file.
      const slug = requireSlug(request.slug);
      const mode = (request.mode ?? '').trim();
      if (!QA_DIRECTIVE.includes(mode)) throw new WriteError(`QA mode must be one of ${QA_DIRECTIVE.join(', ')}.`);
      if (request.phase == null) {
        if (mode === 'inherit') {
          throw new WriteError('`inherit` is a phase\'s word — it removes that phase\'s own directive. A plan has nothing to inherit from.');
        }
        return { script: 'qa-mode.sh', args: [slug, mode], description: `Turn the QA gate ${mode} for ${slug}` };
      }
      const phase = requirePhase(request.phase);
      return {
        script: 'qa-mode.sh',
        args: [slug, '--phase', String(phase), mode],
        description: mode === 'inherit'
          ? `Let phase ${phase} of ${slug} inherit the plan's QA regime`
          : `Turn QA ${mode} for phase ${phase} of ${slug}`,
      };
    }

    case 'wait-budget': {
      // A spent wait budget is raised WHERE IT WAS DECLARED (control-tower
      // phase 14, #40): the engine re-reads the plan on every board, so a
      // run-local override would be silently lost on the next read. The
      // writer (`wait-budget.sh`) edits the phase's `Waits on:` max or the
      // plan's `Wait budget:` line and proves it by the engine's read-back.
      const slug = requireSlug(request.slug);
      const minutes = request.minutes;
      if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > WAIT_BUDGET_MAX_MIN) {
        throw new WriteError(`A wait budget is a whole number of minutes between 1 and ${WAIT_BUDGET_MAX_MIN}.`);
      }
      const refs = (request.refs ?? []).map((ref) => String(ref).trim()).filter(Boolean);
      for (const ref of refs) {
        if (/[\u0060\n\u00b7]/.test(ref) || ref.startsWith('-')) throw new WriteError(`Not a ref the plan can name: ${ref}`);
      }
      if (request.phase == null) {
        if (refs.length) throw new WriteError('Refs name one phase\'s waits: give the phase.');
        return { script: 'wait-budget.sh', args: [slug, `${minutes}m`], description: `Set the wait budget of ${slug} to ${minutes}m` };
      }
      const phase = requirePhase(request.phase);
      return {
        script: 'wait-budget.sh',
        args: [slug, '--phase', String(phase), ...refs.flatMap((ref) => ['--ref', ref]), `${minutes}m`],
        description: `Set phase ${phase} of ${slug} to wait at most ${minutes}m`,
      };
    }

    case 'decisions-promote': {
      // A ruling becomes a standing `## Decisions` row (source `ruling`) in
      // the plan's twin, `docs/handoffs/<slug>/decisions.md` — the only file
      // `decisions.sh` writes and the only writer of it. The row is plan-wide:
      // a ruling is made in one phase, the answer it records is the plan's.
      const slug = requireSlug(request.slug);
      const rulingId = (request.rulingId ?? '').trim();
      if (!/^[0-9a-f]{12}$/.test(rulingId)) throw new WriteError('A ruling id is 12 hex characters — the ledger\'s own.');
      const key = (request.key ?? '').trim();
      if (!(DECISION_KEYS as readonly string[]).includes(key)) {
        throw new WriteError(`The decision key must be one of the manifest's (${DECISION_KEYS.join(', ')}).`);
      }
      const by = (request.by ?? '').trim();
      if (!by || !GATE_BY.test(by)) {
        throw new WriteError('Who remembered it must be 1-64 characters: letters, digits, spaces, dots, @, + or dashes.');
      }
      const ledger = (request.ledger ?? '').trim();
      if (!isAbsolute(ledger)) throw new WriteError('The ruling ledger must be an absolute path.');
      return {
        script: 'decisions.sh',
        args: [slug, 'promote', '--from-ruling', rulingId, '--key', key, '--by', by],
        description: `Remember ruling ${rulingId} as the ${slug} answer to ${key}`,
        env: { PE_RULINGS_FILE: ledger },
      };
    }

    case 'decisions-answer': {
      // A person's answer to a decision item that names a `## Decisions` key
      // (control-tower phase 133, #210) — written to the plan's twin BEFORE the
      // waiting session hears it, so the run and the plan say one thing. The
      // row is the phase's own (`--phase`), or the plan's for phase 0: one
      // item's answer must not silently re-answer the key for every phase.
      const slug = requireSlug(request.slug);
      const key = (request.key ?? '').trim();
      if (!(DECISION_KEYS as readonly string[]).includes(key)) {
        throw new WriteError(`The decision key must be one of the manifest's (${DECISION_KEYS.join(', ')}).`);
      }
      const value = (request.value ?? '').replace(/\s+/g, ' ').trim();
      if (!value) throw new WriteError('An answer needs its words.');
      if (/[|\u0060]/.test(value) || value.length > 400) {
        throw new WriteError('An answer written to the decisions table is one line of at most 400 characters, with no pipe or backtick.');
      }
      const by = (request.by ?? '').trim();
      if (!by || !GATE_BY.test(by)) {
        throw new WriteError('Who answered must be 1-64 characters: letters, digits, spaces, dots, @, + or dashes.');
      }
      const evidence = (request.evidence ?? '').replace(/[|\r\n\u0060]+/g, ' ').trim().slice(0, 120);
      const scope = request.phase ? ['--phase', String(requirePhase(request.phase))] : [];
      return {
        script: 'decisions.sh',
        args: [slug, ...scope, 'answer', key, '--value', value, '--by', by, ...(evidence ? ['--evidence', evidence] : [])],
        description: `Answer ${key} for ${slug}${request.phase ? ` phase ${request.phase}` : ''}`,
      };
    }

    case 'landing-record': {
      // The ledger the two landing gates read (`landed N`, `pr-merged N`), and
      // the only writer of it. The engine's landing engine records here after
      // every step it takes; a session records here from its own shell. Both
      // reach ONE script, and this plan is the shape check on the console's
      // side: a state the vocabulary lacks, or a cell carrying a pipe, is
      // refused before the script is spawned rather than by it.
      const slug = requireSlug(request.slug);
      const phase = requirePhase(request.phase);
      const state = (request.state ?? '').trim().toLowerCase();
      if (!(LANDING_STATES as readonly string[]).includes(state)) {
        throw new WriteError(`A landing state must be one of ${LANDING_STATES.join(', ')}.`);
      }
      const cell = (name: string, raw: string | undefined, max = 256): string => {
        const value = (raw ?? '').trim();
        if (/[|\r\n]/.test(value)) throw new WriteError(`The landing ${name} may not contain a pipe or a newline.`);
        if (value.length > max) throw new WriteError(`The landing ${name} is limited to ${max} characters.`);
        return value;
      };
      const repo = cell('repo', request.repo);
      const ref = cell('ref', request.ref);
      const sha = cell('sha', request.sha, 64);
      if (sha && !/^[0-9a-f]{7,64}$/i.test(sha)) throw new WriteError('A landing sha is 7–64 hex characters.');
      const pr = cell('pr', request.pr, 512);
      const by = cell('by', request.by, 64);
      if (by && !GATE_BY.test(by)) throw new WriteError('Who recorded must be 1-64 characters: letters, digits, spaces, dots, @, + or dashes.');
      const note = cleanReason(request.reason, 280);
      const args = [slug, String(phase), state];
      // An empty repo key is the plain repository (the ledger's `-` cell), and
      // the writer spells that by OMISSION — `--repo ''` is refused by its own
      // `${2:?}` guard.
      if (repo) args.push('--repo', repo);
      if (ref) args.push('--ref', ref);
      if (sha) args.push('--sha', sha);
      if (pr) args.push('--pr', pr);
      if (by) args.push('--by', by);
      if (note) args.push('--note', note);
      return {
        script: 'phase-landing.sh',
        args,
        description: `Record phase ${phase} of ${slug} as ${state}${repo ? ` in ${repo}` : ''}`,
      };
    }

    case 'open-editor':
      throw new WriteError('Editor launches do not go through planWrite.');

    default:
      throw new WriteError('Unknown action.');
  }
}

export async function runWrite(
  plan: WritePlan,
  opts: { scriptsDir: string; root: string },
): Promise<WriteOutcome> {
  if (plan.args.includes('--git')) throw new WriteError('refusing to run a script with --git');

  const command = `${plan.script} ${plan.args.join(' ')}`;
  // The vetted bash by path and a named locale (#509, N-53): a write that died
  // in the locale restore may have written, and it is never run twice.
  const run = await shell(vettedBash(), [join(opts.scriptsDir, plan.script), ...plan.args], {
    channel: 'engine',
    intent: plan.script,
    timeout: plan.timeoutMs ?? 20_000,
    cwd: opts.root,
    capture: { keep: 4 * 1024 * 1024, mode: 'head' },
    env: withVettedShell({ ...process.env, ...(plan.env ?? {}), DOCS_ROOT: opts.root, NO_COLOR: '1', TERM: 'dumb' }),
  });
  const code = run.code ?? 1;
  // 🔴 THE CONSOLE COMMITS WHAT IT WRITES (steady-console phase 22, N-52). A
  // Gate press and a landing record left `gate-status.md` and `landing.md`
  // untracked in the docs root, and zarekar.com's sessions read them, six
  // handoffs running, as "another session's". Started, never awaited: the
  // press answers the moment its write lands, and the commit's outcome is the
  // log line `writes.mirror-file`.
  const file = plan.mirror ?? MIRRORED_FILES[plan.script];
  const slug = plan.args[0];
  if (code === 0 && file && slug) {
    const pending = mirrorFile({ scriptsDir: opts.scriptsDir, root: opts.root, slug, file, script: plan.script })
      .catch(() => undefined)
      .finally(() => { inFlight.delete(pending); });
    inFlight.add(pending);
  }
  return {
    ok: code === 0, command, code, stdout: run.stdout, stderr: run.stderr,
    ...(run.timedOut ? { timedOut: true } : {}),
    ...(run.error ? { error: run.error.message } : {}),
  };
}

/**
 * The work-state file each console write leaves in the docs root — the two
 * `phase-lock.sh mirror-file` commits (N-52). The lock files are `mirror`'s.
 */
export type MirroredFile = 'gate-status.md' | 'gate-delegations.md' | 'landing.md';

export const MIRRORED_FILES: Readonly<Record<string, MirroredFile>> = Object.freeze({
  'gate-approve.sh': 'gate-status.md',
  'phase-landing.sh': 'landing.md',
});

/** The `mirror-file` commits still running — awaited by `mirrorsSettled` (a test, a shutdown). */
const inFlight = new Set<Promise<unknown>>();

/** Resolves once every `mirror-file` commit started so far has finished. */
export async function mirrorsSettled(): Promise<void> {
  while (inFlight.size) await Promise.allSettled([...inFlight]);
}

/**
 * Commit one work-state file the console wrote, ALONE, in the docs root:
 * `phase-lock.sh <slug> mirror-file <file>` — a pathspec-only commit inside
 * the root's critical section, never pulled, never pushed (N-52). Logged
 * `writes.mirror-file {script, file, ok, detail}`; never throws.
 */
export async function mirrorFile(opts: {
  scriptsDir: string; root: string; slug: string; file: MirroredFile; script: string;
}): Promise<{ ok: boolean; detail: string }> {
  const run = await shell(vettedBash(), [join(opts.scriptsDir, 'phase-lock.sh'), opts.slug, 'mirror-file', opts.file], {
    channel: 'engine',
    intent: 'phase-lock.sh',
    // The critical section waits up to 30 s for another writer, and a commit
    // runs the docs root's hooks: bounded, and nobody waits on it.
    timeout: 90_000,
    cwd: opts.root,
    env: withVettedShell({ ...process.env, DOCS_ROOT: opts.root, NO_COLOR: '1', TERM: 'dumb' }),
  });
  const said = `${run.stdout ?? ''}`.trim().split('\n')[0] || `${run.stderr ?? ''}`.trim().split('\n')[0] || '';
  const ok = (run.code ?? 1) === 0 && !/^UNMIRRORED/.test(said);
  log.info('writes.mirror-file', { script: opts.script, file: opts.file, ok, detail: said.slice(0, 300) });
  return { ok, detail: said };
}

/**
 * Is `target` inside `base`? — the containment predicate `openInEditor` keeps,
 * shared so the QA-report reader answers the same question the same way.
 * `relative()` rather than a string prefix (see the note in `openInEditor`);
 * both paths are resolved here, so a caller may hand over either form.
 */
export function insideDir(base: string, target: string): boolean {
  const rel = relative(resolve(base), resolve(target));
  return Boolean(rel) && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

/**
 * Hand a file to the user's editor. It writes nothing itself, but it does
 * spawn a process, so it stays inside the docs tree and behind the same flag.
 */
export async function openInEditor(path: string, docsDir: string): Promise<WriteOutcome> {
  // A relative request is answered against the DOCS directory, never against
  // `process.cwd()`. The console's cwd is wherever the launcher started it —
  // launchd, `viewer/run`, a `phase-console start` — so a path resolved from
  // there is a path nobody asked for, and the guard below would then be
  // comparing against a base that has nothing to do with the request.
  const base = resolve(docsDir);
  const target = resolve(base, path);
  // `target.startsWith(base)` is not containment: with docsDir `/repo/docs`,
  // `/repo/docs-archive/secrets.md` begins with `/repo/docs` and passes. There
  // is no separator in the comparison, so every sibling whose name merely
  // starts with the docs basename is inside. `relative()` answers the real
  // question — target is inside iff the answer is a non-empty, non-absolute
  // path that does not climb out. `..` is checked both bare (target is the
  // parent) and as a leading segment (`../…`), which is why `sep` is here and
  // a raw `startsWith('..')` is not: a file legitimately named `..notes.md`
  // is inside and must stay openable.
  if (!insideDir(base, target)) throw new WriteError('Refusing to open a file outside the docs directory.');
  if (!existsSync(target)) throw new WriteError('No such file.');

  const editor = process.env.VISUAL || process.env.EDITOR;
  const [command, args] = editor
    ? [editor.split(/\s+/)[0], [...editor.split(/\s+/).slice(1), target]]
    // `open` on macOS, `wslview` on WSL (the file's viewer is on the Windows
    // side), `xdg-open` on a Linux desktop. A miss is an honest ok:false.
    : [openerCandidates()[0] ?? 'xdg-open', [target]];

  const run = await shell(command, args, {
    channel: 'shell',
    intent: 'open-in-editor',
    timeout: 10_000,
    // An editor that is not installed is an honest `ok:false`, not a fault.
    expectFailure: true,
  });
  return {
    ok: run.ok,
    command: `${command} ${args.join(' ')}`,
    code: run.ok ? 0 : 1,
    stdout: run.stdout,
    stderr: run.stderr,
  };
}
