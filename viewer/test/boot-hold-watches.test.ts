/**
 * A console booted under a hold still asks the watches of a run a person
 * starts or resumes (steady-console phase 45, #664).
 *
 * `autostart: false` (and a stop marker) hold the boot: the converger stays
 * off and so did the WATCH CLOCK — so a run a person resumed by hand parked a
 * phase on `gh:…#run/…` and waited out its whole window after the run had
 * completed, and a `date:` bound did not wake it either. The decision: the
 * clock opens on a person's start or resume (or any live run), for that run's
 * watches alone; every other run's wait for the release, and the card says
 * which, either way.
 *
 *  BW-1  a resumed run's `gh:` watch completes in a fake GitHub and its phase
 *        wakes; a run nobody resumed is not asked; the hold's sentence says so
 *  BW-2  a `date:` bound on a resumed run wakes its phase too
 */

import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { SKILL_DIR, INSTANCE } = await import('../server/config.ts');
const { Service } = await import('../server/service.ts');
const { newRun, phaseRecord, saveRun, loadRun, journalFile } = await import('../server/runner/state.ts');
const { fleetProfilePath } = await import('../shared/instances.mjs');
type RunState = import('../server/runner/state.ts').RunState;

const SCRIPTS = join(SKILL_DIR, 'scripts');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const PERSON = { by: 'operator', via: 'route', origin: 'POST /api/run/:slug/resume' } as never;

const plan = (slug: string) => `---
slug: ${slug}
created: 2026-12-14
status: active
phases: 1
---

# ${slug}

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | ship | — | — | app | it ships |

## Phases

### Phase 1 — ship
- **Size:** S
- **Verification:** \`true\`
`;

const REF_A = 'gh:acme/app#run/111';
const REF_B = 'gh:acme/other#run/222';

