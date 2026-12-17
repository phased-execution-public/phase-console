/**
 * What every run of a plan's §Verification lines measured, and what it says
 * about the next one (control-tower phase 83, #95 #103).
 *
 * One append-only NDJSON file per PLAN, beside `proofs.ndjson` — per plan and
 * not per run, because both of its readers need what earlier runs saw:
 *
 *  - **the limit** (#95). A §Verification command got one fixed half hour, and
 *    control-tower's `bash tests/run-tests.sh` — 14 min on a quiet machine, 34
 *    min under the autopilot's own load — was killed at 2043 s and recorded as
 *    a red, green again at 850 s on the same head. The limit is now the plan's
 *    to state (`Verify timeout:`) and otherwise scales with the line's OWN
 *    measured runs: `VERIFY_HISTORY_FACTOR` × the longest of its last
 *    `VERIFY_HISTORY_WINDOW` runs, never under the default, never past the
 *    ceiling. A run its clock cut is not a measurement — it says only "longer
 *    than the limit" — and counting it would ratchet the limit on every cut.
 *  - **the baseline** (#103). A phase compares its reds with what its lines
 *    read on the tree it boarded on; the last run of a line on that very tree
 *    stands in for measuring it again, and every run is ledgered with the
 *    failing tests it named and which of them its phase was charged with — so
 *    a red a later phase inherits can name the phase that owns it.
 *
 * Pure but for the file: the runner reads it, decides, and appends; git is
 * asked nothing here (the commit reads are `worktree.ts`'s).
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { consoleRunsDir, runDir } from './run-paths.ts';
import type { VerifyBaseline, VerifyLimitSource, VerifyRun } from './state.ts';
import { failureIds, foldCommand, isDockerDown, stripAnsi, VERIFY_TIMEOUT_CEILING_MS, VERIFY_TIMEOUT_MS } from './verify.ts';

export { VERIFY_TIMEOUT_CEILING_MS };

/** A line with measured runs is given this multiple of its longest recent one. */
export const VERIFY_HISTORY_FACTOR = 3;

/** How many of a line's most recent runs its limit is scaled from. */
export const VERIFY_HISTORY_WINDOW = 10;

/** The failure identity of a red whose output named no test: the whole command. */
export const WHOLE_COMMAND = '*';

/** The plan's verification ledger — per PLAN, beside `proofs.ndjson`. */
export function verificationsFile(root: string, slug: string): string {
  return join(runDir(root, slug), 'verifications.ndjson');
}

/** One command's run, as the ledger keeps it. */
export type LedgerRow = {
  type: 'verification';
  slug: string;
  phase: number;
  run: string;
  at: string;
  /** The phase's verdict, or its baseline at boarding. */
  kind: 'verify' | 'baseline';
  /** Folded (`foldCommand`), so a reflowed line is the same line. */
  command: string;
  /** A member of this `&&` chain (folded), run alone because the chain was red. */
  chain?: string;
  code: number;
  ms: number;
  ok: boolean;
  timedOut?: boolean;
  /** The working tree the command ran against — a git tree object — and its HEAD. */
  tree?: string | null;
  head?: string | null;
  /**
   * The environment it ran under (`verifyEnvDigest`) and the directory of its
   * repository it ran in (`''` at the top) — with the tree and the command,
   * the key a baseline reuses a measurement by (control-tower phase 105). A
   * row written before then names neither, and is never reused.
   */
  env?: string;
  dir?: string;
  /** The failing tests its output named (`verify.ts` `failureIds`). */
  failures?: string[];
  /**
   * A red row's output tail (`outputTail`, control-tower phase 106, #195): what
   * the line SAID, for a baseline as for a verdict. The ledger used to hold a
   * red's code alone, and finding why a baseline was red meant re-running the
   * suite by hand.
   */
  tail?: string;
  /** Why it could not be judged on this machine (`verify.ts` `environmentOf`) — not a red. */
  environment?: string;
  /**
   * The fixed TCP ports the run's process tree listened on (`VerifyRun.ports`,
   * steady-console phase 20, #428) — the history `portBoundOf` reads.
   */
  ports?: number[];
  /**
   * A verdict row only: the failures its phase was CHARGED with — its own reds,
   * `*` for a whole command whose output named none. What names the owner of a
   * red a later phase inherits.
   */
  own?: string[];
  /**
   * The phase tier ran the line in its selected form (measured-console phase
   * 15): `command` stays the ORIGINAL text, the key; `selected`, `sample` and
   * `covered` say what ran. A row without `tier` ran as written. The two are
   * never one measurement — the limit, the fast gate and a baseline's reuse
   * read only rows of their own tier (`sameTier`).
   */
  tier?: 'phase';
  /** What a selected row actually ran — two selections of one line are one measurement only when this matches. */
  ranAs?: string;
  selected?: string[];
  sample?: string[];
  covered?: number;
};

