/**
 * An MCP tool the CLI auto-denied, declared as a permission block (steady-console
 * phase 9, #558).
 *
 * Run `137bc9dad2f3` (ai-builder-full-test-2026-11) on 2026-12-04: phase 3's
 * session called `mcp__chrome-devtools__list_pages` and `mcp__obs__service_health`,
 * each with an empty input. The CLI had no approval surface, so it denied both
 * by itself — `system/permission_denied`, `decision_reason_type: asyncAgent`
 * (seq 44 and 48, `source: stream`) — and the session read the refusal in the
 * tool result: "…this session has no approval surface — nobody can answer a
 * permission prompt here — so it was denied automatically…" (seq 45 and 49).
 * It declared `blocked --needs permission --command "mcp__chrome-devtools__list_pages;
 * mcp__obs__service_health"` and was refused G5 at the door, exit 4, "nothing
 * refused this — run it" (seq 86): the walls were recorded, and the declaration
 * that named them was told nothing had refused it.
 *
 *   MA-1 the lane end to end, in the two shapes a refusal reaches it: the
 *        stream's announcement with the refused result, and the refused result
 *        alone. The real stream reader (`spawnVia`, a scripted child), the real
 *        runner, the console's own door (`probeDeclaration`): the declaration
 *        is accepted, it lands, and ONE permission item is raised for the
 *        lane's `mcp` wall.
 *   MA-2 the rule G5 holds a declaration to: an MCP wall is named by its tool
 *        or its server's rule, in `--rule` or in a `--command` listing tools;
 *        a tool nothing refused, a guard, and a built-in tool's wall named by
 *        anything but its command are not.
 *   MA-3 the reader: the CLI's automatic denial read in a result is a refusal,
 *        marked `unannounced` when no `permission_denied` came first; an
 *        interrupted call's "the tool use was rejected" is not.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';

import { citedWall, type RecordedWall } from '../server/permissions/walls.ts';
import { flushRunSaves, runDir } from '../server/runner/state.ts';
import { spawnVia, type SessionChild, type SpawnRequest, type StreamEvent } from '../server/runner/spawn.ts';
import { ScriptedChild, frames, journalled, scriptedLane, until, within } from './scripted-lane.ts';

/** The two MCP calls of seq 44–49, as the CLI framed them: an empty input each. */
const CALLS = [
  { id: 'toolu_01JpLcYqf2ttWGoSQdge8AUP', name: 'mcp__chrome-devtools__list_pages' },
  { id: 'toolu_016CvBSZ6PUTjESEE7XXCLbo', name: 'mcp__obs__service_health' },
] as const;

/** The CLI's reason on the stream (seq 44 and 48). */
const STREAM_REASON = 'no approval surface in this session; permission request denied automatically';

/**
 * The words the session read (seq 45 and 49 keep the first 200 characters; the
 * rest of the sentence is this test's own).
 */
const REFUSED_TEXT = 'Permission for this tool use was denied. It requires approval, and this session has no approval surface '
  + '— nobody can answer a permission prompt here — so it was denied automatically. The action was NOT taken.';

/** The declaration of seq 86, word for word. */
const DECLARED_COMMAND = 'mcp__chrome-devtools__list_pages; mcp__obs__service_health';

type ProbeAnswer = { status: number; verdict?: string; rule?: string; exit?: number; sentence?: string };
type Lane = 'stream and result' | 'result alone';

/**
 * One lane, start to item: the session's two MCP calls are refused in the
 * lane's shape, it declares the block at the door, the declaration lands, and
 * the console raises what it raises.
 */
