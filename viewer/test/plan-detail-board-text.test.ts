/**
 * The plan page never waits on a board read (steady-console phase 6, N-59).
 *
 * The register measured the plan page waiting 53 s on the terminal's board —
 * three times — a timed-out read served as if whole, and a cold start asking
 * the engine twice for each of 213 plans, 180 of them closed.
 *
 *   PD-1  `GET /api/plans/<slug>` answers in under 1 s while the board-text read
 *         sleeps (a stub that waits up to 10 s); the detail carries the text only
 *         once this revision's is read, and `GET …/board` serves it.
 *   PD-2  a board text cut at its ceiling is served under the first line
 *         `[partial — the engine was cut after N s; this is what it printed]`.
 *   PD-3  on a cold start a closed plan whose kept board is current costs no
 *         engine call — its board nor its QA regime; an open plan is read, and so
 *         is a closed one whose files moved or whose `phase-graph.sh` changed.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { invalidate, setEngineLoadProbe, setEngineRetryBackoff, setEngineTimeouts } from '../server/engine.ts';
import { Service } from '../server/service.ts';
import { put, repo } from './fixtures/repo.ts';
import { call } from './verb-harness.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function planText(slug: string, closed: boolean): string {
  return `---
slug: ${slug}
created: 2026-10-01
status: ${closed ? 'complete' : 'active'}
phases: 3
handoffs: docs/handoffs/${slug}/
memory: project_${slug}
---

# ${slug}

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | step 1 | — | — | app | it works |
| 2 | step 2 | 1 | — | app | it works |
| 3 | step 3 | 2 | — | app | it works |

## Phases

### Phase 1 — step 1
- **Size:** S
- **Verification:** \`true\`

### Phase 2 — step 2
- **Size:** S
- **Verification:** \`true\`

### Phase 3 — step 3
- **Size:** S
- **Verification:** \`true\`
`;
}

/**
 * A root with three plans over a stub engine that logs every call. The board
 * read answers at once; the terminal's board (`phase-graph.sh <slug>`, no mode)
 * prints, then waits for `release` — ten seconds at most — the way a 27 s read
 * under `/bin/bash` 3.2 holds its slot.
 */
function fixture() {
  const root = repo({
    prefix: 'pc-pdbt-',
    files: {
      'docs/plans/open-one.md': planText('open-one', false),
      'docs/plans/slow-one.md': planText('slow-one', false),
      'docs/plans/closed-one.md': planText('closed-one', true),
    },
  });
  const scripts = mkdtempSync(join(tmpdir(), 'pc-pdbt-engine-'));
  put(join(scripts, 'boards', 'closed-one'), 'done: 1,2,3\nin-progress: \nstuck: \nready: \nwaiting: \n');
  put(join(scripts, 'boards', 'open-one'), 'done: 1\nin-progress: \nstuck: \nready: 2\nwaiting: 3\n');
  put(join(scripts, 'boards', 'slow-one'), 'done: \nin-progress: \nstuck: \nready: 1\nwaiting: 2,3\n');
  put(join(scripts, 'phase-graph.sh'), `#!/bin/bash
here="$(cd "$(dirname "$0")" && pwd)"
printf '%s\\n' "phase-graph.sh $*" >> "$here/calls.log"
slug="$1"; shift
case "$1" in
  --memory-block) cat "$here/boards/$slug" ;;
  --qa-mode) echo "off" ;;
  --gate-status) echo "clear (no gate)" ;;
  --repos) echo "app" ;;
  "")
    printf 'Phase graph — %s\\n' "$slug"
    sed 's/^/  /' "$here/boards/$slug"
    i=0
    while [ ! -f "$here/release" ] && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done ;;
  *) : ;;
esac
exit 0
`, 0o755);
  for (const name of ['validate.sh', 'phase-lock.sh', 'next-phase-prompt.sh']) {
    put(join(scripts, name), `#!/bin/bash
here="$(cd "$(dirname "$0")" && pwd)"
printf '%s\\n' "${name} $*" >> "$here/calls.log"
exit 0
`, 0o755);
  }
  const log = join(scripts, 'calls.log');
  const calls = (): string[] => {
    try { return readFileSync(log, 'utf8').split('\n').filter(Boolean); } catch { return []; }
  };
  return {
    root,
    scripts,
    release: join(scripts, 'release'),
    calls,
    /** Every engine call that named this plan. */
    callsFor: (slug: string) => calls().filter((line) => line.split(' ')[1] === slug),
    resetCalls: () => writeFileSync(log, ''),
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
      rmSync(scripts, { recursive: true, force: true });
    },
  };
}

function boot(fx: ReturnType<typeof fixture>): Service {
  invalidate();
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, converge: false,
    scriptsDir: fx.scripts, logFile: null,
  } as never);
  svc.push.announce = () => null;
  assert.equal(svc.open(fx.root).ok, true);
  return svc;
}

