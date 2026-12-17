/**
 * Where a session's latest turn stands, and whether it has moved since it asked
 * (steady-console phase 29, N-6 and N-33).
 *
 * The presence hooks fire at SessionStart, Stop, Notification and SessionEnd
 * only: a long tool call sends nothing for an hour and looks exactly like a
 * session that has died, and a permission granted sends nothing at all. The
 * machine knows better, and both facts are read here:
 *
 *   - the CLI writes a `tool_use` before it runs the tool and the result when
 *     it returns, so the transcript's last message says whether a turn is open;
 *   - a session that was answered writes again — its transcript, a subagent's
 *     transcript beside it, or a command of its own under its process.
 */

import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ProcessRow } from '../pid.ts';
import { descendantsOf } from '../runner/reap.ts';

export type TurnState = 'open' | 'closed' | 'unknown';

/** The tail a first read takes, and the one a second takes when the first held no message. */
const TAIL_BYTES = [64 * 1024, 1024 * 1024] as const;

/** The CLI's own marks in a user line that is not a prompt. */
const LOCAL_COMMAND = /<(?:command-name|local-command-(?:stdout|caveat))>/;
const INTERRUPTED = '[Request interrupted by user';

type Entry = {
  type?: string;
  subtype?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  message?: { stop_reason?: string | null; content?: unknown };
};

type Block = { type?: string; text?: string };

/** What one line says of the turn — `null` when it says nothing. */
function said(entry: Entry): TurnState | null {
  if (entry.isSidechain || entry.isMeta) return null;
  if (entry.type === 'system') {
    return entry.subtype === 'turn_duration' || entry.subtype === 'stop_hook_summary' ? 'closed' : null;
  }
  const content = entry.message?.content;
  const blocks: Block[] = Array.isArray(content) ? content as Block[]
    : typeof content === 'string' ? [{ type: 'text', text: content }] : [];
  if (entry.type === 'assistant') {
    const stop = entry.message?.stop_reason;
    if (stop === 'tool_use' || blocks.some((block) => block.type === 'tool_use')) return 'open';
    if (stop === 'end_turn' || stop === 'stop_sequence' || stop === 'max_tokens') return 'closed';
    // Thinking alone is a turn still being written.
    return blocks.length && blocks.every((block) => String(block.type).includes('thinking')) ? 'open' : 'closed';
  }
  if (entry.type === 'user') {
    if (blocks.some((block) => block.type === 'tool_result')) return 'open';
    const text = blocks.map((block) => block.text ?? '').join(' ');
    if (text.includes(INTERRUPTED)) return 'closed';
    if (LOCAL_COMMAND.test(text)) return null;
    return text.trim() || blocks.length ? 'open' : null;
  }
  return null;
}

/** The last `bytes` of a file, and whether that was the whole of it. */
function tailOf(path: string, bytes: number): { text: string; whole: boolean } {
  const size = statSync(path).size;
  const from = Math.max(0, size - bytes);
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(size - from);
    const read = readSync(fd, buffer, 0, buffer.length, from);
    return { text: buffer.subarray(0, read).toString('utf8'), whole: from === 0 };
  } finally {
    closeSync(fd);
  }
}

/** Where the latest turn of this transcript stands. A file that cannot be read says nothing. */
export function turnStateOf(path: string | undefined): TurnState {
  if (!path) return 'unknown';
  try {
    for (const bytes of TAIL_BYTES) {
      const { text, whole } = tailOf(path, bytes);
      const lines = text.split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]) continue;
        let entry: Entry;
        try { entry = JSON.parse(lines[i]) as Entry; } catch { continue; }
        const state = said(entry);
        if (state) return state;
      }
      // Nothing said: a whole file with no message is a session at rest.
      if (whole) return 'closed';
    }
  } catch {
    return 'unknown';
  }
  return 'unknown';
}

/** When this session last wrote — its transcript, or a subagent's beside it. Null when neither can be read. */
export function transcriptWrittenAt(path: string | undefined): number | null {
  if (!path) return null;
  let newest: number | null = null;
  const see = (file: string) => {
    try {
      const at = statSync(file).mtimeMs;
      if (newest === null || at > newest) newest = at;
    } catch { /* not there: it says nothing */ }
  };
  see(path);
  const subagents = join(path.replace(/\.jsonl$/, ''), 'subagents');
  try {
    for (const name of readdirSync(subagents)) if (name.endsWith('.jsonl')) see(join(subagents, name));
  } catch { /* most sessions have none */ }
  return newest;
}

/**
 * A command the session's own shell tool started after `sinceMs` is running
 * under it: the ask it was waiting on was answered and it is working. Claude
 * Code runs each command through its shell snapshot, which tells a tool's
 * shell from the servers and hooks it also keeps as children.
 */
export function toolShellSince(rows: readonly ProcessRow[], pid: number, sinceMs: number): boolean {
  return descendantsOf(rows, pid)
    .some((row) => row.startedMs != null && row.startedMs > sinceMs && row.command.includes('shell-snapshots'));
}