/** Does a ledger row measure the line in this tier — `phase` (selected) or the full line (no tier)? */
export function sameTier(row: Pick<LedgerRow, 'tier'>, tier: 'phase' | undefined): boolean {
  return (row.tier ?? undefined) === tier;
}

const strings = (value: unknown): string[] | undefined =>
  (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined);
/** A row's `ports`, when it names any real one. */
const portsOf = (value: unknown): number[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const ports = value.filter((item): item is number => Number.isInteger(item) && item > 0 && item <= 65_535);
  return ports.length ? ports : undefined;
};

/**
 * The ledger's rows for one plan, oldest first. Append-only and written by
 * more than one console over time, so a line that does not parse, names
 * another plan or lacks a field is skipped rather than trusted.
 */
export function readLedger(file: string, slug: string): LedgerRow[] {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const out: LedgerRow[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (row?.type !== 'verification' || row.slug !== slug) continue;
    if (typeof row.command !== 'string' || typeof row.code !== 'number' || typeof row.ms !== 'number') continue;
    if (typeof row.phase !== 'number' || (row.kind !== 'verify' && row.kind !== 'baseline')) continue;
    const failures = strings(row.failures);
    const own = strings(row.own);
    out.push({
      type: 'verification', slug, phase: row.phase, run: typeof row.run === 'string' ? row.run : '',
      at: typeof row.at === 'string' ? row.at : '', kind: row.kind, command: foldCommand(row.command),
      ...(typeof row.chain === 'string' && row.chain ? { chain: foldCommand(row.chain) } : {}),
      code: row.code, ms: row.ms, ok: row.ok === true,
      ...(row.timedOut === true ? { timedOut: true } : {}),
      ...(typeof row.tree === 'string' ? { tree: row.tree } : {}),
      ...(typeof row.head === 'string' ? { head: row.head } : {}),
      ...(typeof row.env === 'string' && row.env ? { env: row.env } : {}),
      ...(typeof row.dir === 'string' ? { dir: row.dir } : {}),
      ...(failures ? { failures } : {}),
      ...(typeof row.tail === 'string' && row.tail ? { tail: row.tail } : {}),
      ...(typeof row.environment === 'string' && row.environment ? { environment: row.environment } : {}),
      ...(portsOf(row.ports) ? { ports: portsOf(row.ports)! } : {}),
      ...(own ? { own } : {}),
      ...(row.tier === 'phase' ? { tier: 'phase' as const } : {}),
      ...(typeof row.ranAs === 'string' && row.ranAs ? { ranAs: row.ranAs } : {}),
      ...(strings(row.selected) ? { selected: strings(row.selected)! } : {}),
      ...(strings(row.sample) ? { sample: strings(row.sample)! } : {}),
      ...(typeof row.covered === 'number' && Number.isFinite(row.covered) ? { covered: row.covered } : {}),
    });
  }
  return out;
}

/** How many rows `GET /api/run/:slug/verifications` answers by default, and at most. */
export const VERIFICATIONS_PAGE = 200;
export const VERIFICATIONS_PAGE_MAX = 2_000;

/**
 * One plan's ledger as `GET /api/run/:slug/verifications` lists it
 * (quiet-console phase 25): newest first, narrowed to one phase and one run
 * when asked, at most `limit` rows — and how many matched before the cut.
 */
