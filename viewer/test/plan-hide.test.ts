/**
 * A person can hide a stale plan entry (steady-console phase 7, N-33, #611).
 *
 * A plan nobody means to run again still sat in the list, in Your turn and in
 * the sweeps for ever. Hiding it is this console's DISPLAY choice — kept in
 * `prefs.hiddenPlans`, never a change to the plan's files — and a plan with a
 * live run cannot be hidden.
 *
 *   PH-1  `POST /api/plans/:slug/visibility {hidden}` stores the choice; `GET
 *         /api/plans` leaves the plan out, `?hidden=1` lists every plan and
 *         marks the hidden one; showing it brings it back. The journal takes
 *         `plan.hidden` and `plan.shown` on the plan's newest run.
 *   PH-2  A plan with a live run is refused 409 and stays listed; an unknown
 *         plan is 404, a body without a boolean 400.
 *   PH-3  The inbox raises nothing for a hidden plan — and raises it again
 *         once it is shown.
 *   PH-4  The convergence sweep and the session-inbox sweep skip a hidden plan.
 *   PH-5  The stored list is read through one gate, on disk and in a patch.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SKILL_DIR } from '../server/config.ts';
import { invalidate } from '../server/engine.ts';
import { Service } from '../server/service.ts';
import { flushRunSaves, journalFile, newRun, saveRun } from '../server/runner/state.ts';
import { call, journalOf } from './verb-harness.ts';

process.env.PHASE_CONSOLE_LOG = '';

const GATED = `---
slug: SLUG
created: 2026-10-20
status: active
phases: 2
handoffs: docs/handoffs/SLUG/
memory: project_SLUG
---

# SLUG

## Phase graph

| Phase | Title | Depends on | Parallel-safe with | Repos | Exit criteria |
|------:|-------|-----------|--------------------|-------|---------------|
| 1 | release | — | — | app | it ships |
| 2 | after | 1 | — | app | it works |

## Phases

### Phase 1 — release *(GATED)*
- **Size:** S
- **Gates (must clear first):** the owner approves the release
- **Gate-check:** manual the owner approves the release
- **Verification:** \`true\`

### Phase 2 — after
- **Size:** S
- **Verification:** \`true\`
`;

type T = { after(fn: () => void): void };

function open(t: T, slugs: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'pc-plan-hide-'));
  mkdirSync(join(root, 'docs', 'plans'), { recursive: true });
  for (const slug of slugs) {
    mkdirSync(join(root, 'docs', 'handoffs', slug), { recursive: true });
    writeFileSync(join(root, 'docs', 'plans', `${slug}.md`), GATED.replaceAll('SLUG', slug));
  }
  invalidate();
  const svc = new Service({
    port: 0, host: '127.0.0.1', open: false, allowWrites: true, converge: false,
    scriptsDir: join(SKILL_DIR, 'scripts'), logFile: null,
  } as never);
  svc.push.announce = () => null;
  assert.equal(svc.open(root).ok, true);
  t.after(() => { svc.close(); rmSync(root, { recursive: true, force: true }); });
  return { svc, root };
}

const listed = async (svc: Service, query = '') =>
  ((await call(svc, 'GET', `/api/plans${query}`)).body as { slug: string; hidden?: boolean }[]);
const until = async (predicate: () => Promise<boolean> | boolean, ms = 15_000) => {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
};

test('PH-1: hiding a plan leaves it out of GET /api/plans, ?hidden=1 lists it marked, showing it brings it back', async (t) => {
  const { svc, root } = open(t, ['stale-one', 'kept-one']);
  // A finished run of the stale plan, so the journal has a run to take the line.
  const run = newRun({ slug: 'stale-one', root });
  run.status = 'finished';
  saveRun(run);
  flushRunSaves();

  assert.deepEqual((await listed(svc)).map((p) => p.slug).sort(), ['kept-one', 'stale-one']);

  const hid = await call(svc, 'POST', '/api/plans/stale-one/visibility', { hidden: true });
  assert.equal(hid.status, 200);
  assert.deepEqual(hid.body, { ok: true, slug: 'stale-one', hidden: true, changed: true });
  assert.deepEqual(svc.prefs.hiddenPlans, ['stale-one']);

  assert.deepEqual((await listed(svc)).map((p) => p.slug), ['kept-one'], 'the default list leaves it out');
  const all = await listed(svc, '?hidden=1');
  assert.deepEqual(all.map((p) => p.slug).sort(), ['kept-one', 'stale-one']);
  assert.equal(all.find((p) => p.slug === 'stale-one')?.hidden, true);
  assert.equal(all.find((p) => p.slug === 'kept-one')?.hidden, undefined, 'only a hidden plan is marked');
  assert.equal((await call(svc, 'GET', '/api/plans/stale-one')).status, 200, 'the plan itself is still readable');

  const again = await call(svc, 'POST', '/api/plans/stale-one/visibility', { hidden: true });
  assert.equal(again.body.changed, false, 'hiding a hidden plan changes nothing');

  const shown = await call(svc, 'POST', '/api/plans/stale-one/visibility', { hidden: false });
  assert.equal(shown.status, 200);
  assert.equal(shown.body.hidden, false);
  assert.deepEqual(svc.prefs.hiddenPlans ?? [], []);
  assert.deepEqual((await listed(svc)).map((p) => p.slug).sort(), ['kept-one', 'stale-one']);

  const events = journalOf(journalFile(root, 'stale-one', run.id)).map((line) => line.event);
  assert.deepEqual(events.filter((event) => event.startsWith('plan.')), ['plan.hidden', 'plan.shown']);
});

test('PH-2: a plan with a live run is refused 409; an unknown plan is 404; a body without a boolean is 400', async (t) => {
  const { svc } = open(t, ['busy-one']);
  // A loop behind the plan: the runner says it is busy and its run is running.
  (svc as unknown as { runners: Map<string, unknown> }).runners.set('busy-one', {
    busy: () => true, current: () => ({ slug: 'busy-one', status: 'running' }),
  });
  const refused = await call(svc, 'POST', '/api/plans/busy-one/visibility', { hidden: true });
  assert.equal(refused.status, 409);
  assert.match(String(refused.body.error), /run in progress/);
  assert.deepEqual(svc.prefs.hiddenPlans ?? [], [], 'nothing was stored');
  assert.deepEqual((await listed(svc)).map((p) => p.slug), ['busy-one']);

  assert.equal((await call(svc, 'POST', '/api/plans/nope/visibility', { hidden: true })).status, 404);
  assert.equal((await call(svc, 'POST', '/api/plans/busy-one/visibility', { hidden: 'yes' })).status, 400);
  assert.equal((await call(svc, 'POST', '/api/plans/busy-one/visibility', {})).status, 400);
});

test('PH-3: the inbox raises nothing for a hidden plan, and raises it again once shown', async (t) => {
  const { svc } = open(t, ['stale-gate', 'kept-gate']);
  const rows = async (slug: string) =>
    (await svc.attention(true)).items.filter((item) => item.slug === slug);
  assert.ok(await until(async () => (await rows('stale-gate')).length > 0), 'the shut gate asks a person');
  assert.ok(await until(async () => (await rows('kept-gate')).length > 0));

  assert.equal((await call(svc, 'POST', '/api/plans/stale-gate/visibility', { hidden: true })).status, 200);
  assert.deepEqual((await rows('stale-gate')).map((item) => item.kind), [], 'a hidden plan raises nothing');
  assert.ok((await rows('kept-gate')).length > 0, 'its neighbour still does');

  assert.equal((await call(svc, 'POST', '/api/plans/stale-gate/visibility', { hidden: false })).status, 200);
  assert.ok(await until(async () => (await rows('stale-gate')).length > 0), 'shown again, the gate asks again');
});

test('PH-4: the convergence sweep and the session-inbox sweep skip a hidden plan', async (t) => {
  const { svc, root } = open(t, ['stale-sweep', 'kept-sweep']);
  // Both plans are phased with a run on disk, so the converge sweep would visit them.
  for (const slug of ['stale-sweep', 'kept-sweep']) {
    const run = newRun({ slug, root });
    run.status = 'halted';
    saveRun(run);
  }
  flushRunSaves();
  const inner = svc as unknown as {
    convergeAutomatic(): boolean;
    convergeSlugs(): string[];
    sweepSessionInbox(root: string, boot?: boolean): void;
    ingestRulingsFor(slug: string): void;
  };
  inner.convergeAutomatic = () => true;
  assert.deepEqual(inner.convergeSlugs().sort(), ['kept-sweep', 'stale-sweep']);
  const visited: string[] = [];
  const ingest = inner.ingestRulingsFor.bind(svc);
  inner.ingestRulingsFor = (slug) => { visited.push(slug); ingest(slug); };
  inner.sweepSessionInbox(root, true);
  assert.deepEqual([...visited].sort(), ['kept-sweep', 'stale-sweep']);

  assert.equal((await call(svc, 'POST', '/api/plans/stale-sweep/visibility', { hidden: true })).status, 200);
  assert.deepEqual(inner.convergeSlugs(), ['kept-sweep'], 'the convergence sweep leaves it out');
  visited.length = 0;
  inner.sweepSessionInbox(root, true);
  assert.deepEqual(visited, ['kept-sweep'], 'so does the session-inbox sweep');
});

test('PH-5: the stored list passes one gate — slugs only, once each — on disk and in a patch', async (t) => {
  const { hiddenPlansOf } = await import('../shared/plan-vocab.js');
  assert.deepEqual(hiddenPlansOf(['a-plan', 'a-plan', '../etc/passwd', 'b.plan', 7, '', { x: 1 }]), ['a-plan', 'b.plan']);
  assert.deepEqual(hiddenPlansOf('a-plan'), []);
  const { svc } = open(t, ['a-plan']);
  assert.deepEqual(svc.savePreferences({ hiddenPlans: ['a-plan', '../x', 'a-plan'] }).hiddenPlans, ['a-plan']);
  assert.deepEqual(svc.savePreferences({ hiddenPlans: 'a-plan' } as never).hiddenPlans, ['a-plan'], 'a non-array is dropped, the stored list survives');
  assert.deepEqual(svc.savePreferences({ hiddenPlans: [] }).hiddenPlans ?? [], []);
});
