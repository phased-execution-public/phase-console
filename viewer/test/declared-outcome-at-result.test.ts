/**
 * A recorded outcome ends the session at its result (steady-console phase 15,
 * N-13, #452).
 *
 * The runs measured a session that declared `waiting-external`, ended its turn
 * and then sat for the idle closer's ten minutes before anything read its word:
 * the baseline note (`[[baseline:…]]`) reached it mid-turn as a write the close
 * rule did not know as a mark — `OPERATOR_MARK` had no `baseline` kind — so it
 * counted as an untagged write, which no `result` drained. The input stayed
 * open, the CLI waited on it, and the record read `running` with no
 * `phase.outcome` until the idle closer ended the session.
 *
 *   DO-1  a session that hears the baseline note mid-turn, records
 *         `waiting-external` with a `gh:` watch and ends its turn: the input
 *         closes `turn-end` at the result, and `phase.outcome {status:
 *         waiting-external}` and `phase.waiting` with that watch are journalled
 *         within 10 s of the `result` — the run reads `waiting`.
 *
 * Through the runner's own door and the real `spawnClaude`, with a stub
 * `claude` on PATH that speaks the stream. On the base commit (307b5443) the
 * same session closed `idle` a minute later (this file's idle closer is 60 s).
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PHASE_CONSOLE_LOG = '';

const { Runner } = await import('../server/runner/runner.ts');
const { spawnClaude } = await import('../server/runner/spawn.ts');
import type { SpawnRequest, StreamEvent } from '../server/runner/spawn.ts';
import type { VerifyOptions } from '../server/runner/verify.ts';
import type { VerifySummary } from '../server/runner/state.ts';

const TRASH: string[] = [];
process.on('exit', () => { for (const dir of TRASH) rmSync(dir, { recursive: true, force: true }); });

const WATCH = 'gh:acme/app#run/4242';

/**
 * A `claude` that boards on its first line and keeps the turn open until a
 * second line arrives — the baseline note, read and never echoed. Then it
 * records its word the way `phase-outcome.sh` does (a temp file renamed onto
 * `PE_OUTCOME_FILE`) and, `PC_RESULT_AFTER_MS` later, ends the turn with
 * `queued_turn_count: 0`. It exits when its input ends — the CLI's `-p` shape.
 * Every line it heard is written to `PC_HEARD`.
 */
const STUB = `#!/usr/bin/env node
'use strict';
const fs = require('fs');
const sid = process.env.PE_SESSION_ID || '13131313-0000-0000-0000-000000000013';
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
say({ type: 'system', subtype: 'init', session_id: sid, model: 'stub-1', tools: [] });
const heard = [];
let buffer = '';
let fallback = null;
let ended = false;
const endTurn = () => {
  if (ended) return;
  ended = true;
  const file = process.env.PE_OUTCOME_FILE;
  fs.writeFileSync(file + '.tmp', JSON.stringify({
    version: 1, slug: 'demo', phase: 1, status: 'waiting-external', reason: 'the image build',
    watch: [process.env.PC_WATCH], resume_after: new Date(Date.now() + 30 * 60_000).toISOString(),
    written_at: new Date().toISOString(), session_id: sid,
  }));
  fs.renameSync(file + '.tmp', file);
  setTimeout(() => {
    say({ type: 'assistant', session_id: sid, message: { id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: 'Parked on the image build.' }] } });
    say({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', num_turns: 3, total_cost_usd: 0.01,
          queued_turn_count: 0, session_id: sid, result: 'parked' });
  }, Number(process.env.PC_RESULT_AFTER_MS || 700));
};
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    let message; try { message = JSON.parse(line); } catch { continue; }
    heard.push((message.message && message.message.content || []).map((b) => b.text).join(''));
    fs.writeFileSync(process.env.PC_HEARD, JSON.stringify(heard));
    if (heard.length === 1) {
      say({ type: 'assistant', session_id: sid, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'Working on phase 1.' }] } });
      // No note within 8 s: end the turn anyway, so a missing note fails an assertion, never the clock.
      fallback = setTimeout(endTurn, 8000);
    } else if (heard.length === 2) {
      clearTimeout(fallback);
      endTurn();
    }
  }
});
process.stdin.on('end', () => process.exit(0));
setInterval(() => {}, 1000);
`;

