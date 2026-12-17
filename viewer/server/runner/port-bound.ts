/**
 * Which §Verification lines bind machine ports (steady-console phase 20, #428).
 *
 * Measured on the hub (plan `tf-zod-4-6-6`, phase 1): the session's own `pnpm
 * verify:local` failed its e2e lane in 0 s on `:3101 is in use` — the port was
 * held by `next dev -p 3102`, started by the console's BASELINE of the same
 * line, running beside the session in a clean export of the boarding head. A
 * branch and a worktree keep two checkouts apart; nothing keeps two dev
 * servers off one port. So a line that binds ports never runs beside a live
 * session of the run in its repository: a cheap one is measured before the
 * boarding, a long or unmeasured one at the verdict, when the lane holds its
 * grant and no session is in it (`runner-attempt.ts` `takeBaseline`).
 *
 * A line is port-bound by the first of three sources:
 *
 *   - `marker` — the plan says so: a trailing bash comment `# port-bound`,
 *     optionally with the ports (`# port-bound 3100-3106`, `# port-bound
 *     3100,3101`); the line runs unchanged;
 *   - `history` — a ledger row of the same line, among its last
 *     `VERIFY_HISTORY_WINDOW`, whose run listened on a port (`ports`, sampled
 *     by `verify.ts` while it ran) or whose tail or environment names a port in
 *     use (`portsInUse`, or a bare `EADDRINUSE`) — the collision the thread
 *     measured was the SESSION's run, which no ledger row holds, so a red
 *     naming a taken port counts as much as a listener;
 *   - `e2e-lead` — Playwright, Cypress, or a package-manager script whose name
 *     holds `e2e`: they boot their own servers.
 *
 * Every other line is null, and runs exactly as it always did.
 */

import { commandWords, packageArgs, splitComment } from '../load-reading.ts';
import { portsInUse } from './ports.ts';
import { foldCommand } from './verify.ts';
import { VERIFY_HISTORY_WINDOW, type LedgerRow } from './verify-ledger.ts';

/** How long a port-bound line's longest recent run may take and still be measured BEFORE the boarding. */
export const PORT_BOUND_BEFORE_MAX_MS = 5 * 60_000;

/** Why a line is port-bound, and the ports it is known to bind (when anything named them). */
export type PortBound = { by: 'marker' | 'history' | 'e2e-lead'; ports?: number[] };

