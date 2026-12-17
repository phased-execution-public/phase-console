/**
 * A recovery terminal's closing question (steady-console phase 25, N-22).
 *
 * A recovery session runs without the CLI's question tool and is told to end
 * its turn on its question (agent.test.ts AG-25, recovery-sessions.test.ts
 * RS-25). Here: what the console does at that session's `Stop`.
 *
 * TQ-1  the closing words are the transcript's last assistant message, read
 *       from the tail; a question with lettered choices is ONE Decision, its
 *       marked choice recommended; the answer line is the label and a CR.
 * TQ-2  a Stop on "Which artefact is wrong?" (A, B — B recommended) raises ONE
 *       item in `groups.decide`, sourced `terminal-question`; a second Stop on
 *       the same words raises nothing; no session-ask row beside it; the answer
 *       types the label and a carriage return into the terminal, and the item
 *       reads Passed.
 * TQ-3  with the terminal ended the answer is 409 and the item closes saying
 *       so; a later Stop whose turn ends on no question closes the open one
 *       (`turn.closed-stale`).
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionEvent } from '../server/terminal.ts';

process.env.PHASE_CONSOLE_LOG = '';

const turn = await import('./turn-harness.ts');
const { Terminals } = await import('../server/terminal.ts');
const { recent } = await import('../server/log.ts');
const { answerLine, lastAssistantText, terminalQuestionStep, TERMINAL_QUESTION_SOURCE } = await import('../server/turn/terminal-question.ts');

const QUESTION = 'The handoff reads complete, and INDEX.md reads blocked for the same phase.\n\n'
  + 'Which artefact is wrong?\n\n'
  + 'A) The handoff — reopen the phase\n'
  + 'B) The INDEX row — correct it (Recommended)';

const line = (value: unknown) => JSON.stringify(value);
const said = (id: string, text: string) => line({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] } });
const toolCall = (id: string) => line({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } });
const toolResult = () => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } });

function transcript(dir: string, name: string, lines: string[]): string {
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

test('TQ-1: the closing words are the last assistant message, read from the tail; lettered choices are the options, the marked one recommended', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-tq1-'));
  try {
    const file = transcript(dir, 'one', [
      line({ type: 'user', message: { role: 'user', content: 'Recover alpha P3' } }),
      said('msg_1', 'I read the handoff and INDEX.md.'),
      toolCall('msg_1'),
      toolResult(),
      said('msg_2', QUESTION),
      line({ type: 'system', subtype: 'stop_hook_summary' }),
    ]);
    assert.equal(lastAssistantText(file), QUESTION, 'the last message, nothing of the one before the tool call');
    assert.equal(lastAssistantText(file, 600), QUESTION, 'a tail that begins mid-file drops its first, partial line');
    assert.equal(lastAssistantText(transcript(dir, 'tool', [said('msg_1', 'Which one?'), toolCall('msg_2')])), null,
      'a turn whose last act was a tool call ended on no words');
    assert.equal(lastAssistantText(join(dir, 'missing.jsonl')), null);

    const step = terminalQuestionStep(QUESTION, 'a1b2c3d4e5f6');
    assert.ok(step);
    assert.equal(step.kind, 'decision');
    assert.equal(step.title, 'Which artefact is wrong?');
    assert.deepEqual(step.options.map((option) => option.label), ['The handoff — reopen the phase', 'The INDEX row — correct it']);
    assert.equal(step.recommended, 'c2', 'B is recommended');
    assert.deepEqual(step.source, { kind: TERMINAL_QUESTION_SOURCE, ref: 'a1b2c3d4e5f6' });
    assert.match(step.lines.at(-1)!, /typed into the recovery session's terminal/);
    assert.equal(terminalQuestionStep('All fixed: the board reads done.', 'a1b2c3d4e5f6'), null, 'words that ask nothing raise nothing');

    assert.equal(answerLine({ label: 'The INDEX row — correct it' }), 'The INDEX row — correct it\r');
    assert.equal(answerLine({ label: 'Yes', note: 'and say why\nin the handoff' }), 'Yes — and say why in the handoff\r');
    assert.equal(answerLine({}), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

type FakePty = { written: string[]; exit: (code: number) => void };

/** The turn harness, with a terminal manager whose ptys are fakes — and a live recovery terminal in it. */
async function recoveryConsole(claudeSessionId: string) {
  const h = turn.harness();
  const inner = h.svc as unknown as { terminals: InstanceType<typeof Terminals>; onSessionEvent: (event: SessionEvent) => void };
  const ptys: FakePty[] = [];
  inner.terminals = new Terminals({
    allowed: false, agentAllowed: true, cwd: () => h.root,
    spawn: () => {
      const pty = {
        pid: 4242, written: [] as string[], exit: (_code: number) => {},
        onData() {}, onExit(listener: (event: { exitCode: number }) => void) { pty.exit = (code) => listener({ exitCode: code }); },
        write(data: string) { pty.written.push(data); }, resize() {}, kill() {},
      };
      ptys.push(pty);
      return pty as never;
    },
    onSession: (event: SessionEvent) => inner.onSessionEvent(event),
  } as never);
  const minted = await inner.terminals.mint(undefined, undefined, {
    kind: 'claude', file: 'claude', args: ['--disallowedTools', 'AskUserQuestion', '--session-id', claudeSessionId, 'brief'],
    label: `Recover ${turn.SLUG} P3`,
    meta: { claudeSessionId, intent: 'recovery', recovery: { kind: 'plan-repair', slug: turn.SLUG, phase: 3 } },
  } as never);
  assert.equal(minted.ok, true, JSON.stringify(minted));
  const terminalId = (minted as { sessionId: string }).sessionId;
  const dir = mkdtempSync(join(tmpdir(), 'pc-tq-transcript-'));
  const stop = (lines: string[]) => {
    const file = transcript(dir, `t-${Date.now()}-${Math.random().toString(16).slice(2)}`, lines);
    h.svc.ingestSessionEvent({ session_id: claudeSessionId, event: 'Stop', cwd: h.root, transcript_path: file, at: new Date().toISOString() });
  };
  h.svc.ingestSessionEvent({ session_id: claudeSessionId, event: 'SessionStart', cwd: h.root, source: 'startup', at: new Date().toISOString() });
  return {
    h, ptys, terminalId, stop,
    questions: () => h.svc.humanStepsNow().all().filter((step) => step.source?.kind === TERMINAL_QUESTION_SOURCE),
    cleanup: () => { h.cleanup(); rmSync(dir, { recursive: true, force: true }); },
  };
}

