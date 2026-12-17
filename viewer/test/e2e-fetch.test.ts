/**
 * The tour's one pass-through rule (`e2e/lib/fetch.ts`, #294 #312 #344): a
 * dropped connection under load is asked again, an answer never is, and no
 * spec reaches past the helper to a bare `route.fetch()`.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { Route } from '@playwright/test';

import { TRIES, passThrough, transient } from '../e2e/lib/fetch.ts';

const E2E = fileURLToPath(new URL('../e2e', import.meta.url));

/** Every `.ts` file under `e2e/`, past the dot directories (.results, .shots). */
function e2eFiles(dir = E2E): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name.startsWith('.') || name === 'node_modules') return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return e2eFiles(path);
    return name.endsWith('.ts') ? [path] : [];
  });
}

/** A trimmed line that is code, not a comment line. */
const isCode = (code: string): boolean => !(code.startsWith('*') || code.startsWith('//') || code.startsWith('/*'));

function fakeRoute(
  method: string,
  answers: (Error | string)[],
  headers: Record<string, string> = {},
): { route: Route; calls: () => number; sent: () => unknown } {
  let calls = 0;
  let sent: unknown;
  const route = {
    request: () => ({ method: () => method, headers: () => headers }),
    fetch: async (options?: unknown) => {
      sent = options;
      const next = answers[Math.min(calls, answers.length - 1)]!;
      calls++;
      if (next instanceof Error) throw next;
      return next;
    },
  } as unknown as Route;
  return { route, calls: () => calls, sent: () => sent };
}

test('a conditional read is passed on as a whole one: a handler rewrites a body, and a 304 has none', async () => {
  const held = fakeRoute('GET', ['answer'], { accept: '*/*', 'if-none-match': 'W/"1-abc"' });
  await passThrough(held.route);
  assert.deepEqual(held.sent(), { headers: { accept: '*/*' } });

  const plain = fakeRoute('GET', ['answer'], { accept: '*/*' });
  await passThrough(plain.route);
  assert.equal(plain.sent(), undefined, 'nothing to strip: the request goes as it is');
});

test('a GET whose socket is reset is asked again, and answers', async () => {
  const { route, calls } = fakeRoute('GET', [new Error('route.fetch: read ECONNRESET'), 'answer']);
  assert.equal(await passThrough(route), 'answer');
  assert.equal(calls(), 2);
});

test('a GET reset every time gives up after TRIES, with the reset', async () => {
  const { route, calls } = fakeRoute('GET', [new Error('route.fetch: read ECONNRESET')]);
  await assert.rejects(passThrough(route), /ECONNRESET/);
  assert.equal(calls(), TRIES);
});

test('a press is fetched once: a POST is never asked twice', async () => {
  const { route, calls } = fakeRoute('POST', [new Error('route.fetch: read ECONNRESET'), 'answer']);
  await assert.rejects(passThrough(route), /ECONNRESET/);
  assert.equal(calls(), 1);
});

test('anything but a dropped connection is thrown at once', async () => {
  const { route, calls } = fakeRoute('GET', [new Error('route.fetch: Test ended'), 'answer']);
  await assert.rejects(passThrough(route), /Test ended/);
  assert.equal(calls(), 1);
  assert.equal(transient(new Error('socket hang up')), true);
  assert.equal(transient(new Error('Target page, context or browser has been closed')), false);
});

test('no spec calls route.fetch() past the helper', () => {
  const offenders: string[] = [];
  for (const path of e2eFiles()) {
    if (path === join(E2E, 'lib', 'fetch.ts')) continue;
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const code = line.trim();
        if (isCode(code) && /\broute\.fetch\(/.test(code)) offenders.push(`${relative(E2E, path)}:${i + 1}`);
      });
  }
  assert.deepEqual(offenders, [], `use passThrough(route) from e2e/lib/fetch.ts:\n  ${offenders.join('\n  ')}`);
});

// #723: the page keeps polling as a test ends, and a handler still inside its pass-through then
// throws "route.fetch: Test ended", an error outside any test that fails the whole tour and keeps
// the projects depending on it from running. `e2e/lib/routes.ts` is the answer, so every spec
// that passes a route through calls `releaseRoutesAfterEach()` once, at its top.
test('every spec that passes a route through releases its routes after each test (#723)', () => {
  const missing = e2eFiles()
    .filter((path) => path.endsWith('.spec.ts'))
    .filter((path) => {
      const source = readFileSync(path, 'utf8');
      const passes = source.split('\n').some((line) => isCode(line.trim()) && /\bpassThrough\(/.test(line));
      return passes && !/^releaseRoutesAfterEach\(\);$/m.test(source);
    })
    .map((path) => relative(E2E, path));
  assert.deepEqual(
    missing,
    [],
    `call releaseRoutesAfterEach() from e2e/lib/routes.ts at the top of:\n  ${missing.join('\n  ')}`,
  );
});
