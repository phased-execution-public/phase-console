#!/usr/bin/env bats
# gates.sh's server-suite stage reads the suite's ledger (#339): `node --test`
# reports a file whose process stops part way as green, so the stage compares
# the files it planned with the files that reported in full and fails on a gap.
# Each case plants a throwaway viewer with its own test files and runs ONE
# stage of the sourced script under the 3.2 system bash.
load ../helpers/test_helper

setup() {
  command -v node >/dev/null 2>&1 || skip "node is not installed"
  VIEWER_DIR="$BATS_TEST_TMPDIR/viewer"
  mkdir -p "$VIEWER_DIR/test" "$VIEWER_DIR/server/runner"
  # The suites' re-export and the reporter it names, which the console ships.
  cp "$PE_DIR/viewer/test/suite-ledger.mjs" "$VIEWER_DIR/test/"
  cp "$PE_DIR/viewer/server/runner/suite-ledger.mjs" "$VIEWER_DIR/server/runner/"
  # The preload every bounded `node --test` of gates.sh names (NODE_TEST_BOUND's
  # --import, #666): without it node stops on ERR_MODULE_NOT_FOUND before a test runs.
  cp "$PE_DIR/viewer/test/flush-stdout.mjs" "$VIEWER_DIR/test/"
  cat > "$VIEWER_DIR/test/whole.test.ts" <<'TS'
import test from 'node:test';
test('one', () => {});
test('two', () => {});
test.skip('three, skipped', () => {});
TS
}

server_suite() {
  # The arguments are cleared before the source: gates.sh reads its own options.
  run "$SYS_BASH" -c 'g=$1 v=$2; set --; source "$g" && VIEWER="$v" && stage_server_suite' _ \
    "$PE_SCRIPTS/gates.sh" "$VIEWER_DIR"
}

@test "gates-suite: a suite whose every file reports in full is green" {
  server_suite
  [ "$status" -eq 0 ]
  [[ "$output" != *"suite gap"* ]]
}

@test "gates-suite: a planted mid-run stop reads red, naming the file and the count" {
  cat > "$VIEWER_DIR/test/stops.test.ts" <<'TS'
import test from 'node:test';
test('first', () => {});
test('second stops the process', async () => {
  await new Promise((resolve) => setTimeout(resolve, 200));
  process.exit(0);
});
test('third, never reported', () => {});
TS
  server_suite
  [ "$status" -ne 0 ]
  [[ "$output" == *"suite gap: test/stops.test.ts stopped part way — 1 of 3 tests reported"* ]] || false
  [[ "$output" == *"NOT green"* ]] || false
  [[ "$output" != *"whole.test.ts"*"gap"* ]]
}

@test "gates-suite: a file that stops before it reports anything reads red too" {
  cat > "$VIEWER_DIR/test/silent.test.ts" <<'TS'
import test from 'node:test';
test('stops at once', () => { process.exit(0); });
test('never reported', () => {});
TS
  server_suite
  [ "$status" -ne 0 ]
  [[ "$output" == *"suite gap: test/silent.test.ts"* ]]
}

@test "gates-suite: a planned file the ledger never names is a gap" {
  printf 'test/whole.test.ts\t3\t3\t3\n' > "$BATS_TEST_TMPDIR/ledger"
  run "$SYS_BASH" -c 'g=$1 l=$2; set --; source "$g" && suite_gaps "$l" test/whole.test.ts test/missing.test.ts' _ \
    "$PE_SCRIPTS/gates.sh" "$BATS_TEST_TMPDIR/ledger"
  [ "$status" -eq 1 ]
  [[ "$output" == *"suite gap: test/missing.test.ts never reported"* ]]
}

@test "gates-suite: fewer reported than the fourth column declares names the late-registration gap" {
  # N-40 (steady-console phase 33): a file that DECLARES more top-level tests
  # than it reported lost the rest to a top-level await under --test-force-exit.
  printf 'test/whole.test.ts\t1\t1\t3\n' > "$BATS_TEST_TMPDIR/ledger"
  run "$SYS_BASH" -c 'g=$1 l=$2; set --; source "$g" && suite_gaps "$l" test/whole.test.ts' _ \
    "$PE_SCRIPTS/gates.sh" "$BATS_TEST_TMPDIR/ledger"
  [ "$status" -eq 1 ]
  [[ "$output" == *"suite gap: test/whole.test.ts declares 3 top-level tests and reported 1 — a test registered after a top-level await never ran under --test-force-exit"* ]]
}

@test "gates-suite: a dash in the fourth column skips the declared check" {
  printf 'test/whole.test.ts\t1\t1\t-\n' > "$BATS_TEST_TMPDIR/ledger"
  run "$SYS_BASH" -c 'g=$1 l=$2; set --; source "$g" && suite_gaps "$l" test/whole.test.ts' _ \
    "$PE_SCRIPTS/gates.sh" "$BATS_TEST_TMPDIR/ledger"
  [ "$status" -eq 0 ]
}