const openItems = (body: Record<string, unknown>) => Object.entries(body.groups as Record<string, { item: string; source?: string }[]>)
  .filter(([group]) => group !== 'done').flatMap(([group, items]) => items.map((item) => ({ group, ...item })));

test('TQ-2: a Stop on a lettered question raises ONE Decision; the same words again raise nothing; the answer is typed into the terminal and the item reads Passed', async () => {
  const c = await recoveryConsole('11111111-2222-4333-8444-5555555555aa');
  try {
    c.stop([said('msg_1', 'I compared the two.'), toolCall('msg_1'), toolResult(), said('msg_2', QUESTION)]);
    const raised = c.questions();
    assert.equal(raised.length, 1, 'one item');
    const step = raised[0]!;
    assert.equal(step.birth, 'console');
    assert.equal(step.source?.ref, c.terminalId, 'sourced to the terminal');
    assert.equal(step.slug, turn.SLUG);
    assert.equal(step.phase, 3, 'on the recovery\'s plan and phase');
    assert.deepEqual(step.options?.map((option) => option.label), ['The handoff — reopen the phase', 'The INDEX row — correct it']);
    assert.deepEqual(step.options?.filter((option) => option.recommended).map((option) => option.id), ['c2'], 'B marked');
    assert.ok(recent(400).some((entry) => entry.event === 'terminal.question-raised' && JSON.stringify(entry).includes(step.id)));

    const view = (await turn.call(c.h.svc, 'GET', '/api/turn')).body;
    const items = openItems(view);
    const item = items.find((one) => one.item === step.id || (one as { rows?: string[] }).rows?.some((row) => row.endsWith(step.id)));
    assert.equal(item?.group, 'decide', `in groups.decide: ${JSON.stringify(items.map((one) => [one.group, one.item]))}`);
    assert.equal(items.filter((one) => one.source === 'session-ask').length, 0, 'no session-ask row beside it');

    c.stop([said('msg_1', 'I compared the two.'), toolCall('msg_1'), toolResult(), said('msg_2', QUESTION)]);
    assert.equal(c.questions().length, 1, 'the same words at a second Stop raise nothing');

    const answered = await turn.call(c.h.svc, 'POST', `/api/human-steps/${step.id}/answer`, { option: 'c2' });
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    assert.deepEqual(c.ptys[0]!.written, ['The INDEX row — correct it\r'], 'the label and a carriage return, typed into that terminal');
    assert.equal(c.h.svc.humanStepsNow().get(step.id)?.state, 'proven', 'the item reads Passed');
    assert.equal(c.h.resumed.length, 0, 'nothing resumed: the terminal carries on from the typed answer');
    assert.ok(recent(400).some((entry) => entry.event === 'terminal.question-answered' && JSON.stringify(entry).includes(step.id)));
  } finally { c.cleanup(); }
});

test('TQ-3: an answer to an ended terminal is 409 and closes the item; a Stop that asks nothing closes the open one (turn.closed-stale)', async () => {
  const c = await recoveryConsole('11111111-2222-4333-8444-5555555555bb');
  try {
    c.stop([said('msg_2', QUESTION)]);
    const first = c.questions()[0]!;
    assert.ok(first, 'raised');
    // The session carried on in its own terminal: its next turn ends on no question.
    c.stop([said('msg_3', 'I corrected the INDEX row; the board reads phase 3 done.')]);
    const closed = c.h.svc.humanStepsNow().get(first.id);
    assert.equal(closed?.state, 'dismissed', 'a turn that asks nothing closes the open question');
    assert.ok(recent(400).some((entry) => entry.event === 'turn.closed-stale' && JSON.stringify(entry).includes(first.id)));

    // Asked again, then the terminal ends before anybody answers.
    c.stop([said('msg_4', QUESTION.replace('Which artefact', 'Which file'))]);
    const second = c.questions().find((step) => step.state !== 'dismissed')!;
    assert.ok(second, 'a new question is a new item');
    c.ptys[0]!.exit(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const refused = await turn.call(c.h.svc, 'POST', `/api/human-steps/${second.id}/answer`, { option: 'c1' });
    assert.equal(refused.status, 409);
    assert.match(String(refused.body.error), /The recovery session that asked this has ended/);
    const after = c.h.svc.humanStepsNow().get(second.id);
    assert.equal(after?.state, 'dismissed', 'the item closes');
    assert.match(String(after?.note ?? ''), /has ended, so an answer has nowhere to go/, 'saying so');
    assert.deepEqual(c.ptys[0]!.written, [], 'nothing was typed');
  } finally { c.cleanup(); }
});
