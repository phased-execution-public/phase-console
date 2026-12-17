/**
 * No folder appears for a plan that does not exist (steady-console phase 7,
 * N-39's fifth item).
 *
 * The hub's state directory held `runs/<instance>/--help/`: a command that
 * took `--help` as a plan name wrote `docs/plans/--help.md`, the store listed
 * it, its board was read, and `rememberGoodBoard` made the plan's runs folder
 * to keep that board in. A name that starts with `-` is not a plan, and no
 * board is persisted for a slug the store does not hold as a phased plan.
 */

import './state-sandbox.ts';

import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { PLAN, call, scratch, service } from './verb-harness.ts';

process.env.PHASE_CONSOLE_LOG = '';

const { runDir } = await import('../server/runner/state.ts');

test('SD-1: a root holding docs/plans/--help.md gets no --help plan and no runs/<instance>/--help/', async (t) => {
  const root = scratch();
  writeFileSync(join(root, 'docs', 'plans', '--help.md'), PLAN.replace(/slug: alpha/, 'slug: --help'), 'utf8');
  const svc = await service(root);
  t.after(() => svc.close());

  // Every read that reads boards: the list, the summaries, the inbox.
  const plans = (await call(svc, 'GET', '/api/plans')).body as { slug: string }[];
  await svc.summaries();
  await svc.attention(true);

  assert.ok(plans.some((plan) => plan.slug === 'alpha'), 'the real plan is listed');
  assert.equal(plans.some((plan) => plan.slug === '--help'), false, 'a flag is not a plan');
  assert.equal(svc.store?.get('--help'), undefined, 'the store does not hold it');
  assert.equal(existsSync(runDir(root, '--help')), false, 'no runs folder is made for it');
  assert.equal(existsSync(runDir(root, 'alpha')), true, 'the real plan keeps its board where it always has');
});

test('SD-2: no board is persisted for a slug the store does not hold as a phased plan', async (t) => {
  const root = scratch();
  const svc = await service(root);
  t.after(() => svc.close());
  const remember = (svc as unknown as { rememberGoodBoard(slug: string, board: unknown): void }).rememberGoodBoard.bind(svc);
  remember('ghost', { done: [], ready: [], waiting: [], states: {} });
  assert.equal(existsSync(runDir(root, 'ghost')), false, 'no folder for a slug nobody listed');
});
