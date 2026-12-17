/**
 * A session stopped at a prompt, as an item of Your turn (steady-console phase
 * 29, N-6): which wait it is, whether it still stands, and the one item that
 * names its terminal. Pure — the sweep that reads the registry and raises and
 * closes the items is `ServiceBase.noticeSessionPrompts`.
 */

import { SESSION_PROMPT_SOURCE } from '../human-steps.ts';
import { TRANSCRIPT_GRACE_MS, type SessionRecord, type WaitingKind } from '../sessions/registry.ts';
import { transcriptWrittenAt } from '../sessions/turn-state.ts';

/** The `source.kind` of an item raised for a wait — its ref is `<sessionId>@<since>`, one item per episode. */
export { SESSION_PROMPT_SOURCE };

export function promptRef(sessionId: string, since: string): string {
  return `${sessionId}@${since}`;
}

export function parsePromptRef(ref: string | undefined): { sessionId: string; since: string } | null {
  const at = ref?.lastIndexOf('@') ?? -1;
  return at > 0 ? { sessionId: ref!.slice(0, at), since: ref!.slice(at + 1) } : null;
}

/** One wait: when it began, the latest time it asked, what it wants. */
export type PromptEpisode = { since: string; at: string; kind: WaitingKind; note?: string };

/**
 * The wait a session is parked on, if it is: the open one, or one the registry
 * capped as unanswered that the session has not moved past since.
 */
export function promptEpisode(record: Pick<SessionRecord, 'waiting' | 'lastWait' | 'lastSeen'>): PromptEpisode | null {
  const open = record.waiting;
  if (open) return { since: open.since, at: open.at ?? open.since, kind: open.kind, ...(open.note ? { note: open.note } : {}) };
  const last = record.lastWait;
  if (last?.outcome !== 'unanswered' || Date.parse(record.lastSeen) > Date.parse(last.clearedAt)) return null;
  return { since: last.since, at: last.since, kind: last.kind, ...(last.note ? { note: last.note } : {}) };
}

/** It has written since `since` — its transcript, or a subagent's: the ask was answered. */
export function movedSince(record: Pick<SessionRecord, 'transcript'>, since: string): boolean {
  const written = transcriptWrittenAt(record.transcript);
  return written !== null && written > Date.parse(since) + TRANSCRIPT_GRACE_MS;
}

/** The act each kind of wait is, in words; the terminal's name follows. */
const ACT: Readonly<Record<WaitingKind, string>> = Object.freeze({
  permission: 'Answer the permission prompt',
  elicitation: 'Answer the question',
  input: 'Give the next instruction',
});

/** How a person finds it: the terminal's device, its process, or a session of this console. */
function terminalName(record: Pick<SessionRecord, 'kind' | 'tty' | 'pid'>): string {
  if (record.kind === 'agent') return 'in a console session';
  if (record.tty) return `on ${record.tty}`;
  return record.pid ? `in the terminal with pid ${record.pid}` : 'in a terminal';
}

/** The item a wait raises — its step, as the ledger declares it. */
export function promptStep(record: SessionRecord, episode: PromptEpisode): Record<string, unknown> {
  const terminal = [record.tty, record.pid ? `pid ${record.pid}` : null, record.cwd].filter(Boolean).join(' · ');
  return {
    kind: 'interactive-prompt',
    why: 'decision',
    title: `${ACT[episode.kind]} waiting ${terminalName(record)}`,
    lines: [
      record.kind === 'agent' ? `Open the session on the Sessions page. ${terminal}` : `Terminal: ${terminal}`,
      ...(episode.note ? [`It asked: ${episode.note}`] : []),
      'This closes by itself once the session moves on.',
    ],
    where: 'host',
    proofType: 'attest',
    source: { kind: SESSION_PROMPT_SOURCE, ref: promptRef(record.sessionId, episode.since) },
  };
}
