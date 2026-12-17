/**
 * A deleted plan leaves the Plans page at once (steady-console phase 7, #555).
 *
 * The store re-read a deleted plan file's slug as an `orphan-handoffs` record
 * whether or not a handoff folder was left behind, so a plan somebody deleted
 * stayed on the Plans page — as a plan with nothing in it — until the console
 * restarted. A slug whose plan file AND handoff folder are both gone now
 * leaves the roster within one watcher debounce; one whose folder remains is
 * still somebody's history and stays, as `orphan-handoffs`.
 *
 * SR-1 drives the real watcher and the real route; SR-2 holds the store's own
 * answer (the record dropped, `generation` moved) without a watch.
 */

import './state-sandbox.ts';

import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { PLAN, call, scratch, service } from './verb-harness.ts';

process.env.PHASE_CONSOLE_LOG = '';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => Promise<boolean> | boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await wait(25);
  }
  return predicate();
}

const planOf = (slug: string) => PLAN.replace(/slug: alpha/, `slug: ${slug}`).replace(/^# alpha$/m, `# ${slug}`);

test('SR-1: a deleted plan file with no handoff folder leaves GET /api/plans within one watcher debounce; one with a folder stays orphan-handoffs', async (t) => {
  const root = scratch({ keeper: planOf('keeper') });
  // `gone` has a plan file and no handoff folder; `keeper` has both.
  writeFileSync(join(root, 'docs', 'plans', 'gone.md'), planOf('gone'), 'utf8');
  mkdirSync(join(root, 'docs', 'handoffs', 'keeper'), { recursive: true });
  writeFileSync(join(root, 'docs', 'handoffs', 'keeper', 'phase-01-schema.md'), '---\nstatus: complete\n---\n# done\n', 'utf8');
  const svc = await service(root);
  t.after(() => svc.close());

  const slugs = async () => ((await call(svc, 'GET', '/api/plans')).body as { slug: string; kind: string }[]);
  // The store learns of `gone` at open; the watch is armed by then.
  assert.ok((await slugs()).some((plan) => plan.slug === 'gone'), 'gone is listed while its file exists');

  const started = Date.now();
  rmSync(join(root, 'docs', 'plans', 'gone.md'));
  // One watcher debounce is 150 ms; the platform's own event delivery rides on
  // top of it, so the wait is generous and the time it took is printed.
  const left = await until(async () => !(await slugs()).some((plan) => plan.slug === 'gone'), 5_000);
  console.log(`# SR-1: gone left the list after ${Date.now() - started} ms`);
  assert.ok(left, 'a plan whose file and folder are both gone is not on the Plans page');

  rmSync(join(root, 'docs', 'plans', 'keeper.md'));
  const orphaned = await until(async () => (await slugs()).find((plan) => plan.slug === 'keeper')?.kind === 'orphan-handoffs', 5_000);
  assert.ok(orphaned, 'a plan whose folder remains stays, as orphan-handoffs');
});

test('SR-2: the store drops the record and moves its generation; a folder keeps it', async () => {
  const { Store } = await import('../server/store.ts');
  const { checkRoot } = await import('../server/config.ts');
  const root = scratch({ keeper: planOf('keeper') });
  writeFileSync(join(root, 'docs', 'plans', 'gone.md'), planOf('gone'), 'utf8');
  const store = new Store(checkRoot(root));
  store.scan();
  assert.ok(store.get('gone'));

  const planFile = join(root, 'docs', 'plans', 'gone.md');
  rmSync(planFile);
  const before = store.generation;
  store.refresh([planFile]);
  assert.equal(store.get('gone'), undefined, 'the record is dropped');
  assert.ok(store.generation > before, 'generation moves');

  const keeperFile = join(root, 'docs', 'plans', 'keeper.md');
  rmSync(keeperFile);
  store.refresh([keeperFile]);
  assert.equal(store.get('keeper')?.kind, 'orphan-handoffs', 'a remaining folder keeps it');
});
