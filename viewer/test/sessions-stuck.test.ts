/**
 * A session waiting at a prompt raises one item, and the stuck check tells the
 * truth (steady-console phase 29, N-6 and N-33).
 *
 *   SS-1  a wait past SESSION_PROMPT_ITEM_MS raises ONE item naming its
 *         terminal, with ONE push; one short of it raises nothing
 *   SS-2  a permission prompt the ask channel already pushed raises the item
 *         without a second push, and its ask row folds into that item
 *   SS-3  a console restart raises and pushes nothing again
 *   SS-4  the item closes when the session moves on or ends, and a person's
 *         dismissal is not undone
 *   SS-5  a permission answered and then a long command running is not a wait:
 *         a tool shell under the session, started after the ask
 *   SS-6  (Pro) a heartbeating session is never `sessions.suspect`
 *   SS-7  (Pro) a session mid-turn, or at a prompt, is never `sessions.suspect`
 *   SS-8  (Pro) a silent one is said once, and a restart does not say it again
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn as spawnProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { removeSandbox } from './spawn-console.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { recent: recentLog } = await import('../server/log.ts');
const { setProcessTableReader } = await import('../server/pid.ts');
const { SESSION_PROMPT_ITEM_MS } = await import('../shared/attention-model.js');
const { nextReminderAt } = await import('../server/human-steps.ts');
const { stalePass } = await import('../server/turn/stale.ts');

const SCRIPTS = join(SKILL_DIR, 'scripts');
const MIN = 60_000;

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */

const PLAN = `---
slug: alpha
created: 2026-08-06
status: active
phases: 1
---

# alpha

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | schema | — | — | app | it works |

## Phases

### Phase 1 — schema
- **Size:** S
`;

/** A repository with one plan, removed when the test ends. */
function scratch(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'pc-stuck-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'alpha.md'), PLAN, 'utf8');
  t.after(() => removeSandbox(root));
  return root;
}

/** What a push said: the ask's tag names its session, the step's url its item. */
type Push = { category: string; said: string };

async function open(root: string, pushed: Push[]): Promise<InstanceType<typeof Service>> {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: false,
    scriptsDir: SCRIPTS, logFile: null, converge: false, remoteHosts: [], remoteUsers: [],
  } as never);
  svc.push.announce = ((category: string, payload: object) => {
    pushed.push({ category, said: JSON.stringify(payload) });
  }) as never as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  await svc.bootSettled;
  await svc.converger.idle();
  return svc;
}

/** A process that is its own session's pid: its own, so no start supersedes another's. */
function liveProcess(t: TestContext): number {
  const child = spawnProcess(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
  t.after(() => { child.kill('SIGKILL'); });
  return child.pid!;
}

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

/** A transcript as Claude Code writes it, last written `writtenAgo` ms ago. */
function transcript(root: string, id: string, entries: object[], writtenAgo: number): string {
  const file = join(root, `${id}.jsonl`);
  writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n', 'utf8');
  const at = new Date(Date.now() - writtenAgo);
  utimesSync(file, at, at);
  return file;
}

const prompted = { type: 'user', message: { role: 'user', content: 'do the thing' } };
const ranTool = { type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: {} }] } };
const answered = { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } };

/** A session a person started `startedAgo` ms ago in a terminal. */
function start(
  svc: InstanceType<typeof Service>, root: string, id: string,
  opts: { pid?: number; startedAgo: number; transcript?: string; tty?: string },
): void {
  svc.ingestSessionEvent({
    session_id: id, event: 'SessionStart', cwd: root, source: 'startup', at: ago(opts.startedAgo),
    ...(opts.pid ? { pid: opts.pid } : {}), ...(opts.transcript ? { transcript_path: opts.transcript } : {}),
    ...(opts.tty ? { tty: opts.tty } : {}),
  });
}

/** The CLI's own notification that the session is waiting on the person. */
function waits(svc: InstanceType<typeof Service>, root: string, id: string, type: string, sinceAgo: number, message: string): void {
  svc.ingestSessionEvent({
    session_id: id, event: 'Notification', notification_type: type, message, cwd: root, at: ago(sinceAgo),
  });
}

/** The open items a session's waits raised. */
function itemsOf(svc: InstanceType<typeof Service>, id: string) {
  return svc.humanStepsNow().open()
    .filter((step) => step.source?.kind === 'session-prompt' && String(step.source.ref ?? '').startsWith(`${id}@`));
}

