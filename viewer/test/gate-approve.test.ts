/**
 * Approving a gate — the write path.
 *
 * A `manual` gate used to be a wall with no door: the runner parked the phase
 * and the only way through was hand-editing the plan. The Gate card's POST
 * writes a clearance row (`gate-approve.sh` → docs/handoffs/<slug>/gate-status.md)
 * that `--gate-status` honours for EVERY gate kind, and the service reports the
 * POSTCONDITION read back from the engine, never the script's exit code.
 *
 * What this pins: approve flips the live verdict to clear; revoke restores the
 * gate; writes-off refuses with the standard sentence; the request validation
 * refuses hostile `by` strings; and the sidecar file never flips QA gating on
 * (it is deliberately not test-status.md).
 */

import '../e2e/fixture/steady-load.mjs';
import './signed-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every state-dir consumer this pulls in reads these at module load, so they
// have to be redirected before the imports below.
const STATE_HOME = mkdtempSync(join(tmpdir(), 'pc-gate-state-'));
process.env.XDG_STATE_HOME = STATE_HOME;
process.env.XDG_CONFIG_HOME = join(STATE_HOME, 'config');

const { SKILL_DIR } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { planWrite, WriteError } = await import('../server/writes.ts');

const SCRIPTS = join(SKILL_DIR, 'scripts');
const flags = { port: 0, host: '127.0.0.1', open: false, allowWrites: true, scriptsDir: SCRIPTS, logFile: null };

const PLAN = `---
slug: SLUG
created: 2026-08-01
status: active
phases: 3
handoffs: docs/handoffs/SLUG/
memory: project_SLUG
---

# SLUG

## Session budget

- **Target model:** \`claude-opus-5\` · **budget:** ~200K phase weight per session.

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | manual-gated | — | — | app | it works |
| 2 | ai-gated | — | — | app | it works |
| 3 | open | — | — | app | it works |

## Phases

### Phase 1 — manual-gated *(GATED)*
- **Gates (must clear first):**
  1. mint the fixture keys in the admin panel
  2. export them into the operator env
- **Gate-check:** manual operator keys exported
- **Size:** S

### Phase 2 — ai-gated *(GATED)*
- **Gates (must clear first):** staging deployed and smoke tests green
- **Gate-check:** ai verify staging deploy and smoke tests
- **Size:** S

### Phase 3 — open
- **Size:** S
`;

