/**
 * The tree-wide registration rule (steady-console phase 33, N-40): no test
 * file registers a test after a top-level `await` that follows a registration.
 *
 * Under `--test-force-exit` the runner exits the module the moment the tests
 * it knows are done — so every registration that follows a top-level `await`
 * that follows a registration never runs, and the file still reads green. The
 * suite ledger's reporter fails such a file at the run (suite-timeout.test.ts
 * holds that gap and its red-proof fixture); THIS file holds the rule itself —
 * the shape is gone from the tree, so the ledger never has to name it.
 */
import './state-sandbox.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { declaredTopLevelTests, lateRegistrations } = await import('../server/runner/suite-ledger.mjs');

const HERE = fileURLToPath(new URL('.', import.meta.url));

test('no file under viewer/test/ registers a test after a top-level await that follows a registration', async () => {
  const late: string[] = [];
  let counted = 0;
  for (const name of readdirSync(HERE).sort()) {
    if (!name.endsWith('.test.ts')) continue;
    const text = readFileSync(join(HERE, name), 'utf8');
    const lines = await lateRegistrations(text);
    assert.notEqual(lines, null, `${name}: typescript must resolve here, or the rule cannot be checked`);
    if (lines!.length) late.push(`${name}:${lines!.join(',')}`);
    assert.notEqual(await declaredTopLevelTests(text), null, name);
    counted += 1;
  }
  assert.ok(counted > 100, `expected the whole tree, read ${counted}`);
  assert.deepEqual(late, [], `these files lose tests under --test-force-exit:\n${late.join('\n')}`);
});