/** The marker's word, anywhere in the line's trailing comment (`# heavy # port-bound 3100-3106`). */
const MARKER = /(?:^|[\s#])port-bound\b([\s\d,–-]*)/;
/** The most ports one range in a marker expands to — a bound, not a promise. */
const MARKER_RANGE_MAX = 64;
/** The words of a port taken with no number beside them. */
const BARE_IN_USE = /\bEADDRINUSE\b/;
/** The leads that boot their own servers. */
const E2E_LEADS = new Set(['playwright', 'cypress']);
/** `npm`-shaped runners, whose script name decides. */
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** Leads that run the next word as the program (`npx playwright test`). */
const RUNS_NEXT = new Set(['npx', 'bunx']);

/** The ports a marker names: `3100-3106`, `3100,3101`, `3100 3101`. */
function markerPorts(spec: string): number[] {
  const ports: number[] = [];
  for (const match of spec.matchAll(/(\d{2,5})(?:\s*[-–]\s*(\d{2,5}))?/g)) {
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    if (!(from > 0 && to <= 65_535 && to >= from)) continue;
    for (let port = from; port <= Math.min(to, from + MARKER_RANGE_MAX - 1); port += 1) {
      if (!ports.includes(port)) ports.push(port);
    }
  }
  return ports;
}

/** The marker, when the line carries one. */
function markerOf(command: string): PortBound | null {
  const { comment } = splitComment(command);
  const match = comment ? MARKER.exec(comment) : null;
  if (!match) return null;
  const ports = markerPorts(match[1] ?? '');
  return { by: 'marker', ...(ports.length ? { ports } : {}) };
}

/** The line's own history: a recent run that listened on a port, or a red naming one in use. */
function historyOf(command: string, rows: readonly LedgerRow[]): PortBound | null {
  const folded = foldCommand(command);
  const recent = rows.filter((row) => row.command === folded && !row.chain).slice(-VERIFY_HISTORY_WINDOW);
  let bound = false;
  const ports = new Set<number>();
  for (const row of recent) {
    for (const port of row.ports ?? []) { ports.add(port); bound = true; }
    for (const text of [row.tail, row.environment]) {
      if (!text) continue;
      const named = portsInUse(text);
      for (const port of named) ports.add(port);
      if (named.length || BARE_IN_USE.test(text)) bound = true;
    }
  }
  if (!bound) return null;
  return { by: 'history', ...(ports.size ? { ports: [...ports].sort((a, b) => a - b) } : {}) };
}

/** Does any command of the line lead with an e2e runner, or run a package-manager script named for e2e? */
export function e2eLead(command: string): boolean {
  for (const words of commandWords(command)) {
    let [lead, ...rest] = words;
    let base = lead!.split('/').pop()!;
    if (RUNS_NEXT.has(base)) {
      const next = rest.findIndex((word) => !word.startsWith('-'));
      if (next < 0) continue;
      [lead, ...rest] = rest.slice(next);
      base = lead!.split('/').pop()!;
    }
    if (E2E_LEADS.has(base)) return true;
    if (!PACKAGE_MANAGERS.has(base)) continue;
    const args = packageArgs(rest);
    // `pnpm exec playwright test`, `npm exec -- cypress run`
    if (args[0] === 'exec' || args[0] === 'dlx' || args[0] === 'x') {
      const program = args.slice(1).find((word) => word !== '--');
      if (program && E2E_LEADS.has(program.split('/').pop()!)) return true;
      continue;
    }
    const script = args[0] === 'run' || args[0] === 'run-script' ? args[1] : args[0];
    if (script && /e2e/i.test(script)) return true;
  }
  return false;
}

/**
 * Is this §Verification line port-bound, and why — the marker first, then its
 * history in `rows` (this console's ledgers), then its lead. Null: an ordinary
 * line, which runs exactly as it always did.
 */
export function portBoundOf(command: string, rows: readonly LedgerRow[]): PortBound | null {
  return markerOf(command) ?? historyOf(command, rows) ?? (e2eLead(command) ? { by: 'e2e-lead' } : null);
}

/**
 * A line's cost, for the before-the-boarding rule: its longest run among its
 * last `VERIFY_HISTORY_WINDOW` ledger rows (a cut one counts at what it ran
 * before the cut — longer than its clock). Null when it was never measured:
 * nothing unknown lengthens a boarding.
 */
export function longestRecentRunMs(command: string, rows: readonly LedgerRow[]): number | null {
  const folded = foldCommand(command);
  const runs = rows
    .filter((row) => row.command === folded && !row.chain && Number.isFinite(row.ms) && row.ms > 0)
    .slice(-VERIFY_HISTORY_WINDOW);
  return runs.length ? Math.max(...runs.map((row) => row.ms)) : null;
}

/** A port-bound line as a clause: `` `pnpm e2e` (e2e lead) `` / `` `x` (# port-bound: 3100-3102) ``. */
export function portBoundWords(command: string, bound: PortBound): string {
  const ports = bound.ports?.length ? `: ${portsWords(bound.ports)}` : '';
  const by = bound.by === 'marker' ? '# port-bound' : bound.by === 'history' ? 'its runs bound a port' : 'an e2e runner';
  return `\`${command.slice(0, 160)}\` (${by}${ports})`;
}

/** `3100-3103, 8080` — consecutive ports as a range. */
export function portsWords(ports: readonly number[]): string {
  const sorted = [...new Set(ports)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j += 1;
    out.push(j > i ? `${sorted[i]}-${sorted[j]}` : String(sorted[i]));
    i = j + 1;
  }
  return out.join(', ');
}