export function ledgerPage(
  rows: readonly LedgerRow[], query: { phase?: number; run?: string; limit?: number } = {},
): { rows: LedgerRow[]; total: number; limit: number } {
  const limit = Math.min(VERIFICATIONS_PAGE_MAX, Math.max(1, Math.floor(query.limit ?? VERIFICATIONS_PAGE)));
  const matched = rows.filter((row) => (query.phase === undefined || row.phase === query.phase)
    && (!query.run || row.run === query.run));
  return { rows: matched.slice(-limit).reverse(), total: matched.length, limit };
}

/**
 * How much of a red line's output the record, the ledger and the session's
 * note keep (control-tower phase 106, #195): the end of it, where a suite
 * prints its failures and its summary. A tail, never the log — the row rides a
 * run record and an append-only ledger.
 */
export const OUTPUT_TAIL_CHARS = 2_000;

/** The last `OUTPUT_TAIL_CHARS` of an output, cut at a line boundary when one is near. */
export function outputTail(output: string | undefined): string {
  const text = (output ?? '').trim();
  if (text.length <= OUTPUT_TAIL_CHARS) return text;
  const cut = text.slice(-OUTPUT_TAIL_CHARS);
  const newline = cut.indexOf('\n');
  return newline >= 0 && newline < 200 ? cut.slice(newline + 1) : cut;
}

/** Append rows — one line each, so two writers can only ever interleave whole lines. */
export function appendLedger(file: string, rows: readonly LedgerRow[]): void {
  if (!rows.length) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''), 'utf8');
}

/* ------------------------------------------------------------------ *
 * The limit (#95)
 * ------------------------------------------------------------------ */

/**
 * One command's limit: the plan's word when it gave one, else the line's own
 * measured history, else the default. `samples` says how many runs history
 * read — present whenever it read any, even when the default still won.
 */
export function resolveVerifyLimit(opts: {
  command: string;
  rows: readonly LedgerRow[];
  directive?: { minutes: number; source: 'phase' | 'plan' };
  /** The tier the line is about to run in — its history is that tier's alone. */
  tier?: 'phase';
}): { ms: number; source: VerifyLimitSource; samples?: number } {
  if (opts.directive) return { ms: opts.directive.minutes * 60_000, source: opts.directive.source };
  const folded = foldCommand(opts.command);
  const samples = opts.rows
    .filter((row) => row.command === folded && sameTier(row, opts.tier) && !row.timedOut && Number.isFinite(row.ms) && row.ms > 0)
    .slice(-VERIFY_HISTORY_WINDOW);
  if (!samples.length) return { ms: VERIFY_TIMEOUT_MS, source: 'default' };
  const scaled = Math.min(VERIFY_HISTORY_FACTOR * Math.max(...samples.map((row) => row.ms)), VERIFY_TIMEOUT_CEILING_MS);
  if (scaled <= VERIFY_TIMEOUT_MS) return { ms: VERIFY_TIMEOUT_MS, source: 'default', samples: samples.length };
  return { ms: scaled, source: 'history', samples: samples.length };
}

/* ------------------------------------------------------------------ *
 * The wrap-up's fast gate (control-tower phase 89, #127)
 * ------------------------------------------------------------------ */

/** A §Verification line is FAST when its measured runs never took longer than this. */
export const FAST_LINE_MS = 5 * 60_000;
/** And a fast gate is at most this much measured time, lines taken in plan order. */
export const FAST_GATE_BUDGET_MS = 10 * 60_000;

/**
 * The plan's FAST gate for a phase: the lines of its own §Verification whose
 * measured runs (the ledger's last `VERIFY_HISTORY_WINDOW` un-cut runs of the
 * line, anyone's) never took longer than `FAST_LINE_MS`, in plan order, while
 * their summed worst case stays inside `FAST_GATE_BUDGET_MS`. What the console
 * runs on a wrap-up's committed WIP before siblings build on it (#127). A line
 * never measured is left out — its cost is unknown, and a wrap-up gate that
 * might run for an hour is not a fast one. `estimateMs` is the gate's summed
 * worst case, each line's `limitMs` twice its worst run (at least a minute).
 */
