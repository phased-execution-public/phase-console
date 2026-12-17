/**
 * What a mirror session is told about the repositories it was NOT given
 * (control-tower phase 90, #139 — GD-3).
 *
 * Measured on hub 4123 (observability-plane P28): the session needed to read
 * seven repositories outside its phase's scope, found their mount paths EMPTY,
 * and cloned them there — a clone at a mount path is what broke the run's own
 * checkout at the next rebuild. Its boot prompt said to read unlisted
 * repositories at the shared root, and said nothing against a clone or a
 * `git submodule update --init` in the tree it stood in.
 *
 *  - GD-3 the mirror paragraph names the root checkout for out-of-scope reads
 *    (read-only) and forbids `git clone` and `git submodule update --init` in
 *    the integration tree, saying why and what the console does about each.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { drive, harness, superRoot } from './lane-harness.ts';
import { consoleFilesBlock } from '../server/runner/runner-core.ts';

for (const key of ['PE_WORKTREE', 'PE_BRANCH', 'PE_SCOPE', 'PE_OWNER', 'PE_LOCK_MIRROR']) delete process.env[key];

test('GD-3 — a mirror session is told to read other repositories at the root, and never to clone or init them here', async () => {
  const { root } = superRoot();
  // A mirror of `web` alone: `api` lives only at the shared root.
  const h = harness(root, { 1: 'web', 2: 'web' }, { planScope: () => ['web'] });
  const state = await drive(h, { onlyPhases: [1] });
  assert.equal(state.checkout, 'worktree');
  const prompt = String(h.requests[0]?.prompt ?? '');
  assert.match(prompt, /console-built MIRROR/);
  assert.ok(prompt.includes(`read it there if you need\n  it (\`${root}/<repo>\`, READ-ONLY)`),
    'the out-of-scope read path is not named');
  assert.match(prompt, /NEVER `git clone` \(or `gh repo clone`\) into this tree/);
  assert.match(prompt, /NEVER\n {2}run `git submodule update --init` in it/);
  assert.match(prompt, /the console refuses the first and\n {2}asks a person about the second/);
});

/*
 * steady-console phase 22 (N-52, #460): the console's own files and the
 * git-config rule. zarekar.com's P4, P7, P8 and P9 handoffs called a lock the
 * console refreshed, and a Gate press's `gate-status.md`, "another session's";
 * #460's session planted `core.sshCommand` in its run tree to keep one push
 * alive. One composer, `consoleFilesBlock`, says both, on every boot prompt.
 */
