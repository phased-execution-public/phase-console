/**
 * Whose port is it (steady-console phase 18, N-33)?
 *
 * Measured across the machine's consoles: a §Verification line that starts a
 * dev server met `EADDRINUSE` on a port another console's run — or a cut line
 * of this one — had left a server listening on, and read red, charged to a
 * phase whose work was fine. A line red on a port somebody else holds is the
 * machine's, not the work's: `environment`, naming the holder and the run
 * that left it. Two names, read by `verifyPhase` (and, from phase 20, by
 * whatever keeps port history):
 *
 *   - `portsInUse(output)` — the ports a line of output names beside the
 *     words a server prints when its port is taken;
 *   - `holderOf(port, since)` — the live listener on that port, if it started
 *     before `since` (the line's own start), and whose it is.
 *
 * Every question about a process goes through `pid.ts` — the one place that
 * asks (`listeners`, `processTable`, `cwdOf`).
 */

import { basename, sep } from 'node:path';

import { cwdOf, listeners, processTable } from '../pid.ts';
import { listInstances } from '../../shared/instances.mjs';
import { sessionReaper } from './reap.ts';

/** What a server prints when its port is taken: node, vite, Playwright, Next, Python. */
const IN_USE = /EADDRINUSE|already in use|is already used|is in use/i;
/** A port on such a line: `127.0.0.1:3101`, `:::3101`, `localhost:3000`, `Port 5173`. */
const PORT_ON_LINE = /(?::|\bport\s+)(\d{2,5})(?!\d)/gi;

/** The ports a command's output says were already in use, in the order it names them. */
export function portsInUse(output: string): number[] {
  const ports: number[] = [];
  for (const line of output.split('\n')) {
    if (!IN_USE.test(line)) continue;
    for (const match of line.matchAll(PORT_ON_LINE)) {
      const port = Number(match[1]);
      if (port > 0 && port <= 65_535 && !ports.includes(port)) ports.push(port);
    }
  }
  return ports;
}

/** The process holding a port, and whose it is. */
export type PortHolder = {
  port: number;
  pid: number;
  command: string;
  /** Its working directory, when the machine would say. */
  cwd: string | null;
  startedMs: number;
  /** Whose it is, in words: a recorded survivor, a session's job, another console's run, an export, or nobody known. */
  owner: string;
};

/** A process a cut line of THIS console left alive (`runOne`'s survivors), by pid. */
const survivors = new Map<number, { startedMs: number | null; line: string; at: number }>();
/** How many survivors are remembered — a bound, not a promise. */
const SURVIVORS_KEPT = 64;

/** `runOne` names what a cut left alive; a later line red on its port reads the name here. */
export function noteSurvivor(pid: number, startedMs: number | null, line: string): void {
  survivors.set(pid, { startedMs, line, at: Date.now() });
  while (survivors.size > SURVIVORS_KEPT) survivors.delete(survivors.keys().next().value!);
}

/** Forget every recorded survivor (tests). */
export function forgetSurvivors(): void {
  survivors.clear();
}

/**
 * The listener on `port` that started before `since` — the line's own start —
 * and whose it is; null when nothing listens, when the listener started with
 * or after the line (the line's own server), or when its start cannot be
 * read (nothing is proved, so the red stands). `lstart` has one-second
 * resolution: a holder counts as earlier only when its whole second ended
 * before the line began.
 */
export async function holderOf(port: number, since: number): Promise<PortHolder | null> {
  const entry = ((await listeners()) ?? []).find((listener) => listener.port === port);
  if (!entry) return null;
  const row = ((await processTable()) ?? []).find((one) => one.pid === entry.pid);
  const startedMs = row?.startedMs ?? null;
  if (startedMs === null || startedMs + 1_000 > since) return null;
  const cwd = await cwdOf(entry.pid);
  return {
    port, pid: entry.pid, command: row?.command || entry.command, cwd, startedMs,
    owner: ownerOf(entry.pid, startedMs, cwd),
  };
}

/**
 * Whose a holder is, in this order: a survivor this console recorded; a
 * session's descendant the reaper recorded (plan, phase); the registered
 * console whose root holds the holder's working directory — with the plan and
 * run id read off a `.worktrees/runs/<slug>/<runId>/` path (or a state
 * directory's `runs/<instance>/<slug>/worktrees/<runId>/`); a console's
 * verification export (`pc-verify-export-`); otherwise nobody this console
 * knows.
 */
export function ownerOf(pid: number, startedMs: number | null, cwd: string | null): string {
  const survivor = survivors.get(pid);
  if (survivor && (survivor.startedMs === null || startedMs === null || survivor.startedMs === startedMs)) {
    return `left alive by a cut §Verification line of this console (\`${survivor.line.slice(0, 120)}\`)`;
  }
  const recorded = sessionReaper.recordedBy(pid, startedMs);
  if (recorded?.slug) {
    return `started by the session of ${recorded.slug}${recorded.phase != null ? ` phase ${recorded.phase}` : ''} on this console`;
  }
  if (cwd) {
    const run = /[/\\]\.worktrees[/\\]runs[/\\]([^/\\]+)[/\\]([^/\\]+)(?:[/\\]|$)/.exec(cwd)
      ?? /[/\\]runs[/\\]([^/\\]+)[/\\]([^/\\]+)[/\\]worktrees[/\\]([^/\\]+)(?:[/\\]|$)/.exec(cwd);
    let instances: { id: string; root?: string; name?: string }[] = [];
    try { instances = listInstances() as typeof instances; } catch { instances = []; }
    const home = instances
      .filter((one) => typeof one.root === 'string' && (cwd === one.root || cwd.startsWith(`${one.root}${sep}`)))
      .sort((a, b) => (b.root?.length ?? 0) - (a.root?.length ?? 0))[0]
      // A state directory's tree names its console by id (`runs/<id>/<slug>/worktrees/<runId>`).
      ?? (run && run[3] ? instances.find((one) => one.id === run[1]) : undefined);
    const named = home ? `console ${home.name ?? (home.root ? basename(home.root) : home.id)}` : null;
    if (run) {
      const [slug, runId] = run[3] ? [run[2], run[3]] : [run[1], run[2]];
      return `${named ?? 'a console'}'s run ${runId} of ${slug}`;
    }
    if (/[/\\]pc-verify-export-[^/\\]*/.test(cwd)) return `${named ? `${named}'s` : "a console's"} verification export`;
    if (named) return `a process in ${named}'s tree`;
  }
  return 'no console or session this console knows';
}

/** The `environment` sentence for a line red on a port somebody else holds. */
export function portHeldWords(holder: PortHolder): string {
  const where = holder.cwd ? `, in ${holder.cwd}` : '';
  return `port ${holder.port} is held by pid ${holder.pid} (\`${holder.command.slice(0, 120)}\`${where}) — ${holder.owner} — `
    + 'since before this line started; stop it, then run the line again — the machine, not the work';
}
