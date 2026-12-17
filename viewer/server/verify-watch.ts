/**
 * `verify:<slug>/<N>` — a phase waits on its OWN red §Verification lines going
 * green (control-tower phase 88, #129's 2026-09-25 11:55:44Z comment).
 *
 * P41 declared a wait on sibling P43's handoff reading `complete`; a private
 * clone showed it needed THREE siblings' reds cleared. A `phase:` ref on P43
 * would have landed and re-boarded P41 into the two reds left. What the phase
 * really waited for was its own §Verification passing, and only re-running it
 * can say so. So this ref:
 *
 *   - reads the phase's RED lines — the console's own last verdict, else the
 *     session's red proofs (`phase-outcome.sh … verified --exit N`)
 *     (`redLinesOf`). Nothing else: with neither on record there is nothing
 *     to re-run, and the ref is refused at its declaration (steady-console
 *     phase 18, #492) — re-running the whole §Verification on every commit
 *     was a full suite per head, unasked;
 *   - keys each line on the head of the repository THAT LINE runs in (its
 *     `cd`, its `--prefix`: `dirOf`), and re-runs a line only when that head
 *     moved — never twice on one head, since nothing that could turn it green
 *     has happened — in plan order, under the line's OWN limit (`limitMs`:
 *     what the phase's last pass stored, else the plan's word or the line's
 *     measured history, #442), through the same policy and spawn a
 *     §Verification command gets (`runSingleCommand`), as a job of its own:
 *     the watch pass never waits on a suite, it reads the job's answer on a
 *     later pass;
 *   - reads a line its clock cut as `pending` — `cut by its clock at …`, never
 *     "still red" — and does not run it again on that head (a retry would hold
 *     a heavy-job seat for twice the limit): the next head, or a person's
 *     Re-check, runs it again;
 *   - lands only when every red line has passed at its own repository's
 *     current head.
 *
 * What it costs: a `git rev-parse` per line's repository per ask, and each
 * red line once per new head of its repository — a heavy one in a seat of the
 * machine's heavy-job budget (`run`'s caller, #492). It spends no wait budget
 * (`BUDGET_FREE_SCHEMES`): its clock is the branch, which moves only when
 * somebody commits.
 */

import { foldCommand } from './runner/verify.ts';
import type { Proof } from './runner/proofs.ts';
import type { PhaseRecord } from './runner/state.ts';
import type { WatchRefTarget, WatchState } from './watch-refs.ts';

/** Where a phase's red lines were read from — `none` when nothing says what to re-run. */
export type RedLinesSource = 'console' | 'session' | 'none';

/** One line's limit when the plan is silent on it and nobody measured it (#442). */
export const VERIFY_WATCH_TIMEOUT_MS = 30 * 60_000;

/** One red line, and the head of its repository it was red at, when the evidence says. */
export type RedLine = { line: string; head: string | null };

/**
 * The declaring phase's red lines, each with the head it was red at when that
 * is known. The console's own verdict first — the last attempt of each command
 * that did not pass (a timeout is not a red, #95); else the session's own red
 * proofs. Nothing else (steady-console phase 18, #492): the phase's whole
 * §Verification is not "the red ones".
 */
export function redLinesOf(
  record: Pick<PhaseRecord, 'verification'>,
  proofs?: ReadonlyMap<string, Proof> | null,
): { lines: RedLine[]; from: RedLinesSource } {
  const ran = record.verification?.ran ?? [];
  if (ran.length) {
    const last = new Map<string, (typeof ran)[number]>();
    for (const run of ran) last.set(foldCommand(run.command), run);
    const red = [...last.values()].filter((run) => !run.ok && !run.timedOut && !run.proven);
    if (red.length) return { lines: red.map((run) => ({ line: foldCommand(run.command), head: run.tree?.head ?? null })), from: 'console' };
    if (record.verification?.ok) return { lines: [], from: 'console' };
  }
  const redProofs = [...(proofs?.values() ?? [])].filter((proof) => proof.code !== 0);
  if (redProofs.length) return { lines: redProofs.map((proof) => ({ line: foldCommand(proof.command), head: proof.head ?? null })), from: 'session' };
  return { lines: [], from: 'none' };
}