test('consoleFilesBlock — two paragraphs: the console\'s files by path, then never a `git config` that writes', () => {
  const block = consoleFilesBlock('zarekar-site');
  const [files, config, ...rest] = block.split('\n\n');
  assert.equal(rest.length, 0, 'exactly two paragraphs');
  for (const path of ['docs/handoffs/zarekar-site/.locks/', 'docs/handoffs/zarekar-site/gate-status.md', 'docs/handoffs/zarekar-site/landing.md']) {
    assert.ok(files!.includes(path), `the files paragraph names ${path}`);
  }
  assert.match(files!, /a modified lock file is\s+the console's lease refresh/);
  assert.match(files!, /None of them is another session's work, and none is yours: leave them/);
  assert.match(config!, /^Never run a `git config` that writes, at any scope/);
  assert.ok(config!.endsWith("GIT_SSH_COMMAND='ssh -o ServerAliveInterval=20 -o ServerAliveCountMax=60' git -C <repo> push origin <branch>"));
  assert.equal(consoleFilesBlock('zarekar-site'), block, 'pure: the same slug, the same words');
});

test('N-52 + #460 — a mirror session\'s boot prompt carries the console files block after its git strategy', async () => {
  const { root } = superRoot();
  const h = harness(root, { 1: 'web', 2: 'web' }, { planScope: () => ['web'] });
  await drive(h, { onlyPhases: [1] });
  const prompt = String(h.requests[0]?.prompt ?? '');
  const slug = /docs\/handoffs\/([^/]+)\/\.locks\//.exec(prompt)?.[1] ?? '';
  assert.ok(slug && prompt.includes(consoleFilesBlock(slug)), 'the block rides the mirror boot');
  assert.ok(prompt.indexOf('Git strategy for this run') < prompt.indexOf("The console's own files"));
});

/*
 * #578 (steady-console phase 22) — a person's answer to a decision card reaches
 * the phase's next session on every re-board. The hub's `d11854dba028`, phase 3:
 * the deferred call re-fired after a restart with `answered: false`, the
 * session asked again, and its third attempt booted fresh with neither answer.
 */
test('#578 — answeredStepsBlock names each answer, its option and the person\'s words; nothing when there is none', async () => {
  const { answeredStepsBlock } = await import('../server/runner/runner-core.ts');
  assert.equal(answeredStepsBlock(undefined), '');
  assert.equal(answeredStepsBlock([]), '');
  const block = answeredStepsBlock([
    { id: 'step-2e179edc41ac', title: 'Push web-console with --force-with-lease', option: 'allow', label: 'Allow it', note: 'push it', at: '2026-12-06T14:12:36.000Z', by: 'owner' },
    { id: 'step-cc76abb85de6', title: 'Push again', option: 'allow', at: '2026-12-06T15:42:49.000Z', by: 'supervisor' },
  ]);
  assert.match(block, /ANSWERS A PERSON GAVE THIS PHASE — each to a step one of its sessions raised\. They are the decision: act on them, and do not raise the same question again\./);
  assert.match(block, /- “Push web-console with --force-with-lease” \(step step-2e179edc41ac\) — they chose Allow it · owner, 2026-12-06 14:12Z — their words: “push it”/);
  assert.match(block, /- “Push again” \(step step-cc76abb85de6\) — they chose allow · supervisor, 2026-12-06 15:42Z$/m);
});

test('#578 — the answer on the card reaches the resumed session: its deferred call is handed the answer, and its prompt carries it', async () => {
  const { chmodSync, mkdirSync, readFileSync, writeFileSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { tempDir } = await import('./verb-harness.ts');
  const { Runner } = await import('../server/runner/runner.ts');
  const { Service } = await import('../server/service.ts');
  const { journalFile } = await import('../server/runner/run-paths.ts');
  const { loadRun } = await import('../server/runner/state.ts');
  const root = tempDir('bp578-root');
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', 'demo'), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', 'demo.md'), '---\nslug: demo\n---\n# demo\n');
  const doneFile = join(root, 'done.txt');
  writeFileSync(doneFile, '');
  const scripts = join(root, 'scripts');
  mkdirSync(scripts);
  const script = (name: string, body: string) => { writeFileSync(join(scripts, name), body, 'utf8'); chmodSync(join(scripts, name), 0o755); };
  script('phase-graph.sh', `#!/usr/bin/env bash
set -u
shift
mode="\${1:-}"; arg="\${2:-}"
case "$mode" in
  --memory-block) if grep -qx 1 "${doneFile}"; then echo "done: 1"; echo "ready: "; else echo "done: "; echo "ready: 1"; fi; echo "waiting:" ;;
  --boot-prompt) echo "BOOT phase $arg" ;;
  --gate-status) echo "clear" ;;
  *) echo "" ;;
esac
`);
  for (const name of ['phase-lock.sh', 'next-phase-prompt.sh', 'new-handoff.sh']) script(name, '#!/usr/bin/env bash\nexit 0\n');
  script('validate.sh', '#!/bin/bash\necho ok\nexit 0\n');
  const prompts: string[] = [];
  const box: { handed: { answer?: string } | null } = { handed: null };
  let runner!: InstanceType<typeof Runner>;
  runner = new Runner({
    scriptsDir: scripts,
    spawn: async (request: { prompt: string; env?: Record<string, string> }) => {
      prompts.push(request.prompt);
      if (prompts.length === 1) {
        // The session asks, and its call is deferred (measured-console phase 12, B2).
        runner.noteDeferred(1, { toolUseId: 'toolu_01UYTT', sessionId: 'sid-1', command: 'bash phase-outcome.sh demo 1 needs-human --step decision', exit: 0 });
        const file = request.env!.PE_OUTCOME_FILE!;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify({
          version: 1, slug: 'demo', phase: 1, status: 'needs-human', needs: 'permission',
          reason: 'a force-with-lease push of its own branch needs a person', written_at: new Date().toISOString(), session_id: 'sid-1',
        }));
        return { signal: { subtype: 'success' as const, code: 0, text: '' }, sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'asked', durationMs: 1, argv: [] as string[] };
      }
      // The resumed session's hook fires the deferred call again.
      box.handed = runner.takeDeferred(1, 'toolu_01UYTT');
      writeFileSync(doneFile, '1\n');
      return { signal: { subtype: 'success' as const, code: 0, text: '' }, sessionId: 'sid-1', costUsd: 0, turns: 1, resultText: 'done', durationMs: 1, argv: [] as string[] };
    },
    verificationText: () => '- `true`',
    verify: async () => ({ ok: true, reason: 'green', notRun: [], ran: [] }),
  } as never);
  const state = await runner.start({ slug: 'demo', root, autonomy: 'keep-going' } as never);
  await runner.wait();
  assert.equal(loadRun(root, 'demo', state.id, null)?.phases['1']?.status, 'parked', 'the phase parked on its question');
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: true, scriptsDir: scripts, logFile: null,
  } as never);
  svc.push.announce = (() => null) as unknown as typeof svc.push.announce;
  assert.equal(svc.open(root).ok, true);
  const runners = (svc as unknown as { runners: Map<string, unknown> }).runners;
  runners.set('demo', runner);
  (svc as unknown as Record<string, unknown>).startRun = async (slug: string, opts: { resumeRunId?: string }) =>
    runner.start({ slug, root, resumeRunId: opts.resumeRunId } as never);
  try {
    const step = svc.recordHumanStep({
      slug: 'demo', phase: 1, birth: 'session', runId: state.id,
      step: { kind: 'decision', title: 'Push web-console with --force-with-lease', options: [{ id: 'allow', label: 'Allow it' }, { id: 'deny', label: 'Deny it' }] },
    } as never)!;
    assert.ok(step, 'the step was recorded');
    const answered = await svc.answerHumanStep(step.id, { option: 'allow', note: 'push it — the branch is yours' }, { by: 'owner' });
    assert.equal(answered.ok, true, JSON.stringify(answered));
    await runner.wait();
    const lines = readFileSync(journalFile(root, 'demo', state.id), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const resumed = lines.find((line) => line.event === 'phase.deferred-resumed');
    assert.ok(resumed, `the deferred call fired again: ${JSON.stringify(lines.map((line) => line.event))}`);
    assert.equal(resumed.data.answered, true, 'the call is handed the answer');
    assert.equal(resumed.data.stepId, step.id);
    assert.match(box.handed?.answer ?? '', /Allow it/, `the call's answer names the option: ${box.handed?.answer ?? ''}`);
    const next = prompts[1] ?? '';
    assert.match(next, /ANSWERS A PERSON GAVE THIS PHASE/, 'the re-board carries the answer');
    assert.match(next, /“Push web-console with --force-with-lease” \(step [^)]+\) — they chose Allow it · owner, .*their words: “push it — the branch is yours”/);
    assert.equal(loadRun(root, 'demo', state.id, null)?.phases['1']?.answeredSteps?.[0]?.id, step.id, 'the answer stays on the record for every later boarding');
  } finally {
    runners.delete('demo');
    svc.close();
  }
});