export function fastGateLines(
  commands: readonly string[], rows: readonly LedgerRow[],
): { lines: string[]; estimateMs: number; limitMs: Record<string, number> } {
  const lines: string[] = [];
  const limitMs: Record<string, number> = {};
  let estimateMs = 0;
  for (const command of commands) {
    const folded = foldCommand(command);
    const samples = rows
      .filter((row) => row.command === folded && !row.tier && !row.chain && !row.timedOut && Number.isFinite(row.ms) && row.ms > 0)
      .slice(-VERIFY_HISTORY_WINDOW);
    if (!samples.length) continue;
    const worst = Math.max(...samples.map((row) => row.ms));
    if (worst > FAST_LINE_MS || estimateMs + worst > FAST_GATE_BUDGET_MS) continue;
    lines.push(command);
    limitMs[folded] = Math.max(60_000, 2 * worst);
    estimateMs += worst;
  }
  return { lines, estimateMs, limitMs };
}

/* ------------------------------------------------------------------ *
 * The baseline (#103)
 * ------------------------------------------------------------------ */

/**
 * How old a measurement may be and still stand in for a baseline line
 * (control-tower phase 105, #190 ask 3). The tree, the command, the
 * environment and the directory are the same, but what the tree does not hold
 * drifts — an installed dependency, a container image, a service a suite
 * reaches — so a day is the bound.
 */
export const BASELINE_REUSE_MAX_AGE_MS = 24 * 60 * 60_000;

/** The priority a baseline's commands run at beside a working session (`nice -n`). */
export const BASELINE_NICE = 10;

/**
 * Every verification ledger of this CONSOLE — each plan's, read with its own
 * slug, oldest first by `at`. What a baseline reuses from (control-tower phase
 * 105): a line measured on the same tree by any plan's phase is the same
 * measurement, and on the hub console every tb phase of ai-builder-v7 measured
 * tb `main`'s `task verify:local` again because each plan read only its own.
 */
export function readConsoleLedgers(root: string): LedgerRow[] {
  const dir = consoleRunsDir(root);
  if (!existsSync(dir)) return [];
  const rows: LedgerRow[] = [];
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  for (const slug of names) {
    const file = join(dir, slug, 'verifications.ndjson');
    if (existsSync(file)) rows.push(...readLedger(file, slug));
  }
  return rows.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * The measurement a baseline line may reuse: the newest run of the same
 * command, on the same tree, under the same environment digest, in the same
 * directory of its repository, younger than `BASELINE_REUSE_MAX_AGE_MS` — by
 * any phase or run (control-tower phase 105, BL-2). A run its clock cut says
 * only "longer than the limit" and is never one; a row that names no
 * environment cannot vouch for this one.
 */
export function reusableRun(rows: readonly LedgerRow[], key: {
  command: string; tree: string; env: string; dir: string; now?: number; maxAgeMs?: number;
  /** A selected run never stands in for the full line, nor the full line for a selection (phase 15). */
  tier?: 'phase';
  /** The selected form about to run — a selected row stands in only for the same selection. */
  ranAs?: string;
}): LedgerRow | undefined {
  const folded = foldCommand(key.command);
  const now = key.now ?? Date.now();
  const maxAge = key.maxAgeMs ?? BASELINE_REUSE_MAX_AGE_MS;
  let best: LedgerRow | undefined;
  for (const row of rows) {
    if (row.command !== folded || row.tree !== key.tree || row.timedOut || !sameTier(row, key.tier)) continue;
    if (key.tier === 'phase' && row.ranAs !== key.ranAs) continue;
    if (!row.env || row.env !== key.env || (row.dir ?? null) !== key.dir) continue;
    // A red the scanner of its day could not itemise while today's can (pytest,
    // vitest, jest, Playwright — steady-console phase 17, #566) would hand the
    // verdict a baseline naming no failure: it is measured again instead.
    if (!row.ok && !row.failures?.length && row.tail && failureIds(row.tail).length) continue;
    const at = Date.parse(row.at);
    if (!Number.isFinite(at) || now - at > maxAge || at - now > 60_000) continue;
    if (!best || row.at >= best.at) best = row;
  }
  return best;
}

/** An age as a person reads it: `40 s`, `12 min`, `2h`, `3h 5m`. */
function ageWords(ms: number): string {
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))} s`;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}h${rest ? ` ${rest}m` : ''}`;
}