export type VerifyLookup = {
  record: Pick<PhaseRecord, 'verification' | 'status' | 'phase'>;
  /** The directory the phase's §Verification runs in — its tree plus `Verify in:`. */
  cwd: string;
  proofs?: ReadonlyMap<string, Proof> | null;
  /** The phase's §Verification lines, in plan order — the order its red lines re-run in. */
  planLines?: readonly string[] | null;
  /** The line's own limit: the phase's last pass's, else the plan's word or its history (#442). */
  limitMs?: (command: string) => number;
  /** The directory the line runs in — its `cd`, its `--prefix` (`lineDir`) — whose head keys it (#492). */
  dirOf?: (command: string) => string;
};

/** What one run of a red line answered. */
export type VerifyWatchAnswer = { ok: boolean; refused?: string; detail?: string; timedOut?: boolean; limitMs?: number };

export type VerifyWatchDeps = {
  lookup: (slug: string, phase: number) => Promise<VerifyLookup | null> | VerifyLookup | null;
  /** The branch head at `cwd`, or null when git cannot name it. */
  head: (cwd: string) => Promise<string | null>;
  /** One line under the §Verification policy — `runSingleCommand`, in a heavy-job seat when it is heavy. */
  run: (command: string, cwd: string, timeoutMs: number, at: { slug: string; phase: number }) => Promise<VerifyWatchAnswer>;
};

/** One line's last judgement: the head of its repository, and what it read there. */
type LineMemo = { head: string; read: 'red' | 'green' | 'cut' | 'refused'; detail: string };

