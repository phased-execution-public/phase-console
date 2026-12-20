/**
 * claude.ai connectors kept out of phase sessions unless asked
 * (console-token-usage C2, findings.md A3b).
 *
 * A phase that names no MCP servers attaches nothing, which leaves the
 * machine's own configuration in place — so a logged-in account's claude.ai
 * connectors loaded with every phase session, and the Claude Docs connector's
 * 32 KB of server instructions sat in 58 % of their boots. An empty server
 * list does not stop that; `ENABLE_CLAUDEAI_MCP_SERVERS=false` does. So every
 * session the runner spawns for a phase carries it, unless the run — or that
 * phase — turns the connectors on:
 *
 *   CC-1 the switch: absent is off, the run's word, and a phase's own beating it
 *        in either direction;
 *   CC-2 the spawn, through the real Runner, in the four cases — and a session
 *        that turned them on drops an inherited `false` rather than keep it;
 *   CC-3 the env builder's sessions with no phase (a reviewer, the evaluator)
 *        follow the run.
 */

// Redirects XDG_STATE_HOME/XDG_CONFIG_HOME before anything resolves them.
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { DEFAULT_CLAUDE_AI_CONNECTORS, claudeAiConnectorsOn } from '../shared/run-settings.js';
import { claudeAiConnectorsEnv } from '../server/runner/errors.ts';
import { driveOnce } from './phase-spawn-env.ts';

process.env.PHASE_CONSOLE_LOG = '';
for (const key of ['PE_WORKTREE', 'PE_BRANCH', 'PE_SCOPE', 'PE_OWNER', 'PE_SESSION_ID']) {
  delete process.env[key];
}

const { SKILL_DIR } = await import('../server/config.ts');
const { Runner } = await import('../server/runner/runner.ts');

const VAR = 'ENABLE_CLAUDEAI_MCP_SERVERS';

test('CC-1: off unless asked — the run’s switch, and a phase’s own over it in either direction', () => {
  assert.equal(DEFAULT_CLAUDE_AI_CONNECTORS, false);
  assert.equal(claudeAiConnectorsOn(undefined, undefined), false, 'nothing said anywhere: off');
  assert.equal(claudeAiConnectorsOn({}, {}), false);
  assert.equal(claudeAiConnectorsOn({ claudeAiConnectors: true }, {}), true, 'the run turned them on');
  assert.equal(claudeAiConnectorsOn({}, { claudeAiConnectors: true }), true, 'one phase asked, the run did not');
  assert.equal(claudeAiConnectorsOn({ claudeAiConnectors: true }, { claudeAiConnectors: false }), false,
    '"not in this phase" is a choice, and it beats the run');
  assert.equal(claudeAiConnectorsOn({ claudeAiConnectors: false }, { claudeAiConnectors: true }), true);
  // The environment each answer is: off states false, on leaves the variable to the machine.
  assert.deepEqual(claudeAiConnectorsEnv(false), { [VAR]: 'false' });
  const on = claudeAiConnectorsEnv(true);
  assert.ok(VAR in on && on[VAR] === undefined, 'on drops the variable from the spawn');
});

test('CC-2: every phase spawn says false unless the run or the phase turned the connectors on', async () => {
  // The console itself was started with the variable off — what "on" must not keep.
  const inherited = process.env[VAR];
  process.env[VAR] = 'false';
  try {
    const quiet = await driveOnce();
    assert.equal(quiet.env[VAR], 'false', 'the default: off');
    assert.equal(quiet.journal('phase.compaction-arm')[0]?.claudeAiConnectors, false,
      'the spawn record says which way this one went');

    const run = await driveOnce({ claudeAiConnectors: true });
    assert.equal(run.env[VAR], undefined, 'the run turned them on: the variable is the machine’s — dropped');
    assert.equal(run.journal('phase.compaction-arm')[0]?.claudeAiConnectors, true);

    const phaseOn = await driveOnce({ phaseOptions: { 1: { claudeAiConnectors: true } } });
    assert.equal(phaseOn.env[VAR], undefined, 'a phase turned them on under a run that did not');

    const phaseOff = await driveOnce({ claudeAiConnectors: true, phaseOptions: { 1: { claudeAiConnectors: false } } });
    assert.equal(phaseOff.env[VAR], 'false', 'a phase kept them out under a run that turned them on');
  } finally {
    if (inherited === undefined) delete process.env[VAR];
    else process.env[VAR] = inherited;
  }
});

test('CC-3: a session with no phase — a reviewer, the evaluator — follows the run', async () => {
  const runner = new Runner({ scriptsDir: join(SKILL_DIR, 'scripts') } as never);
  const bag = runner as unknown as {
    state: unknown;
    engine: () => Promise<{ code: number; stdout: string; stderr: string }>;
    sessionEnv(extra: Record<string, string>): Promise<NodeJS.ProcessEnv>;
  };
  // No engine behind this harness: every plan read fails, and the defaults stand.
  bag.engine = async () => ({ code: 1, stdout: '', stderr: '' });
  bag.state = { id: 'r-cc3', slug: 'demo', root: '/nonexistent', status: 'running', phases: {} };
  assert.equal((await bag.sessionEnv({}))[VAR], 'false');
  bag.state = { id: 'r-cc3', slug: 'demo', root: '/nonexistent', status: 'running', phases: {}, claudeAiConnectors: true };
  const on = await bag.sessionEnv({});
  assert.ok(VAR in on && on[VAR] === undefined, 'on: dropped');
});