function harness(): { root: string; scriptsDir: string; stubDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'pc-n13-'));
  TRASH.push(root);
  const scriptsDir = join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(root, 'src.txt'), 'the work\n');
  writeFileSync(join(root, '.gitignore'), 'scripts/\n');
  writeFileSync(join(scriptsDir, 'phase-graph.sh'), `#!/bin/bash
case "$2" in
  --memory-block) echo "done: "; echo "ready: 1"; echo "in-progress: "; echo "stuck: "; echo "waiting: " ;;
  --gate-status) echo "clear (no gate)" ;;
  --boot-prompt) echo "BOOT phase $3 of $1" ;;
  --size) echo M ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'phase-lock.sh'), '#!/bin/bash\necho free\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(scriptsDir, 'validate.sh'), '#!/bin/bash\necho ok\nexit 0\n', { mode: 0o755 });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const stubDir = mkdtempSync(join(tmpdir(), 'pc-n13-cli-'));
  TRASH.push(stubDir);
  writeFileSync(join(stubDir, 'claude'), STUB, 'utf8');
  chmodSync(join(stubDir, 'claude'), 0o755);
  return { root, scriptsDir, stubDir };
}

const green = (): VerifySummary => ({
  ok: true, reason: '1 command green', notRun: [], ran: [{ command: 'npm test', ok: true, code: 0, ms: 5, output: '' }],
});

test('DO-1: a session that recorded waiting-external ends at its result — the outcome and the park within 10 s, never the idle closer (N-13, #452)', async () => {
  const h = harness();
  const heardFile = join(h.stubDir, 'heard.json');
  const journal: { name: string; data: Record<string, unknown>; at: number }[] = [];
  let resultAt = 0;
  const runner = new Runner({
    scriptsDir: h.scriptsDir,
    // The baseline runs beside the session and lands while its first turn is open.
    verifyBaseline: () => true,
    verify: async (_text: string, opts: VerifyOptions) => {
      if (opts.purpose === 'baseline') await new Promise((resolve) => setTimeout(resolve, 300));
      return green();
    },
    verificationText: () => '`npm test`',
    // The runner's own door, the real spawn: only the CLI on PATH is a stub,
    // and the idle closer is a minute, so the base commit's wait ends too.
    spawn: (request: SpawnRequest) => spawnClaude({
      ...request,
      env: {
        ...process.env, ...request.env, PC_WATCH: WATCH, PC_HEARD: heardFile,
        PATH: `${h.stubDir}:${request.env?.PATH ?? process.env.PATH ?? ''}`,
      },
      idleCloseMs: 60_000,
      onEvent: (event: StreamEvent) => {
        if (event.kind === 'result' && !resultAt) resultAt = Date.now();
        request.onEvent?.(event);
      },
    }),
    onEvent: (event: string, data: Record<string, unknown>) => {
      if (event === 'run:journal') journal.push({ name: String(data.event), data: (data.data ?? {}) as Record<string, unknown>, at: Date.now() });
    },
  } as never);
  const state = await runner.start({ slug: 'demo', root: h.root, autonomy: 'keep-going' } as never);
  await runner.wait();

  const heard: string[] = existsSync(heardFile) ? JSON.parse(readFileSync(heardFile, 'utf8')) : [];
  assert.equal(heard.length, 2, `the session heard its boot and one note mid-turn: ${JSON.stringify(heard.map((line) => line.slice(0, 40)))}`);
  assert.match(heard[1], /^\[\[baseline:[0-9a-f]{8}\]\]/, 'the note is the baseline\'s, carrying its mark');
  assert.ok(resultAt > 0, 'the turn ended with a result');

  const closed = journal.filter((line) => line.name === 'phase.input-closed');
  assert.deepEqual(closed.map((line) => line.data.cause), ['turn-end'], 'the input closed at the turn\'s end — not the idle closer');
  const outcome = journal.find((line) => line.name === 'phase.outcome');
  assert.equal(outcome?.data.status, 'waiting-external', 'the phase\'s word was read');
  const waiting = journal.find((line) => line.name === 'phase.waiting');
  assert.ok(waiting, 'and the phase parked on it');
  for (const line of [closed[0], outcome!, waiting!]) {
    assert.ok(line.at - resultAt < 10_000, `${line.name} ${line.at - resultAt} ms after the result — within 10 s`);
  }

  const after = runner.current() ?? state;
  assert.equal(after.phases['1']?.status, 'waiting');
  assert.deepEqual(after.phases['1']?.watch, [WATCH], 'parked on the watch the session named');
  assert.equal(after.status, 'waiting', 'the run reads waiting');
});
