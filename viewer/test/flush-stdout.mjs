/**
 * A test file's report reaches the runner whole, under `--test-force-exit`.
 *
 * Under `node --test` each file is a child that reports over its stdout, a pipe
 * the runner reads, and on macOS a pipe write is asynchronous: what the pipe
 * cannot take at once waits in the child's memory. `--test-force-exit` ends the
 * child with `process.exit()` the moment its last test is done, and whatever is
 * still waiting is gone — the runner reads a clean exit and simply never hears
 * of the file's later tests. A file of synchronous tests says nothing until its
 * end (its event loop never turns), so all of it waits: on a loaded machine
 * `rehearsal-assert.test.ts` reported 219, 223, 225, 262 and 278 of its 281
 * (2026-10-19, one-pool phase 33; the gate's ledger, #339, is what saw it), and
 * `check-dist.test.ts`, whose tests wait on `execFileSync`, reported 30, 54, 58
 * and 61 of its 67 (#666, 2026-12-09). Blocking writes are Linux's behaviour
 * already: a write returns once the pipe has taken it, so the exit has nothing
 * left to drop.
 *
 * Loaded by the suite's `test` script and the release gate's node lines with
 * `--import` (steady-console phase 44), so it holds for every file before its
 * first test reports, whatever the file imports; `state-sandbox.ts` and a file
 * a §Verification line runs on its own import it too. Only a test child is
 * touched — the runner's own stdout, and a script that merely imports this, are
 * left as they were.
 */
if (process.env.NODE_TEST_CONTEXT?.startsWith('child')) {
  for (const stream of [process.stdout, process.stderr]) {
    /** @type {{ _handle?: { setBlocking?: (on: boolean) => void } }} */ (/** @type {unknown} */ (stream))._handle?.setBlocking?.(true);
  }
}