/**
 * One baseline line, in the words the session's note, the journal and a
 * person read (control-tower phase 105): a measured red is `red once (not
 * retried)` — a baseline is never a verdict, and its red is not run twice —
 * and a reused line names where it came from and how old it is.
 */
export function baselineLineWords(line: VerifyBaseline['commands'][number]): string {
  // A line deferred to the verdict (steady-console phase 20, #428, #696) has read nothing yet.
  if (line.from === 'deferred') {
    return line.portBound
      ? 'deferred — it binds a machine port, so it runs first in the verdict\'s pass, with no session in the lane'
      : 'deferred — a heavy line not started when the verdict began, measured only if the verdict\'s run of it is red';
  }
  // A line the MACHINE stopped (control-tower phase 106, #185) is not a red the
  // session inherits: it says why it could not run, and what to do about it.
  const outcome = line.ok ? 'green'
    : line.environment ? `could not run here — ${line.environment}`
      : line.once ? 'red once (not retried)' : 'red';
  if (line.from !== 'reused' || !line.by) return outcome;
  const where = `${line.by.slug ? `${line.by.slug} ` : ''}run ${line.by.run || '?'}`;
  const age = line.by.ageMs != null ? `, ${ageWords(line.by.ageMs)} ago` : '';
  // Found when its turn came (verify-slowness item 9).
  const late = line.late === 'landed' ? '; it landed while this line waited'
    : line.late === 'twin' ? '; its twin, one run for both' : '';
  return `reused from ${where} (phase ${line.by.phase}${age}${late}) — ${outcome}`;
}

/**
 * The lines a baseline measured BEFORE boarding could not run (steady-console
 * phase 17, #470) — for the boot prompt, since a baseline taken in place has
 * no session yet to send its note to. Null when every line could run.
 */