/** A plan root, a fake `gh` first on PATH that logs every call, and the autostart:false profile. */
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'pc-boot-watch-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  for (const slug of ['alpha', 'beta']) writeFileSync(join(root, 'docs', 'plans', `${slug}.md`), plan(slug), 'utf8');
  const bin = mkdtempSync(join(tmpdir(), 'pc-boot-watch-gh-'));
  const calls = join(bin, 'calls.log');
  const done = `'{"status":"completed","conclusion":"success"}'`;
  writeFileSync(join(bin, 'gh'), [
    '#!/bin/sh',
    `echo "$*" >> '${calls}'`,
    'case "$*" in',
    `  "run view 111 --repo acme/app --json status,conclusion") echo ${done} ;;`,
    `  "run view 222 --repo acme/other --json status,conclusion") echo ${done} ;;`,
    '  *) echo "unexpected gh $*" >&2; exit 1 ;;',
    'esac',
    '',
  ].join('\n'), 'utf8');
  chmodSync(join(bin, 'gh'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path ?? ''}`;
  const profile = fleetProfilePath();
  mkdirSync(join(profile, '..'), { recursive: true });
  writeFileSync(profile, `${JSON.stringify({ remoteHost: 'kept.example', instances: { [INSTANCE.id]: { autostart: false } } }, null, 2)}\n`);
  const open: { close(): void }[] = [];
  return {
    root, open,
    asked: () => (existsSync(calls) ? readFileSync(calls, 'utf8') : ''),
    cleanup: () => {
      for (const svc of open.splice(0)) svc.close();
      process.env.PATH = path;
      rmSync(profile, { force: true });
      rmSync(bin, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** A phase parked on a declared external wait, its window 45 minutes out — what a session's `waiting-external` leaves. */
function parkOnWatch(state: RunState, ref: string): void {
  const record = phaseRecord(state, 1);
  const at = new Date().toISOString();
  record.status = 'waiting';
  record.sessionId = `sess-${state.slug}-1`;
  record.declared = { status: 'waiting-external', reason: 'the deploy finishes', watch: [ref], at } as never;
  record.watch = [ref];
  record.parkedUntil = new Date(Date.now() + 45 * 60_000).toISOString();
  state.status = 'parked' as never;
}

/** A service with the start stubbed (no session is spawned), the convergence loop switched ON. */
function service(s: ReturnType<typeof scratch>) {
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, allowRun: true, allowAgent: false,
    scriptsDir: SCRIPTS, logFile: null,
  } as never);
  (svc.flags as { converge?: boolean }).converge = true;
  const started: { slug: string; resumeRunId?: string }[] = [];
  (svc as never as { startRun: (slug: string, o: Record<string, unknown>) => Promise<unknown> }).startRun = async (slug, o) => {
    started.push({ slug, resumeRunId: o.resumeRunId as string | undefined });
    return null;
  };
  assert.equal(svc.open(s.root).ok, true);
  s.open.push(svc);
  return { svc, started };
}

function journal(root: string, slug: string, runId: string): { event: string; phase?: number; data: Record<string, unknown> }[] {
  const file = journalFile(root, slug, runId);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function until(what: string, ok: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

/**
 * Boot under `autostart: false` with alpha halted (a person will resume it)
 * and beta parked on its own watch (nobody will), then resume alpha by hand
 * and let alpha's resumed run park phase 1 on `ref`.
 */
async function bootThenResume(s: ReturnType<typeof scratch>, ref: string) {
  const alpha = newRun({ slug: 'alpha', root: s.root });
  alpha.status = 'halted' as never;
  saveRun(alpha);
  const beta = newRun({ slug: 'beta', root: s.root });
  parkOnWatch(beta, REF_B);
  saveRun(beta);

  const { svc, started } = service(s);
  await svc.bootSettled;
  await sleep(50);
  assert.equal(svc.bootHold()?.kind, 'autostart-off', 'the boot is held');
  assert.deepEqual(started.map((x) => x.slug), [], 'and nothing is re-adopted');
  assert.equal(svc.watchClock.snapshot().open, false, 'the clock is held shut with the converger');
  const before = svc.bootHold()?.watches;

  const resumed = await svc.resumeRun('alpha', PERSON);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.deepEqual(started.map((x) => x.slug), ['alpha'], 'the person resumed alpha');
  assert.equal(svc.bootHold()?.kind, 'autostart-off', 'the hold itself stands — the converger stays held');
  const after = svc.bootHold()?.watches;

  // The resumed run's session declares its wait (the live run is stubbed, so
  // its record is written here, exactly as the runner persists it).
  const live = loadRun(s.root, 'alpha', alpha.id, null)!;
  parkOnWatch(live, ref);
  saveRun(live);
  svc.watchClock.poke();
  // The words are checked after the wake (\`said\`), so a red on the base names the missing wake first.
  const said = () => {
    assert.match(String(before), /No declared watch is asked while it stands/,
      'the hold says what it does to watches — the sentence every waiting card shows');
    assert.match(String(after), /Only the watches of runs started or resumed since this boot are asked \(alpha\)/);
    assert.equal(svc.watchClock.snapshot().open, true, 'a person\'s resume opened the clock under the hold');
  };
  return { svc, alpha, beta, said };
}

test('BW-1: under autostart:false a resumed run\'s gh: watch completes in a fake GitHub and its phase wakes; a run nobody resumed is not asked', async () => {
  const s = scratch();
  try {
    const { alpha, beta, said } = await bootThenResume(s, REF_A);
    await until('alpha\'s phase 1 to wake on its landed gh: watch', () =>
      journal(s.root, 'alpha', alpha.id).some((e) => e.event === 'phase.watch-landed' && e.data?.ref === REF_A));
    assert.match(s.asked(), /run view 111 --repo acme\/app/, 'alpha\'s ref was asked of GitHub');
    assert.doesNotMatch(s.asked(), /run view 222/, 'beta was not resumed: its watch waits for the release');
    assert.equal(journal(s.root, 'beta', beta.id).some((e) => e.event === 'phase.watch-landed'), false);
    said();
  } finally { s.cleanup(); }
});

test('BW-2: under autostart:false a date: bound on a resumed run wakes its phase as a watch does', async () => {
  const s = scratch();
  try {
    const bound = `date:${new Date(Date.now() - 60_000).toISOString()}`;
    const { alpha, said } = await bootThenResume(s, bound);
    await until('alpha\'s phase 1 to wake on its passed date: bound', () =>
      journal(s.root, 'alpha', alpha.id).some((e) => e.event === 'phase.watch-landed' && e.data?.ref === bound));
    assert.doesNotMatch(s.asked(), /run view 222/, 'beta\'s watch still waits for the release');
    said();
  } finally { s.cleanup(); }
});