async function until(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

test('PD-1: GET /api/plans/<slug> answers in under 1 s while the board-text read sleeps, and carries the text once read', async (t) => {
  const fx = fixture();
  t.after(() => fx.cleanup());
  const svc = boot(fx);
  t.after(() => svc.close());

  // Warm the request path on another plan, so the measured read times the board text alone.
  writeFileSync(fx.release, '');
  assert.equal((await call(svc, 'GET', '/api/plans/closed-one')).status, 200);
  rmSync(fx.release);

  // The terminal's board: running, and asleep until `release`.
  const reading = svc.boardText('open-one');
  await until('the board-text read to start', () => fx.calls().includes('phase-graph.sh open-one'));

  const started = performance.now();
  const res = await call(svc, 'GET', '/api/plans/open-one');
  const ms = performance.now() - started;
  console.log(`# PD-1 GET /api/plans/open-one: ${Math.round(ms)} ms with the board text still reading`);
  assert.equal(res.status, 200);
  assert.ok(ms < 1000, `the detail answered in ${Math.round(ms)} ms — it waited on the board text`);
  assert.equal('boardText' in (res.body as object), false, 'no board text before this revision\'s is read');

  writeFileSync(fx.release, '');
  const text = await reading;
  assert.equal(text.split('\n')[0], 'Phase graph — open-one');
  const again = await call(svc, 'GET', '/api/plans/open-one');
  assert.equal((again.body as { boardText?: string }).boardText, text, 'once read for this revision, the detail carries it');
  const board = await call(svc, 'GET', '/api/plans/open-one/board');
  assert.equal(board.status, 200);
  assert.equal((board.body as { text?: string }).text, text, '…and GET …/board serves it');
});

test('PD-2: a board text cut at its ceiling is served under the [partial — …] first line', async (t) => {
  const fx = fixture();
  t.after(() => fx.cleanup());
  const ceilings = setEngineTimeouts({ board: 1000 });
  const probe = setEngineLoadProbe(() => 0);
  const backoff = setEngineRetryBackoff(0);
  t.after(() => {
    setEngineTimeouts(ceilings);
    setEngineLoadProbe(probe);
    setEngineRetryBackoff(backoff);
  });
  const svc = boot(fx);
  t.after(() => svc.close());

  // No `release`: the read prints its board, then sleeps past its 1 s ceiling.
  const text = await svc.boardText('slow-one');
  const [first, ...rest] = text.split('\n');
  assert.match(first!, /^\[partial — the engine was cut after \d+ s; this is what it printed\]$/);
  assert.deepEqual(rest.slice(0, 2), ['Phase graph — slow-one', '  done: '], 'what it printed follows the line');

  // A whole read carries no such line.
  writeFileSync(fx.release, '');
  const whole = await svc.boardText('open-one');
  assert.equal(whole.split('\n')[0], 'Phase graph — open-one');
});

test('PD-3: on a cold start a closed plan whose kept board is current costs no engine call', async (t) => {
  const fx = fixture();
  t.after(() => fx.cleanup());

  // The first process reads the closed plan once — its board and its QA regime — and keeps both.
  const first = boot(fx);
  const before = await first.summaries();
  assert.equal(before.find((s) => s.slug === 'closed-one')?.done, 3);
  assert.deepEqual(
    fx.callsFor('closed-one').sort(),
    ['phase-graph.sh closed-one --memory-block', 'phase-graph.sh closed-one --qa-mode'],
  );
  first.close();

  // A cold start: a new process, nothing in memory.
  fx.resetCalls();
  const second = boot(fx);
  t.after(() => second.close());
  const list = await second.summaries();
  assert.equal(list.find((s) => s.slug === 'closed-one')?.done, 3, 'the kept board answers');
  assert.deepEqual((await second.board('closed-one')).done, [1, 2, 3]);
  assert.equal((await second.qaMode('closed-one')).mode, 'off');
  console.log(`# PD-3 cold start: closed-one ${fx.callsFor('closed-one').length} engine calls, open-one ${fx.callsFor('open-one').length}`);
  assert.deepEqual(fx.callsFor('closed-one'), [], 'a closed plan whose kept board is current costs no engine call');
  assert.ok(fx.callsFor('open-one').includes('phase-graph.sh open-one --memory-block'),
    'an open plan is read: its board can move with the clock while no file changes');

  // A closed plan whose files moved after the read is read again…
  put(join(fx.root, 'docs', 'handoffs', 'closed-one', 'phase-03-step-3.md'), '---\nstatus: complete\n---\n# Phase 3 — step 3\n');
  fx.resetCalls();
  const third = boot(fx);
  t.after(() => third.close());
  await third.summaries();
  assert.ok(fx.callsFor('closed-one').includes('phase-graph.sh closed-one --memory-block'), 'a moved plan is read again');

  // …and so is one kept by another `phase-graph.sh`.
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(fx.scripts, 'phase-graph.sh'), later, later);
  fx.resetCalls();
  const fourth = boot(fx);
  t.after(() => fourth.close());
  await fourth.summaries();
  assert.ok(fx.callsFor('closed-one').includes('phase-graph.sh closed-one --memory-block'), 'a changed engine reads it again');
});