export function baselineBootBlock(baseline: Pick<VerifyBaseline, 'commands'> | undefined): string | null {
  const stopped = baseline?.commands.filter((line) => !line.ok && line.environment) ?? [];
  if (!stopped.length) return null;
  return [
    `A note from the console, not an instruction: your §Verification baseline was measured before you boarded, and `
      + `${stopped.length} of its ${baseline!.commands.length} line(s) could not run on the base tree — the machine, not the work:`,
    ...stopped.map((line) => `- \`${line.command}\`${line.chain ? ` (member of \`${line.chain}\`)` : ''}: ${line.environment}`),
    'A line that could not run is no baseline: it inherits nothing, so a red on it at your finish is yours unless the '
      + 'console, measuring it again on the base tree then, finds the same red there.',
  ].join('\n');
}

/** The last run of a line on this very tree — what stands in for measuring it at boarding. */
export function lastRunOn(rows: readonly LedgerRow[], command: string, tree: string): LedgerRow | undefined {
  const folded = foldCommand(command);
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row.command === folded && row.tree === tree && !row.timedOut) return row;
  }
  return undefined;
}

type BaselineLine = Pick<VerifyBaseline['commands'][number],
  'command' | 'ok' | 'code' | 'failures' | 'chain' | 'unreached' | 'tail' | 'environment'>
  & { from?: VerifyBaseline['commands'][number]['from'] };

/**
 * A red command's share of the phase's reds: its own, or inherited. `chain`
 * when the command is a member of a red `&&` chain, run alone (#103).
 */
export type RedShare = {
  command: string; chain?: string; failures: string[];
  /** CI's red (steady-console phase 47, #699): the phase's own, never attributed to another. */
  ci?: true;
};

/**
 * A red the baseline cannot answer for (steady-console phase 17, #566): it
 * names no failing test, its baseline line was red too, and the two reds are
 * not the same red whole — a different exit code or a different tail. Neither
 * the phase's own nor inherited until a person says which: both tails ride it.
 */
export type UndeterminedRed = RedShare & { code: number | null; tail: string; before: { code: number; tail: string } };

/** A red to split: a verdict row, or a chain's member run alone (`chain` set). Its code and output are what a whole red is compared by. */
export type RedRow = Pick<VerifyRun, 'command' | 'failures' | 'unreached'> & Partial<Pick<VerifyRun, 'code' | 'output' | 'ci'>> & { chain?: string };

/**
 * How much of two normalised tails the whole-red comparison reads (#566): their
 * ends, where a red says why — and past the first lines, where two tails of one
 * output cut at different places differ.
 */
export const RED_COMPARE_CHARS = 1_000;

/**
 * A red's tail as two runs of the same red print it alike (#566): colour codes
 * stripped, the whole-output note (its log path and size) dropped, every run of
 * digits masked — a duration, a pid, a date — and whitespace folded.
 */
export function normalisedTail(text: string | undefined): string {
  return stripAnsi(text ?? '')
    .replace(/\[the whole output[^\]\n]*\]/g, '')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Are two reds that name no failing test the same red (#566)? The same exit
 * code and the same normalised tail — the last `RED_COMPARE_CHARS` of it when
 * both are that long, else all of it. A `grep -q` red by construction at every
 * baseline (no output, exit 1) is the same red each time.
 */
export function sameRed(a: { code?: number | null; tail?: string }, b: { code?: number | null; tail?: string }): boolean {
  if (a.code == null || a.code !== b.code) return false;
  const one = normalisedTail(a.tail);
  const two = normalisedTail(b.tail);
  if (one.length < RED_COMPARE_CHARS || two.length < RED_COMPARE_CHARS) return one === two;
  return one.slice(-RED_COMPARE_CHARS) === two.slice(-RED_COMPARE_CHARS);
}

/**
 * Which of a verification's reds are the phase's OWN, which it INHERITED, and
 * which nothing can tell apart (steady-console phase 17, #566 #479 #693).
 *
 * Per command, against that line's baseline:
 *  - a line green (or never measured) on the base tree owns every red it has
 *    now — and so does a line the base tree could not RUN (`environment`, a
 *    Docker engine down, a dependency not installed): a line that could not
 *    run is no baseline, and inherits nothing (#479);
 *  - a red that never reached the files it names, or whose base did not, is own
 *    (one-pool phase 20, #357);
 *  - failures named now are compared test by test with the ones named then:
 *    the ones already there are inherited, the rest own — and against a base
 *    red that named NONE, all of them are own (#566: pytest's FAILED lines read
 *    nothing, and every new failure passed as inherited);
 *  - nothing named now: the two reds are compared WHOLE, by exit code and
 *    normalised tail (`sameRed`) — the same red is inherited, as a `grep -q`
 *    red at every baseline always was; anything else is `undetermined`, and a
 *    person is asked (#693: a 3-second red that ran no test was inherited from
 *    a two-hour red that named real failures).
 * A chain's MEMBER is compared with that member's own line when the baseline
 * broke the chain down too, else with the chain's: green there, every member
 * was green.
 * A red CI concluded (`row.ci`, steady-console phase 47, #699) is never
 * inherited: CI judged the phase's own head, whatever the base tree did.
 */
export function splitReds(
  broke: readonly RedRow[], baseline: readonly BaselineLine[] | undefined,
): { own: RedShare[]; inherited: RedShare[]; undetermined: UndeterminedRed[] } {
  const own: RedShare[] = [];
  const inherited: RedShare[] = [];
  const undetermined: UndeterminedRed[] = [];
  // A line the baseline deferred and never measured (steady-console phase 20)
  // is no baseline: nothing is inherited from it.
  const measured = baseline?.filter((line) => line.from !== 'deferred');
  for (const row of broke) {
    const failures = row.failures ?? [];
    const share = (ids: string[]): RedShare => ({
      command: row.command, ...(row.chain ? { chain: row.chain } : {}), ...(row.ci ? { ci: true as const } : {}), failures: ids,
    });
    const base = measured?.find((line) => line.command === foldCommand(row.command))
      ?? (row.chain ? measured?.find((line) => !line.chain && line.command === foldCommand(row.chain!)) : undefined);
    if (!base || base.ok || row.ci) { own.push(share(failures)); continue; }
    // A line the machine stopped on the base tree said nothing about the work
    // there (#479): whatever is red on it now is the phase's.
    if (base.environment) { own.push(share(failures)); continue; }
    // A red that never reached the files it names checked nothing (one-pool
    // phase 20, #357): it cannot have come with the base tree — the line is
    // the phase's own until it reads what it names.
    // …and a base-tree red that never reached them inherits nothing: the base
    // line read no file, so whatever this one reads now is the phase's.
    if (row.unreached?.length || base.unreached?.length) { own.push(share(failures)); continue; }
    const before = base.failures ?? [];
    if (failures.length) {
      // Failures named now against a base red that named none (#566).
      if (!before.length) { own.push(share(failures)); continue; }
      const mine = failures.filter((id) => !before.includes(id));
      const theirs = failures.filter((id) => before.includes(id));
      if (mine.length) own.push(share(mine));
      if (theirs.length) inherited.push(share(theirs));
      continue;
    }
    // Nothing named now: the whole red (#566, #693). Against a base red that
    // NAMED failures it is never the same red — a red that ran no test is not
    // the suite that failed two hours long — so a person is asked.
    const tail = outputTail(row.output);
    if (!before.length && sameRed({ code: row.code ?? null, tail }, { code: base.code, tail: base.tail ?? '' })) { inherited.push(share([])); continue; }
    undetermined.push({ ...share([]), code: row.code ?? null, tail, before: { code: base.code, tail: base.tail ?? '' } });
  }
  return { own, inherited, undetermined };
}

/**
 * The lines the ledgers once found waiting on a Docker engine that did not
 * answer (steady-console phase 17, #470) — folded commands, whatever their
 * words: a line that hides its Docker call (`task verify:local`) is
 * Docker-backed from the run that showed it, and probed for before it starts.
 */
export function dockerBackedLines(rows: readonly LedgerRow[]): Set<string> {
  const lines = new Set<string>();
  for (const row of rows) if (row.environment && isDockerDown(row.environment)) lines.add(row.command);
  return lines;
}

/** Was this red NOT failing on this run of its line? A cut run, or a red that named nothing, cannot say. */
function cleanFor(row: LedgerRow, id: string): boolean {
  if (row.timedOut) return false;
  if (row.ok) return true;
  return id !== WHOLE_COMMAND && Boolean(row.failures?.length) && !row.failures!.includes(id);
}

/**
 * The phase charged with this red before: the latest verdict row, of another
 * phase, that counted it among its own. A phase that was failed for a red owns
 * it — unless a LATER run of the line was clean of it (control-tower phase 83,
 * fifth amendment): then it was fixed, and a red now is a new one that phase
 * cannot be charged with.
 */
export function ownerFromLedger(
  rows: readonly LedgerRow[], command: string, id: string, self: number,
): number | undefined {
  const folded = foldCommand(command);
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row.command !== folded) continue;
    if (cleanFor(row, id)) return undefined;
    if (row.kind !== 'verify' || row.phase === self) continue;
    if (row.own?.includes(id)) return row.phase;
  }
  return undefined;
}

/**
 * The trees this line was clean of this red on, latest first — each a place
 * the red was NOT, for comparison with the tree it is on now (the `wip` rule).
 */
export function cleanTrees(rows: readonly LedgerRow[], command: string, id: string, limit = 3): string[] {
  const folded = foldCommand(command);
  const out: string[] = [];
  for (let i = rows.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const row = rows[i];
    if (row.command !== folded || !row.tree || !cleanFor(row, id) || out.includes(row.tree)) continue;
    out.push(row.tree);
  }
  return out;
}

/**
 * The HEAD of the latest run of this line on which this red was NOT failing —
 * the far end of the range its introducing commit lies in. A green run
 * qualifies; so does a red one that named its failures and not this one. A
 * cut run, or a red that named nothing, says nothing about it.
 */
export function lastCleanHead(rows: readonly LedgerRow[], command: string, id: string): string | undefined {
  const folded = foldCommand(command);
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row.command !== folded || !row.head) continue;
    if (cleanFor(row, id)) return row.head;
  }
  return undefined;
}

/** A phase's session windows, as the run records them (`attemptWindows`). */
export type SessionWindow = { phase: number; startedAt: string; endedAt?: string };

/**
 * The phases whose session windows hold this instant — none for a moment no
 * session of the run was open. A window opens on the SECOND: git dates a commit
 * to the second, so one made in its session's first second would otherwise
 * read as made before it.
 */
function sessionsAt(at: number, windows: readonly SessionWindow[]): Set<number> {
  const out = new Set<number>();
  if (!Number.isFinite(at)) return out;
  for (const window of windows) {
    const from = Math.floor(Date.parse(window.startedAt) / 1000) * 1000;
    // …and closes at the END of its last millisecond: a file's mtime carries
    // fractions of one, and a write in the session's final millisecond read as
    // after it (control-tower phase 89 — its export rule then set the phase's
    // own file aside as nobody's).
    const to = window.endedAt ? Date.parse(window.endedAt) + 1 : Number.POSITIVE_INFINITY;
    if (Number.isFinite(from) && at >= from && at <= to) out.add(window.phase);
  }
  return out;
}

/** Every phase whose sessions made a commit in the range — the phase itself included. */
export function committers(
  commits: readonly { sha: string; at: string }[], windows: readonly SessionWindow[],
): number[] {
  const owners = new Set<number>();
  for (const commit of commits) for (const phase of sessionsAt(Date.parse(commit.at), windows)) owners.add(phase);
  return [...owners].sort((a, b) => a - b);
}

/**
 * The phase whose SESSIONS made the commits in a range — the owner of a red
 * that appeared there. Exactly one other phase: its owner. Several: every one
 * is named and none is guessed, because only a bisection could say which, and
 * that costs a suite run per commit. A commit no session of the run made
 * (a hand commit, another run's) has no owner here, and neither is the phase
 * itself ever its own inheritance.
 */
export function ownerByCommits(
  commits: readonly { sha: string; at: string }[], windows: readonly SessionWindow[], self: number,
): { owner?: number; candidates?: number[] } {
  const list = committers(commits, windows).filter((phase) => phase !== self);
  if (list.length === 1) return { owner: list[0] };
  return list.length ? { candidates: list } : {};
}

/* ------------------------------------------------------------------ *
 * Uncommitted work (#103's 2026-09-25 comment, the fifth amendment)
 * ------------------------------------------------------------------ */

/** Whose uncommitted path this is: a phase of the run, the verifying phase itself, or nobody sure. */
export type WipOwner = number | 'self' | null;

/**
 * Who wrote each uncommitted path — the phase whose session window holds its
 * last write, the same windows a commit's author is read from. The phase's own
 * sessions answer `self`; a write no session of the run was open for, a write
 * two sessions' windows both hold, and a deleted path (no write time) answer
 * nobody: the rule never guesses.
 */
export function wipOwners(
  paths: readonly { path: string; mtimeMs: number | null }[], windows: readonly SessionWindow[], self: number,
): Map<string, WipOwner> {
  const out = new Map<string, WipOwner>();
  for (const { path, mtimeMs } of paths) {
    const phases = mtimeMs === null ? new Set<number>() : sessionsAt(mtimeMs, windows);
    const only = phases.size === 1 ? [...phases][0] : undefined;
    out.set(path, only === undefined ? null : only === self ? 'self' : only);
  }
  return out;
}

/**
 * A red that is only the WIP's. `changed` is what differs between a tree the
 * line was clean of the red on and the tree it is red on now; when every one
 * of those paths is uncommitted and another phase's session wrote it, that
 * WIP is the introducing change and its phase owns the red — one phase the
 * owner, several all named. Anything else — a committed change among them,
 * the phase's own uncommitted work, a path nobody can be sure of, nothing
 * changed at all — is not a WIP red, and null says so.
 */
export function wipAttribution(
  changed: readonly string[], owners: ReadonlyMap<string, WipOwner>,
): { owner?: number; candidates?: number[]; paths: string[] } | null {
  if (!changed.length) return null;
  const phases = new Set<number>();
  for (const path of changed) {
    const owner = owners.get(path);
    if (typeof owner !== 'number') return null;
    phases.add(owner);
  }
  const list = [...phases].sort((a, b) => a - b);
  const paths = [...changed].sort().slice(0, 20);
  return list.length === 1 ? { owner: list[0], paths } : { candidates: list, paths };
}