const short = (sha: string): string => sha.slice(0, 8);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A limit in words: `1h`, `1h 30m`, `45 min`. */
function limitText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}h${rest ? ` ${rest}m` : ''}`;
}

export class VerifyWatch {
  private deps: VerifyWatchDeps;
  /**
   * Per ref and LINE: the head of that line's repository it was last judged
   * at, and what it read (steady-console phase 18, #492). In memory; a restart
   * re-runs each line once.
   */
  private memo = new Map<string, LineMemo>();
  /** Per ref: the job re-running its moved lines, while it runs. */
  private jobs = new Map<string, { lines: string[]; job: Promise<void> }>();

  constructor(deps: VerifyWatchDeps) {
    this.deps = deps;
  }

  /** Settles when every job started so far has — the harness seam. */
  async settled(): Promise<void> {
    await Promise.all([...this.jobs.values()].map((entry) => entry.job));
  }

  /**
   * Why a `verify:` ref is refused at its declaration, or null (steady-console
   * phase 18, #492): with no console verdict and no red proof on record there
   * is no red line to re-run, and a wait on nothing would wake for nothing.
   */
  async unrecorded(target: Extract<WatchRefTarget, { kind: 'verify' }>): Promise<string | null> {
    const found = await this.deps.lookup(target.slug, target.phase);
    if (!found) return null;
    if (redLinesOf(found.record, found.proofs).from !== 'none') return null;
    return `no red §Verification line of phase ${target.phase} is on record — no console verdict and no red proof — `
      + 'so there is nothing to re-run. Record the red line first: '
      + `phase-outcome.sh ${target.slug} ${target.phase} verified --command "<line>" --exit <code>; then declare the wait.`;
  }

  async probe(target: Extract<WatchRefTarget, { kind: 'verify' }>): Promise<WatchState> {
    const ref = target.ref;
    const found = await this.deps.lookup(target.slug, target.phase);
    if (!found) return { ref, state: 'unknown', detail: `no run record of ${target.slug} phase ${target.phase}` };
    const red = redLinesOf(found.record, found.proofs);
    if (!red.lines.length) {
      return red.from === 'console'
        ? { ref, state: 'landed', detail: `phase ${target.phase}'s §Verification is green` }
        : { ref, state: 'unknown', detail: 'no red §Verification line on record to re-run — no console verdict and no red proof' };
    }
    const running = this.jobs.get(ref);
    if (running) return { ref, state: 'pending', detail: `re-running ${plural(running.lines.length, 'red line')}: ${running.lines.join(' · ')}`.slice(0, 160) };
    // In plan order: the order the pass would run them in.
    const order = (found.planLines ?? []).map(foldCommand);
    const rank = (line: string): number => { const at = order.indexOf(line); return at < 0 ? order.length : at; };
    const lines = [...red.lines].sort((a, b) => rank(a.line) - rank(b.line));
    // Each line's repository head — read once per directory per ask.
    const heads = new Map<string, Promise<string | null>>();
    const headOf = (dir: string): Promise<string | null> => {
      if (!heads.has(dir)) heads.set(dir, this.deps.head(dir));
      return heads.get(dir)!;
    };
    const moved: { line: string; dir: string; head: string }[] = [];
    const reads: { line: string; head: string; memo: LineMemo }[] = [];
    for (const { line, head: redAt } of lines) {
      const dir = found.dirOf?.(line) ?? found.cwd;
      const head = await headOf(dir);
      if (!head) return { ref, state: 'unknown', detail: `the branch head at ${dir} could not be read` };
      const key = `${ref}\u0000${line}`;
      let memo = this.memo.get(key);
      // First sight: the head the red was measured at, when the evidence names
      // one, is the one to move off; otherwise this head is the line's baseline.
      if (!memo) {
        memo = { head: redAt ?? head, read: 'red', detail: `red at ${short(redAt ?? head)}` };
        this.memo.set(key, memo);
      }
      if (memo.head !== head) moved.push({ line, dir, head });
      else reads.push({ line, head, memo });
    }
    if (moved.length) {
      const job = this.rerun(ref, target, found, moved);
      this.jobs.set(ref, { lines: moved.map((one) => one.line), job });
      return { ref, state: 'pending', detail: `re-running ${plural(moved.length, 'red line')} on a new head: ${moved.map((one) => one.line).join(' · ')}`.slice(0, 160) };
    }
    const refused = reads.find((one) => one.memo.read === 'refused');
    if (refused) return { ref, state: 'refused', detail: `${refused.line}: ${refused.memo.detail}`.slice(0, 160) };
    const cut = reads.find((one) => one.memo.read === 'cut');
    if (cut) return { ref, state: 'pending', detail: `${cut.memo.detail}: ${cut.line} — re-run when its head moves, or Re-check`.slice(0, 160) };
    const stillRed = reads.find((one) => one.memo.read === 'red');
    if (stillRed) {
      return { ref, state: 'pending', detail: `${stillRed.memo.detail}: ${stillRed.line} — re-run when its repository's head moves`.slice(0, 160) };
    }
    return { ref, state: 'landed', detail: `green at each line's head: ${reads.map((one) => `${one.line} @ ${short(one.head)}`).join(' · ')}`.slice(0, 160) };
  }

  /** The moved lines, in plan order, each under its own limit; each memo written as its line ends. */
  private async rerun(
    ref: string, target: Extract<WatchRefTarget, { kind: 'verify' }>, found: VerifyLookup,
    moved: readonly { line: string; dir: string; head: string }[],
  ): Promise<void> {
    try {
      for (const { line, head } of moved) {
        const limitMs = found.limitMs?.(line) ?? VERIFY_WATCH_TIMEOUT_MS;
        let answer: VerifyWatchAnswer;
        try {
          answer = await this.deps.run(line, found.cwd, limitMs, { slug: target.slug, phase: target.phase });
        } catch (error) {
          answer = { ok: false, detail: String((error as Error)?.message ?? error) };
        }
        const key = `${ref}\u0000${line}`;
        if (answer.refused) this.memo.set(key, { head, read: 'refused', detail: answer.refused });
        else if (answer.timedOut) this.memo.set(key, { head, read: 'cut', detail: `cut by its clock at ${limitText(answer.limitMs ?? limitMs)} on ${short(head)}` });
        else if (answer.ok) this.memo.set(key, { head, read: 'green', detail: `green at ${short(head)}` });
        else this.memo.set(key, { head, read: 'red', detail: `still red at ${short(head)}${answer.detail ? ` — ${answer.detail}` : ''}` });
      }
    } finally {
      this.jobs.delete(ref);
    }
  }
}
