/**
 * The log's own discipline: bounded on disk, whatever the process lifetime.
 *
 * Rotation used to run only at `open()` — once per process — so a long-lived
 * console grew the live file without bound, and the rename at the NEXT boot
 * turned all of it into a `.1` as large as the process was long (522 MB was
 * found in the wild, under an 8 MB cap). The write path now counts bytes and
 * rotates itself, the rename replaces the previous `.1` so the pair stays
 * bounded at ~2 × cap, and an oversized relic from the old bug is removed once
 * at open — with a line saying so, because half a gigabyte should not vanish
 * silently either.
 */

import '../e2e/fixture/steady-load.mjs';
import './signed-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Before the dynamic import below: MAX_BYTES is read once at module load, and
// a test that rotates megabytes to prove a point is a slow test about nothing.
process.env.PHASE_CONSOLE_LOG_MAX_BYTES = '2048';
// Sandbox BOTH homes before anything under ../server resolves them — the
// belt in shared/instances.mjs throws on a test reaching the real dirs.
const SANDBOX = mkdtempSync(join(tmpdir(), 'pc-logrot-'));
process.env.XDG_STATE_HOME = SANDBOX;
process.env.XDG_CONFIG_HOME = join(SANDBOX, 'config');

const { configureLog, log, LOG_GENERATIONS, logCompressionSettled } = await import('../server/log.ts');

const CAP = 2048;
/** Generous slack: rotation triggers on the write AFTER the cap is crossed. */
const SLACK = 512;

test('the write path rotates at the cap and the pair stays bounded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-log-'));
  const target = join(dir, 'console.log');
  configureLog(target);

  const filler = 'x'.repeat(120);
  for (let i = 0; i < 80; i += 1) log.info('fill', { filler, i });

  const live = statSync(target).size;
  assert.ok(live <= CAP + SLACK, `live file is ${live} bytes — the write path never let it run away`);
  assert.ok(existsSync(`${target}.1`), 'crossing the cap produced a rotation');
  const relic = statSync(`${target}.1`).size;
  assert.ok(
    relic <= CAP + SLACK,
    `rotated file is ${relic} bytes — rename REPLACES the previous .1, it never accumulates`,
  );
});

test('an oversized `.1` from the pre-cap era is removed once, with a line saying so', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-log-relic-'));
  const target = join(dir, 'console.log');
  // More than twice the cap cannot be a product of the current code — rotation
  // replaces `.1` with a live file the write path keeps under the cap.
  writeFileSync(`${target}.1`, 'y'.repeat(3 * CAP));

  configureLog(target);

  assert.ok(!existsSync(`${target}.1`), 'the relic is gone');
  const entries = readFileSync(target, 'utf8').trim().split('\n')
    .map((line) => JSON.parse(line) as { event: string; data?: { bytes?: number } });
  const note = entries.find((entry) => entry.event === 'log.relic-removed');
  assert.ok(note, 'the removal wrote itself down');
  assert.equal(note?.data?.bytes, 3 * CAP);
});

test('a normal-sized `.1` is left alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-log-keep-'));
  const target = join(dir, 'console.log');
  writeFileSync(`${target}.1`, 'z'.repeat(CAP));

  configureLog(target);
  log.info('boot');

  assert.ok(existsSync(`${target}.1`), 'one rotation\'s worth of history is history, not a relic');
  assert.equal(statSync(`${target}.1`).size, CAP);
});

/** One line bigger than the cap, so the NEXT write rotates and the line is the only mark its generation holds. */
function fillOne(mark: string): void {
  log.info('fill', { mark, filler: 'x'.repeat(CAP + 64) });
}

test('N-60: five rotations leave a plain .1 and gunzip-able .2.gz … .5.gz, a sixth drops the oldest, and the new file opens with log.rotated', async () => {
  assert.equal(LOG_GENERATIONS, 5);
  const dir = mkdtempSync(join(tmpdir(), 'pc-log-gens-'));
  const target = join(dir, 'console.log');
  configureLog(target);
  const rotatedFirst = (): string => (JSON.parse(readFileSync(target, 'utf8').split('\n')[0]!) as { event: string }).event;

  for (let gen = 1; gen <= 5; gen += 1) {
    fillOne(`gen${gen}`);
    log.info('after', { gen }); // the write after the cap rotates
    await logCompressionSettled();
  }
  assert.equal(rotatedFirst(), 'log.rotated');
  const first = JSON.parse(readFileSync(target, 'utf8').split('\n')[0]!) as { data: { generations: number; compressed: number } };
  assert.equal(first.data.generations, 5);
  assert.ok(readFileSync(`${target}.1`, 'utf8').includes('"mark":"gen5"'), '.1 is plain text and the newest generation');
  assert.ok(!existsSync(`${target}.1.gz`), '.1 is never compressed');
  assert.ok(!existsSync(`${target}.2`), 'the plain .2 was compressed away');
  const marksOf = (): string[] => [2, 3, 4, 5].map((n) => {
    const text = gunzipSync(readFileSync(`${target}.${n}.gz`)).toString('utf8');
    return /"mark":"(gen\d)"/.exec(text)![1]!;
  });
  assert.deepEqual(marksOf(), ['gen4', 'gen3', 'gen2', 'gen1']);

  fillOne('gen6');
  log.info('after', { gen: 6 });
  await logCompressionSettled();
  assert.ok(!existsSync(`${target}.6.gz`), 'no sixth compressed generation');
  assert.deepEqual(marksOf(), ['gen5', 'gen4', 'gen3', 'gen2'], 'the oldest (gen1) was dropped');
});

test('N-60: a rotation while the previous compression is still running loses and doubles nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-log-rapid-'));
  const target = join(dir, 'console.log');
  configureLog(target);
  for (let gen = 1; gen <= 4; gen += 1) { fillOne(`r${gen}`); log.info('after'); } // no await between
  await logCompressionSettled();
  const seen: string[] = [`${target}.1`, ...[2, 3, 4, 5].map((n) => `${target}.${n}.gz`)]
    .filter((path) => existsSync(path))
    .map((path) => (path.endsWith('.gz') ? gunzipSync(readFileSync(path)).toString('utf8') : readFileSync(path, 'utf8')))
    .map((text) => /"mark":"(r\d)"/.exec(text)?.[1] ?? '?');
  assert.deepEqual(seen, ['r4', 'r3', 'r2', 'r1'], 'every generation present once, in order');
  assert.ok(!existsSync(`${target}.2`));
});

test('N-60: a .2 a crash left plain is compressed at the next open()', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-log-crash-'));
  const target = join(dir, 'console.log');
  writeFileSync(`${target}.2`, 'left plain by a crash\n');
  configureLog(target);
  await logCompressionSettled();
  assert.ok(!existsSync(`${target}.2`));
  assert.equal(gunzipSync(readFileSync(`${target}.2.gz`)).toString('utf8'), 'left plain by a crash\n');
  // A .2 whose .gz is already whole is only removed.
  writeFileSync(`${target}.2`, 'duplicate');
  writeFileSync(`${target}.2.gz`, gzipSync('whole'));
  configureLog(target);
  await logCompressionSettled();
  assert.ok(!existsSync(`${target}.2`));
  assert.equal(gunzipSync(readFileSync(`${target}.2.gz`)).toString('utf8'), 'whole');
});