function library(slug: string) {
  const root = mkdtempSync(join(tmpdir(), 'pc-gate-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  mkdirSync(join(root, 'docs', 'handoffs', slug), { recursive: true });
  writeFileSync(join(root, 'docs', 'plans', `${slug}.md`), PLAN.replaceAll('SLUG', slug));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function service(t: { after(fn: () => void): void }, root: string, overrides: Record<string, unknown> = {}) {
  const svc = new Service({ ...flags, ...overrides } as never);
  const check = svc.open(root);
  assert.equal(check.ok, true, `expected a readable library: ${JSON.stringify(check)}`);
  t.after(() => svc.close());
  return svc;
}

/* ------------------------------------------------------------------ *
 * The end-to-end write
 * ------------------------------------------------------------------ */

test('approving a manual gate flips the live verdict to clear, revoking restores it', async (t) => {
  const lib = library('gatey');
  t.after(lib.cleanup);
  const svc = service(t, lib.root);

  const before = await svc.gateStatus('gatey', 1);
  assert.equal(before?.clear, false);
  assert.equal(before?.kind, 'manual');

  // The Gate card from a browser — a person's press, the only one a MANUAL gate
  // opens to (control-tower phase 107, #174; manual-gate-person-only.test.ts).
  const approved = await svc.approveGate('gatey', 1, { approve: true, by: 'operator', note: 'keys minted + exported', door: 'local' });
  assert.equal(approved.ok, true, approved.detail);
  assert.equal(approved.gate?.clear, true);
  assert.match(approved.gate?.detail ?? '', /approved by operator/);

  const file = join(lib.root, 'docs', 'handoffs', 'gatey', 'gate-status.md');
  assert.ok(existsSync(file), 'the clearance sidecar exists');
  assert.match(readFileSync(file, 'utf8'), /\| 1 \| yes \| operator \| \d{4}-\d{2}-\d{2} \| keys minted \+ exported \| console \|/);
  // The sidecar is NOT the QA table — recording an approval must not flip QA on.
  assert.ok(!existsSync(join(lib.root, 'docs', 'handoffs', 'gatey', 'test-status.md')));
  assert.equal((await svc.qaMode('gatey')).mode, 'off');

  const revoked = await svc.approveGate('gatey', 1, { approve: false, by: 'operator' });
  assert.equal(revoked.ok, true, revoked.detail);
  assert.equal(revoked.gate?.clear, false);
  assert.equal(revoked.gate?.kind, 'manual');
});

/* ------------------------------------------------------------------ *
 * N-52 (steady-console phase 22): the console commits what it writes.
 * zarekar.com's P3–P11 sessions met `gate-status.md` and `landing.md`
 * untracked in the handoff folder and read them, six handoffs running, as
 * "another session's". A Gate press and a landing record now each start one
 * `phase-lock.sh mirror-file` commit of that file ALONE.
 * ------------------------------------------------------------------ */

test('N-52: after a console Gate press and a landing record, git status of the docs root lists neither file — each committed alone, a stranger\'s staged file left staged', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { runWrite, mirrorsSettled } = await import('../server/writes.ts') as typeof import('../server/writes.ts') & { mirrorsSettled?: () => Promise<void> };
  assert.equal(typeof mirrorsSettled, 'function', 'writes.ts exports mirrorsSettled (N-52)');
  const lib = library('kept');
  t.after(lib.cleanup);
  const git = (...args: string[]): string => String(execFileSync('git', args, {
    cwd: lib.root, encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', GIT_AUTHOR_NAME: 'p22', GIT_AUTHOR_EMAIL: 'p22@example.invalid', GIT_COMMITTER_NAME: 'p22', GIT_COMMITTER_EMAIL: 'p22@example.invalid' },
  })).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'p22@example.invalid');
  git('config', 'user.name', 'p22');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  writeFileSync(join(lib.root, 'notes.md'), 'a person is mid-commit\n');
  git('add', 'notes.md');
  const svc = service(t, lib.root);

  const approved = await svc.approveGate('kept', 1, { approve: true, by: 'operator', note: 'keys minted', door: 'local' });
  assert.equal(approved.ok, true, approved.detail);
  await mirrorsSettled!();
  // The approval's note rides with its row (steady-console phase 26, #568): the
  // note's own file is committed beside gate-status.md, and nothing else is.
  assert.equal(git('show', '--name-only', '--format=', 'HEAD'),
    'docs/handoffs/kept/gate-notes/phase-01.md\ndocs/handoffs/kept/gate-status.md', 'the gate file and its note, committed alone');
  assert.match(git('log', '-1', '--format=%s'), /^phase-console: gate-status\.md \(kept\)/);

  const landed = await runWrite(
    planWrite({ action: 'landing-record', slug: 'kept', phase: 3, state: 'landed', sha: 'abc1234', by: 'console' }, { root: lib.root }),
    { scriptsDir: SCRIPTS, root: lib.root },
  );
  assert.equal(landed.ok, true, landed.stderr);
  await mirrorsSettled!();
  assert.equal(git('show', '--name-only', '--format=', 'HEAD'), 'docs/handoffs/kept/landing.md', 'the ledger, committed alone');

  const porcelain = git('status', '--porcelain');
  assert.ok(!/gate-status\.md|gate-notes|landing\.md/.test(porcelain), `neither file is left for a session to find: ${porcelain}`);
  assert.match(porcelain, /^A {2}notes\.md$/m, 'a file somebody else staged stays staged');
});

test('an ai gate is approvable too — both categories share the one door', async (t) => {
  const lib = library('aigate');
  t.after(lib.cleanup);
  const svc = service(t, lib.root);

  const before = await svc.gateStatus('aigate', 2);
  assert.equal(before?.clear, false);
  assert.equal(before?.kind, 'ai');
  assert.match(before?.detail ?? '', /verify staging deploy/);

  const approved = await svc.approveGate('aigate', 2, { approve: true, by: 'phase-2-session' });
  assert.equal(approved.ok, true, approved.detail);
  assert.equal(approved.gate?.clear, true);
});

test('with writes off the answer is the standard refusal, and nothing is written', async (t) => {
  const lib = library('frozen');
  t.after(lib.cleanup);
  const svc = service(t, lib.root, { allowWrites: false });

  const outcome = await svc.approveGate('frozen', 1, { approve: true });
  assert.equal(outcome.ok, false);
  assert.match(outcome.detail, /Writes are disabled/);
  assert.ok(!existsSync(join(lib.root, 'docs', 'handoffs', 'frozen', 'gate-status.md')));
});

test('the gateKind travels on the phase view', async (t) => {
  const lib = library('kinds');
  t.after(lib.cleanup);
  const svc = service(t, lib.root);

  const detail = await svc.detail('kinds');
  const kinds = Object.fromEntries(detail!.phases.map((p) => [p.phase, p.gateKind]));
  assert.deepEqual(kinds, { 1: 'human', 2: 'ai', 3: 'none' });
});

/* ------------------------------------------------------------------ *
 * Request validation
 * ------------------------------------------------------------------ */

test('planWrite builds the exact argv, and refuses hostile input', () => {
  const opts = { root: '/x' };
  assert.deepEqual(
    planWrite({ action: 'gate-approve', slug: 'demo', phase: 3, by: 'op', reason: 'done' }, opts).args,
    ['demo', '3', '--by', 'op', '--note', 'done'],
  );
  assert.deepEqual(
    planWrite({ action: 'gate-approve', slug: 'demo', phase: 3, revoke: true }, opts).args,
    ['demo', '3', '--revoke'],
  );
  assert.throws(
    () => planWrite({ action: 'gate-approve', slug: 'demo', phase: 3, by: '--revoke' }, opts),
    WriteError,
    'an option-shaped by must not become an argv flag',
  );
  assert.throws(() => planWrite({ action: 'gate-approve', slug: 'demo', phase: 0 }, opts), WriteError);
  assert.throws(() => planWrite({ action: 'gate-approve', slug: 'Bad Slug', phase: 1 }, opts), WriteError);
});

/* ------------------------------------------------------------------ *
 * P9 — the qa-record door's own refusals (issue #11)
 * ------------------------------------------------------------------ */

const qaPlan = (request: Record<string, unknown>) =>
  planWrite({ action: 'qa-record', slug: 'demo', phase: 2, ...request } as never, { root: '/tmp' });

test('P9: a waiver reason reaches the script at 280 characters, not 200', () => {
  // The client textarea, the `qa-waive` route and `qa-record.sh` all agree on
  // 280; this door silently cut at `REASON_MAX` (200) first, so an operator's
  // last eighty characters vanished between the box they typed in and the file
  // (QA round 1, L5). `REASON_MAX` still bounds a plan's `closed_reason` and a
  // gate note — different fields, different files.
  const reason = 'x'.repeat(300);
  const args = qaPlan({ result: 'waived', report: 'reports/phase-02-qa.md', reason }).args;
  const why = args[args.indexOf('--reason') + 1];
  assert.equal(why.length, 280);
});

test('P9: a reason is refused on anything but a waiver, and a round on a pending row', () => {
  // Refused with a SENTENCE here rather than by an exit code the browser would
  // render as "the write failed" — the same rule the script keeps.
  assert.throws(
    () => qaPlan({ result: 'pass', report: 'reports/phase-02-qa.md', reason: 'why' }),
    /only recorded with a waiver/,
  );
  assert.throws(
    () => qaPlan({ result: 'pending', report: 'reports/phase-02-qa.md', round: 2 }),
    /roundless/,
  );
  assert.throws(
    () => qaPlan({ result: 'pass', report: 'reports/phase-02-qa.md', round: 1_000_000 }),
    /six digits/,
  );
});

test('P9: a round the caller chose rides through verbatim — this door never numbers one', () => {
  // The only caller that passes a round is the QA-recovery loop, which has
  // already asked the ONE chooser. A second opinion about which round this is
  // has been the defect four times (Phase 4, QA rounds 1-4).
  const args = qaPlan({ result: 'fail', report: 'reports/phase-02-qa-round3.md', round: 3 }).args;
  assert.deepEqual(args.slice(-2), ['--round', '3']);
  // …and absent means absent: the script's own default decides.
  assert.ok(!qaPlan({ result: 'fail', report: 'reports/phase-02-qa.md' }).args.includes('--round'));
});