async function laneDeclares(shape: Lane) {
  const lane = await scriptedLane();
  const { svc, runner, child, request, sessionId, runId, root, events } = lane;
  try {
    for (const call of CALLS) {
      child.say(frames.call(sessionId, call.id, call.name));
      if (shape === 'stream and result') {
        child.say({
          type: 'system', subtype: 'permission_denied', session_id: sessionId,
          tool_name: call.name, tool_use_id: call.id,
          decision_reason_type: 'asyncAgent', decision_reason: STREAM_REASON, message: STREAM_REASON,
        });
      }
      child.say(frames.result(sessionId, call.id, REFUSED_TEXT));
    }
    // The runner has read both results; the disk agrees with it (the door
    // reads the stored run, four minutes later in the journal).
    await until('the runner never read the two refused results', () => lane.read('tool-result').length === CALLS.length);
    flushRunSaves();

    // `phase-outcome.sh … blocked --needs permission --command "…"`: staged
    // beside the outcome file, asked at the door, then landed.
    const outcomeFile = request.env?.PE_OUTCOME_FILE;
    assert.ok(outcomeFile, 'the session was handed its outcome file');
    assert.equal(dirname(outcomeFile), runDir(root, 'demo'));
    assert.equal(basename(outcomeFile), `run-${runId}-p1-outcome.json`);
    const staged = `${outcomeFile}.tmp.4242`;
    writeFileSync(staged, JSON.stringify({
      version: 1, slug: 'demo', phase: 1, status: 'blocked', needs: 'permission',
      command: DECLARED_COMMAND, reason: 'the browser and the health probe are this phase\'s evidence',
      watch: [], written_at: new Date().toISOString(), session_id: sessionId,
    }));
    const answer = await svc.probeDeclaration({ slug: 'demo', phase: 1, file: staged }) as ProbeAnswer;
    const door = { verdict: answer.verdict, rule: answer.rule ?? null, exit: answer.exit ?? null };

    renameSync(staged, outcomeFile);
    child.say(frames.turnEnd(sessionId, {
      num_turns: 3, result: 'Blocked: the two MCP tools were denied automatically.',
      permission_denials: CALLS.map((call) => ({ tool_name: call.name, tool_use_id: call.id, tool_input: {} })),
    }));
    child.end(0);
    await within('the run never parked on the declaration', runner.wait());
    flushRunSaves();

    const record = runner.current()!.phases['1']!;
    const raised = (svc as unknown as { raiseDeclaredWall(slug: string, runId: string, phase: number): boolean })
      .raiseDeclaredWall('demo', runId, 1);
    const items = svc.humanStepsNow().open().filter((step) => step.kind === 'permission' && step.runId === runId);
    return { door, raised, items, record, events };
  } finally {
    lane.close();
  }
}

/* ------------------------------------------------------------------ *
 * MA-1 — the lane end to end, in both shapes
 * ------------------------------------------------------------------ */

for (const shape of ['stream and result', 'result alone'] as const) {
  test(`MA-1 (#558): an MCP tool the CLI auto-denied (${shape}) — the declaration naming it is accepted at the door, and one permission item is raised for the lane's mcp wall`, async () => {
    const { door, raised, items, record, events } = await laneDeclares(shape);

    assert.deepEqual(door, { verdict: 'pending', rule: null, exit: null },
      'the door accepts a declaration naming the tools the CLI refused — never G5\'s "nothing refused this"');

    assert.equal(record.declared?.status, 'blocked');
    assert.equal(record.declared?.command, DECLARED_COMMAND);
    const walls = (record.walls ?? []).map((wall) => [wall.wall, wall.tool, wall.rule]);
    assert.deepEqual(walls, [
      ['mcp', 'mcp__chrome-devtools__list_pages', 'mcp__chrome-devtools'],
      ['mcp', 'mcp__obs__service_health', 'mcp__obs'],
    ], 'each refusal is the lane\'s mcp wall, one per tool');

    assert.equal(raised, true, 'the landed declaration cites a recorded wall');
    assert.equal(items.length, 1, 'one permission item');
    const item = items[0]!;
    assert.equal(item.permission?.wall, 'mcp');
    assert.ok(CALLS.some((call) => call.name === item.permission?.tool), `the item names a tool the declaration named: ${item.permission?.tool}`);
    assert.equal(item.permission?.rule, `mcp__${/^mcp__(.+?)__/.exec(item.permission?.tool ?? '')?.[1]}`);

    // One denial is one `phase.permission-denied`, whichever shape reached the lane.
    const denied = journalled(events, 'phase.permission-denied');
    assert.deepEqual(denied.map((d) => d.tool).sort(), CALLS.map((call) => call.name).sort());
    assert.deepEqual(journalled(events, 'phase.turn-refused'), [], 'nothing was refused at the door');
  });
}

/* ------------------------------------------------------------------ *
 * MA-2 — the rule G5 holds a declaration to
 * ------------------------------------------------------------------ */

