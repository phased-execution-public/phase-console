/**
 * A recovery terminal's closing question (steady-console phase 25, N-22).
 *
 * A recovery session runs in a console terminal the operator may not be
 * watching. It is launched without the CLI's question tool (`--disallowedTools
 * AskUserQuestion`, `agent.ts`) and its brief tells it to END ITS TURN on a
 * real question, in the shape `closingQuestionsOf` reads (`recovery.ts`): the
 * question on a line ending in `?`, the choices lettered beneath it, the one
 * it recommends marked `(Recommended)`.
 *
 * At each `Stop` of such a session the console reads its closing words — the
 * last assistant message of its transcript, read from the file's tail and
 * never whole — and a question there is ONE Decision item on Your turn:
 * `birth: console`, `source: {kind: 'terminal-question', ref: <terminal id>}`,
 * the recovery's plan and phase (phase 0 when it names none). A person's answer
 * is typed back into that terminal (`answerLine`): the chosen option's label
 * and a carriage return. The terminal itself stays a second way to answer.
 */

import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { proseQuestionStep, type PackStep } from './compose.ts';
import { closingQuestionsOf } from './packs.ts';

/** The item's source word — `fold.ts` folds it to the session's own ask. */
export const TERMINAL_QUESTION_SOURCE = 'terminal-question';

/** At most this much of a transcript is read, from its end: the closing message is there. */
export const TRANSCRIPT_TAIL_BYTES = 256 * 1024;

/** The item's last line: where the answer goes. */
const TYPED_BACK = 'Your answer is typed into the recovery session\'s terminal, which carries on from it.';

type Entry = {
  type?: unknown;
  isSidechain?: unknown;
  message?: { id?: unknown; content?: unknown };
};

/** The text blocks of one transcript entry's message, joined; '' when it holds none. */
function textOf(entry: Entry): string {
  const content = entry.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type: 'text'; text: string } =>
      Boolean(block) && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string')
    .map((block) => block.text)
    .join('\n');
}

/** The last `bytes` of a file, from a line boundary; null when it cannot be read. */
function tailOf(path: string, bytes: number): string | null {
  let fd: number | null = null;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    fd = openSync(path, 'r');
    const read = readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, read).toString('utf8');
    // A read that began mid-file began mid-line: its first line is a fragment.
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return null;
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* closed */ }
  }
}

/**
 * The words a session's last turn ENDED on — the text of the last assistant
 * message in its transcript (each of its text blocks, in order), or null when
 * the turn ended on none (a tool call, a person's prompt) or the file cannot
 * be read. Read from the last `maxBytes` only.
 */
export function lastAssistantText(path: string | null | undefined, maxBytes = TRANSCRIPT_TAIL_BYTES): string | null {
  if (!path) return null;
  const tail = tailOf(path, maxBytes);
  if (!tail) return null;
  const lines = tail.split('\n');
  const parts: string[] = [];
  let messageId: unknown;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const raw = lines[i]!.trim();
    if (!raw) continue;
    let entry: Entry;
    try { entry = JSON.parse(raw) as Entry; } catch { continue; }
    if (entry.isSidechain === true) continue;
    if (entry.type === 'user') break;
    if (entry.type !== 'assistant') continue;
    const id = entry.message?.id;
    // One message is written as one line per content block: its earlier
    // blocks share its id. Another message's line ends the closing words.
    if (parts.length && id !== messageId) break;
    const text = textOf(entry);
    if (!parts.length && !text.trim()) {
      // The turn's last act was a tool call, not words: it asked nothing.
      if (Array.isArray(entry.message?.content) && entry.message.content.length) return null;
      continue;
    }
    messageId = id;
    if (text.trim()) parts.unshift(text);
  }
  return parts.length ? parts.join('\n') : null;
}

/**
 * The Decision a recovery terminal's closing words ask a person, or null: the
 * prose-question rule's item (`proseQuestionStep` — one question's lettered
 * choices are its options, the marked one recommended), sourced to the
 * terminal, its last line saying where the answer goes.
 */
export function terminalQuestionStep(text: string | null | undefined, terminalId: string): PackStep | null {
  const step = proseQuestionStep(closingQuestionsOf(text), terminalId);
  if (!step) return null;
  return { ...step, lines: [...step.lines.slice(0, -1), TYPED_BACK], source: { kind: TERMINAL_QUESTION_SOURCE, ref: terminalId } };
}

/**
 * What a person's answer types into the terminal: the chosen option's label,
 * their note after it, on one line, and a carriage return — the key that sends
 * a prompt. Null when there is nothing to type.
 */
export function answerLine(answer: { label?: string | null; note?: string | null }): string | null {
  const words = [answer.label, answer.note].map((word) => String(word ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return words.length ? `${words.join(' — ')}\r` : null;
}