/** The pushes about a session: the step raised for it, whose url names it. */
function pushesAbout(pushed: Push[], stepId: string): Push[] {
  return pushed.filter((push) => push.said.includes(stepId));
}

async function turnItems(svc: InstanceType<typeof Service>) {
  return Object.values((await svc.turnAnswer()).groups).flat();
}

/* ------------------------------------------------------------------ *
 * The prompt item
 * ------------------------------------------------------------------ */

test('SS-1 and SS-3: a wait past the threshold raises one item naming its terminal, with one push — and a restart says nothing again', async (t) => {
  const root = scratch(t);
  const pushed: Push[] = [];
  const pid = liveProcess(t);
  const file = transcript(root, 'ss1', [prompted, answered], 14 * MIN);
  let svc = await open(root, pushed);
  try {
    start(svc, root, 'ss1', { pid, startedAgo: 20 * MIN, transcript: file, tty: 'ttys003' });
    waits(svc, root, 'ss1', 'idle_prompt', SESSION_PROMPT_ITEM_MS - 4 * MIN, 'Claude is waiting for your input');
    await svc.sessionWatch();
    assert.equal(itemsOf(svc, 'ss1').length, 0, 'short of the threshold');
    assert.equal(pushed.length, 0);
    // The same episode, grown old: the notification said it first, then.
    const record = svc.sessions.get('ss1')!;
    record.waiting!.since = ago(SESSION_PROMPT_ITEM_MS + MIN);
    record.waiting!.at = record.waiting!.since;
    await svc.sessionWatch();
    const [item] = itemsOf(svc, 'ss1');
    assert.ok(item, 'raised');
    assert.equal(item.birth, 'console');
    assert.equal(item.kind, 'interactive-prompt');
    assert.match(item.title, /ttys003/, 'its terminal, by name');
    assert.ok((item.lines ?? []).some((line) => line.includes('ttys003') && line.includes(String(pid))), 'tty and pid on its card');
    assert.equal(pushesAbout(pushed, item.id).length, 1, 'one push');
    await svc.sessionWatch();
    assert.equal(itemsOf(svc, 'ss1').length, 1);
    assert.equal(pushed.length, 1, 'said once, however often it is read');
    const onTurn = (await turnItems(svc)).filter((row) => row.item === item.id);
    assert.equal(onTurn.length, 1, 'an item of Your turn');

    svc.close();
    svc = await open(root, pushed);
    await svc.sessionWatch();
    assert.equal(itemsOf(svc, 'ss1').length, 1, 'the same item, not a second');
    assert.equal(pushed.length, 1, 'nothing re-reported');
  } finally {
    svc.close();
  }
});

test('SS-2: a permission prompt the ask channel pushed raises the item with no second push, and the ask row folds into it', async (t) => {
  const root = scratch(t);
  const pushed: Push[] = [];
  const pid = liveProcess(t);
  const file = transcript(root, 'ss2', [prompted, ranTool], 12 * MIN);
  let svc = await open(root, pushed);
  try {
    start(svc, root, 'ss2', { pid, startedAgo: 20 * MIN, transcript: file, tty: 'ttys004' });
    waits(svc, root, 'ss2', 'permission_prompt', SESSION_PROMPT_ITEM_MS + MIN, 'Claude needs your permission to use Bash');
    assert.deepEqual(pushed.map((push) => push.category), ['session-ask'], 'the ask channel speaks at once');
    const ask = (await svc.attention()).items.find((row) => row.kind === 'session-ask');
    assert.match(String(ask?.how), new RegExp(`ttys004, pid ${pid}`), 'the ask row says which terminal (N-25)');
    await svc.sessionWatch();
    const [item] = itemsOf(svc, 'ss2');
    assert.ok(item, 'raised');
    assert.deepEqual(pushed.map((push) => push.category), ['session-ask'], 'one push for one prompt');
    const onTurn = (await turnItems(svc)).filter((row) => row.item === item.id || row.rows.some((id) => id.includes('ss2')));
    assert.equal(onTurn.length, 1, 'the ask row and the step are one thing to do');
    assert.equal(onTurn[0].item, item.id);
    assert.equal(onTurn[0].rows.length, 2);

    svc.close();
    svc = await open(root, pushed);
    // The CLI nags while it waits; the console that restarted has said it already.
    waits(svc, root, 'ss2', 'permission_prompt', MIN, 'Claude needs your permission to use Bash');
    await svc.sessionWatch();
    assert.deepEqual(pushed.map((push) => push.category), ['session-ask'], 'not said again after the restart');
    assert.equal(itemsOf(svc, 'ss2').length, 1);
  } finally {
    svc.close();
  }
});