test('MA-2 (#558): an MCP wall is cited by its tool or its server\'s rule — in --rule, or in a --command that lists tools — and nothing else is', () => {
  const AT = '2026-12-04T18:06:59.467Z';
  const chrome: RecordedWall = { wall: 'mcp', tool: 'mcp__chrome-devtools__list_pages', rule: 'mcp__chrome-devtools', at: AT, source: 'cli' };
  const obs: RecordedWall = { wall: 'mcp', tool: 'mcp__obs__service_health', rule: 'mcp__obs', at: AT, source: 'cli' };
  const lane = [chrome, obs];
  const cases: readonly (readonly [why: string, declared: { rule?: string; command?: string }, cited: RecordedWall | null])[] = [
    ['seq 86\'s command: both tools named, the newest wall cited', { command: DECLARED_COMMAND }, obs],
    ['one tool, by its full name', { command: 'mcp__chrome-devtools__list_pages' }, chrome],
    ['a comma between the names', { command: 'mcp__github__create_issue, mcp__chrome-devtools__list_pages' }, chrome],
    ['the server\'s rule — the wall\'s own', { rule: 'mcp__chrome-devtools' }, chrome],
    ['the tool as the rule', { rule: 'mcp__chrome-devtools__list_pages' }, chrome],
    ['a rule and a command naming the same wall', { rule: 'mcp__obs', command: 'mcp__obs__service_health' }, obs],
    ['a tool nothing refused', { command: 'mcp__github__create_issue' }, null],
    ['a server nothing refused', { rule: 'mcp__github' }, null],
    ['a tool of a refused server that was never called', { command: 'mcp__chrome-devtools__click' }, null],
  ];
  for (const [why, declared, cited] of cases) assert.equal(citedWall(lane, declared), cited, why);

  // A built-in tool's wall is named by its command; by its name only when it keeps none.
  const push: RecordedWall = { wall: 'deny', tool: 'Bash', rule: 'Bash(git push:*)', command: 'git push origin pe/alpha', at: AT, source: 'hook' };
  const search: RecordedWall = { wall: 'allow-list', tool: 'WebSearch', at: AT, source: 'cli' };
  assert.equal(citedWall([push], { rule: 'Bash', command: 'npm publish' }), null, '--rule Bash never cites an unrelated push');
  assert.equal(citedWall([push], { command: 'Bash' }), null);
  assert.equal(citedWall([push], { command: 'git push origin pe/alpha' }), push, 'the command still cites as it did');
  assert.equal(citedWall([search], { command: 'WebSearch' }), search, 'a tool whose wall keeps no command is named by its name');
  // A guard is policy, never a permission a tool's name cites.
  const guard: RecordedWall = { wall: 'guard', tool: 'mcp__pcchat__start_run', rule: 'console-forge', at: AT, source: 'hook' };
  assert.equal(citedWall([guard], { command: 'mcp__pcchat__start_run' }), null);
  assert.equal(citedWall([guard], { rule: 'mcp__pcchat' }), null);
});

/* ------------------------------------------------------------------ *
 * MA-3 — the reader marks the refusal it read
 * ------------------------------------------------------------------ */

test('MA-3 (#558): the CLI\'s automatic denial read in a result is a refusal — unannounced when no permission_denied came first — and an interrupted call\'s rejection is not', async () => {
  type Result = Extract<StreamEvent, { kind: 'tool-result' }>;
  const read = async (script: (sessionId: string) => unknown[]): Promise<Result[]> => {
    const events: StreamEvent[] = [];
    await spawnVia({ prompt: 'BOOT', cwd: tmpdir(), onEvent: (event) => events.push(event) } as SpawnRequest, (request) => {
      const child = new ScriptedChild();
      const sessionId = request.sessionId ?? 'sess-ma3';
      setImmediate(() => {
        for (const frame of script(sessionId)) child.say(frame);
        child.say(frames.turnEnd(sessionId));
        child.end(0);
      });
      return child as unknown as SessionChild;
    });
    return events.filter((event): event is Result => event.kind === 'tool-result');
  };
  const denied = (sessionId: string, id: string, name: string) => ({
    type: 'system', subtype: 'permission_denied', session_id: sessionId, tool_name: name, tool_use_id: id,
    decision_reason_type: 'asyncAgent', decision_reason: STREAM_REASON, message: STREAM_REASON,
  });

  const [alone] = await read((s) => [frames.call(s, 'toolu_a', CALLS[0].name), frames.result(s, 'toolu_a', REFUSED_TEXT)]);
  assert.deepEqual({ refused: alone?.refused, unannounced: alone?.unannounced, tool: alone?.tool },
    { refused: true, unannounced: true, tool: CALLS[0].name }, 'the result alone: a refusal nobody announced');

  const [paired] = await read((s) => [
    frames.call(s, 'toolu_b', CALLS[1].name), denied(s, 'toolu_b', CALLS[1].name), frames.result(s, 'toolu_b', REFUSED_TEXT),
  ]);
  assert.deepEqual({ refused: paired?.refused, unannounced: paired?.unannounced, tool: paired?.tool },
    { refused: true, unannounced: undefined, tool: CALLS[1].name }, 'announced first: the denial\'s own wall stands');

  const [interrupted] = await read((s) => [frames.call(s, 'toolu_c', 'Bash'),
    frames.result(s, 'toolu_c', "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).")]);
  assert.equal(interrupted?.refused, undefined, 'a stop is not a permission wall');
});
