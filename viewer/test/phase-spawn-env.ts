/**
 * One phase of a stub plan, run through the real Runner, and what its session
 * was spawned with — the environment and the journal (console-token-usage C1
 * and C2). The stub is `ultra-tiers.test.ts`'s: a phase that boards, verifies
 * and finishes, every engine read answered by a script that knows four words.
 *
 * Import it AFTER `./state-sandbox.ts`: it loads the runner, and the runner
 * resolves the console's state directory at module load.
 */

import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Runner } from '../server/runner/runner.ts';
import type { SpawnFn, SpawnOutcome, SpawnRequest } from '../server/runner/spawn.ts';

function write(path: string, body: string): void {
  writeFileSync(path, body, 'utf8');
  chmodSync(path, 0o755);
}

/** A one-phase plan whose phase boards, verifies and finishes. */
function stubPlan(): { root: string; scripts: string; state: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'pc-spawn-env-'));
  const scripts = join(root, 'scripts');
  const state = join(root, '.stub');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(state, { recursive: true });
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '# demo\n');
  writeFileSync(join(state, 'done'), '');
  write(join(scripts, 'phase-graph.sh'), `#!/usr/bin/env bash
set -u
S="${state}"
shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block)
    if grep -qx "1" "$S/done" 2>/dev/null; then echo "done: 1"; echo "ready:"; else echo "done:"; echo "ready: 1"; fi
    echo "waiting:"
    ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) echo "clear" ;;
  --repos) echo "demo-repo" ;;
  *) echo "" ;;
esac
`);
  write(join(scripts, 'phase-lock.sh'), '#!/usr/bin/env bash\nexit 0\n');
  write(join(scripts, 'validate.sh'), '#!/usr/bin/env bash\necho "VALIDATE OK"\n');
  write(join(scripts, 'next-phase-prompt.sh'), '#!/usr/bin/env bash\nexit 0\n');
  write(join(scripts, 'new-handoff.sh'), '#!/usr/bin/env bash\nexit 0\n');
  return { root, scripts, state, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const finished = (): SpawnOutcome => ({
  signal: { subtype: 'success', code: 0, text: '' },
  sessionId: 'sess-0001', costUsd: 0, turns: 1, resultText: 'done', durationMs: 10, argv: ['-p', '<prompt>'], injected: 0,
});

/**
 * Run phase 1 once under `start` (a run's settings) and `deps` (the runner's —
 * `phaseDefaults` stands in for the plan): the one session's environment, and
 * the payloads of any journal kind.
 */
export async function driveOnce(
  start: Record<string, unknown> = {}, deps: Record<string, unknown> = {},
): Promise<{ env: NodeJS.ProcessEnv; request: SpawnRequest; journal: (kind: string) => Record<string, unknown>[] }> {
  const s = stubPlan();
  try {
    const envs: NodeJS.ProcessEnv[] = [];
    const requests: SpawnRequest[] = [];
    const events: { event: string; data: Record<string, unknown> }[] = [];
    const spawn: SpawnFn = async (request: SpawnRequest) => {
      envs.push(request.env ?? {});
      requests.push(request);
      writeFileSync(join(s.state, 'done'), '1\n', { flag: 'a' });
      return finished();
    };
    const runner = new Runner({
      scriptsDir: s.scripts,
      spawn,
      verificationText: () => '`true`',
      onEvent: (event: string, data: Record<string, unknown>) => { events.push({ event, data }); },
      ...deps,
    } as never);
    await runner.start({ slug: 'demo', root: s.root, onlyPhases: [1], ...start } as Parameters<typeof runner.start>[0]);
    await runner.wait();
    assert.equal(envs.length, 1, 'the phase session, and nothing else');
    return {
      env: envs[0]!,
      request: requests[0]!,
      journal: (kind) => events
        .filter((e) => e.event === 'run:journal' && e.data.event === kind)
        .map((e) => (e.data.data ?? {}) as Record<string, unknown>),
    };
  } finally { s.cleanup(); }
}