test('SS-4: the item closes when the session moves on or ends, and a dismissal stays dismissed', async (t) => {
  const root = scratch(t);
  const pushed: Push[] = [];
  const file = transcript(root, 'ss4a', [prompted, answered], 12 * MIN);
  const svc = await open(root, pushed);
  try {
    start(svc, root, 'ss4a', { pid: liveProcess(t), startedAgo: 20 * MIN, transcript: file });
    waits(svc, root, 'ss4a', 'idle_prompt', SESSION_PROMPT_ITEM_MS + MIN, 'Claude is waiting for your input');
    await svc.sessionWatch();
    assert.equal(itemsOf(svc, 'ss4a').length, 1);
    // The person typed: the transcript moved and the turn ran to its end.
    transcript(root, 'ss4a', [prompted, answered, prompted, answered], 0);
    svc.ingestSessionEvent({ session_id: 'ss4a', event: 'Stop', cwd: root, at: ago(0) });
    await svc.sessionWatch();
    assert.equal(itemsOf(svc, 'ss4a').length, 0, 'closed: it moved on');

    start(svc, root, 'ss4b', { pid: liveProcess(t), startedAgo: 20 * MIN });
    waits(svc, root, 'ss4b', 'elicitation_dialog', SESSION_PROMPT_ITEM_MS + MIN, 'Which account?');
    await svc.sessionWatch();
    assert.equal(itemsOf(svc, 'ss4b').length, 1);
    svc.ingestSessionEvent({ session_id: 'ss4b', event: 'SessionEnd', cwd: root, reason: 'other', at: ago(0) });
    await svc.sessionWatch();
    assert.equal(itemsOf(svc, 'ss4b').length, 0, 'closed: it ended');

    start(svc, root, 'ss4c', { pid: liveProcess(t), startedAgo: 20 * MIN });
    waits(svc, root, 'ss4c', 'permission_prompt', SESSION_PROMPT_ITEM_MS + MIN, 'Claude needs your permission to use Write');
    await svc.sessionWatch();
    const [item] = itemsOf(svc, 'ss4c');
    svc.humanStepsNow().move(item.id, 'dismissed', { by: 'you', verb: 'dismiss' } as never);
    await svc.sessionWatch();
    assert.equal(itemsOf(svc, 'ss4c').length, 0, 'the same wait is not raised again');
  } finally {
    svc.close();
  }
});

test('SS-5: a permission answered and a long command running under the session is not a wait', async (t) => {
  const root = scratch(t);
  const pushed: Push[] = [];
  const pid = liveProcess(t);
  const real = setProcessTableReader(null);
  setProcessTableReader(async () => [
    { pid: pid, ppid: 1, pgid: pid, startedMs: Date.now() - 20 * MIN, command: 'claude' },
    { pid: 99_999, ppid: pid, pgid: 99_999, startedMs: Date.now() - 2 * MIN,
      command: '/bin/zsh -c source /home/x/.claude/shell-snapshots/snapshot-zsh-1.sh && eval "npm test"' },
  ]);
  t.after(() => { setProcessTableReader(real); });
  const svc = await open(root, pushed);
  try {
    start(svc, root, 'ss5', { pid, startedAgo: 20 * MIN });
    waits(svc, root, 'ss5', 'permission_prompt', SESSION_PROMPT_ITEM_MS + MIN, 'Claude needs your permission to use Bash');
    await svc.sessionWatch();
    assert.equal(itemsOf(svc, 'ss5').length, 0, 'it is working: the ask was answered');
  } finally {
    svc.close();
  }
});

test('SS-9: a prompt\'s item is never reminded, and no board or run closes it', () => {
  const item = {
    id: 'h-1', kind: 'interactive-prompt', title: 'Answer the question waiting on ttys003', state: 'notified',
    birth: 'console', slug: 'alpha', phase: 1, declaredAt: ago(60 * MIN), source: { kind: 'session-prompt', ref: 's@x' },
  };
  assert.equal(nextReminderAt(item as never), null, 'it says once');
  const actions = stalePass([item], {
    run: () => null, runs: () => [], board: () => ({ 1: 'done' }), errandStands: () => false, now: Date.now(), graceMs: 0,
  } as never);
  assert.deepEqual(actions, [], 'a done phase says nothing of the terminal still asking');
});

/* ------------------------------------------------------------------ *
 * The stuck check
 * ------------------------------------------------------------------ */

