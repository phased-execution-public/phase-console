#!/usr/bin/env bats
# phase-job.sh — a session's own long job (steady-console phase 21, #477).
#
# It forks ONE detached wrapper and returns at once; with --heavy the wrapper
# waits for a seat in the machine's heavy-job budget (viewer/server/jobs-cli.ts,
# the MachineJobs token protocol), runs the command, releases the seat and
# writes the exit code to the sentinel LAST. The budget knob is PE_JOB_BUDGET —
# a test knob the script forwards to jobs-cli as --budget.
load ../helpers/test_helper

setup() {
  scrub_pe_env
  export XDG_STATE_HOME="$BATS_TEST_TMPDIR/state"
  export PE_SLUG=demo PE_PHASE=7 PE_RUN_ID=run-1
  JOBS="$XDG_STATE_HOME/phase-console/fleet/jobs"
  mkdir -p "$JOBS"
  HOLDER=""
}

teardown() {
  [ -z "$HOLDER" ] || kill "$HOLDER" 2>/dev/null || true
  [ -z "${WRAPPER:-}" ] || kill "$WRAPPER" 2>/dev/null || true
}

pj() { "$SYS_BASH" "$PE_SCRIPTS/phase-job.sh" "$@"; }

# wait up to ~30 s for a file to exist
await_file() {
  local n=0
  while [ ! -e "$1" ] && [ "$n" -lt 300 ]; do sleep 0.1; n=$((n + 1)); done
  [ -e "$1" ]
}

@test "phase-job: --help exits 0 and names every flag" {
  run pj --help
  [ "$status" -eq 0 ]
  for flag in run --heavy --sentinel --log --help; do assert_contains "$output" "$flag"; done
  run pj -h
  [ "$status" -eq 0 ]
}

@test "phase-job: a usage error exits 2 with the usage on stderr" {
  run pj run --heavy -- true
  [ "$status" -eq 2 ]
  assert_contains "$output" "--sentinel is required"
  run pj run --sentinel "$BATS_TEST_TMPDIR/s"
  [ "$status" -eq 2 ]
  run pj run --bogus --sentinel "$BATS_TEST_TMPDIR/s" -- true
  [ "$status" -eq 2 ]
  run pj nonsense
  [ "$status" -eq 2 ]
}

@test "phase-job: an existing sentinel exits 2 and names it" {
  echo 0 > "$BATS_TEST_TMPDIR/s"
  run pj run --sentinel "$BATS_TEST_TMPDIR/s" -- true
  [ "$status" -eq 2 ]
  assert_contains "$output" "$BATS_TEST_TMPDIR/s"
}

@test "phase-job: a light job returns at once, and writes its code last" {
  run pj run --sentinel "$BATS_TEST_TMPDIR/s" -- sh -c 'echo out; exit 4'
  [ "$status" -eq 0 ]
  await_file "$BATS_TEST_TMPDIR/s"
  [ "$(cat "$BATS_TEST_TMPDIR/s")" = "4" ]
  grep -q '^out$' "$BATS_TEST_TMPDIR/s.log"
}

@test "phase-job: --heavy prints job, pid, sentinel and log; runs; writes 3; leaves no token" {
  s="$BATS_TEST_TMPDIR/s"
  run pj run --heavy --sentinel "$s" -- sh -c 'exit 3'
  [ "$status" -eq 0 ]
  [ "$(printf '%s\n' "$output" | wc -l | tr -d ' ')" = "4" ]
  printf '%s\n' "$output" | grep -qE '^job job-[0-9]+-[0-9]+-[0-9]+$'
  printf '%s\n' "$output" | grep -qE '^pid [0-9]+$'
  [ "$(printf '%s\n' "$output" | sed -n 3p)" = "sentinel $s" ]
  [ "$(printf '%s\n' "$output" | sed -n 4p)" = "log $s.log" ]
  await_file "$s"
  [ "$(cat "$s")" = "3" ]
  [ -z "$(ls "$JOBS" | grep -v '^\.')" ]
}

@test "phase-job: with a budget of one and one live token it waits, then runs when the holder dies" {
  sleep 600 & HOLDER=$!
  printf '{"id":"other","instance":"hub","slug":"x","phase":1,"purpose":"verify","command":"npm test","pid":%s,"at":"2026-12-12T00:00:00.000Z"}\n' "$HOLDER" > "$JOBS/hub-other.json"
  s="$BATS_TEST_TMPDIR/s"
  PE_JOB_BUDGET=1 run pj run --heavy --sentinel "$s" -- sh -c 'exit 3'
  [ "$status" -eq 0 ]
  WRAPPER="$(printf '%s\n' "$output" | sed -n 2p | cut -d' ' -f2)"
  # it waits: a marker under .waiting, no sentinel
  await_file "$JOBS/.waiting/session-$(printf '%s\n' "$output" | sed -n 1p | cut -d' ' -f2).json"
  [ ! -e "$s" ]
  kill "$HOLDER"; wait "$HOLDER" 2>/dev/null || true
  await_file "$s"
  [ "$(cat "$s")" = "3" ]
  [ -z "$(ls "$JOBS" | grep -v '^\.' | grep -v '^hub-other.json$')" ]
  [ -z "$(ls "$JOBS/.waiting" 2>/dev/null)" ]
}

@test "phase-job: a stop ends the job's whole group — no grandchild runs on — and writes 143 once" {
  s="$BATS_TEST_TMPDIR/stop.exit"
  run pj run --sentinel "$s" -- sh -c "sleep 300 & echo \$! > '$BATS_TEST_TMPDIR/gc'; wait"
  [ "$status" -eq 0 ]
  WRAPPER="$(printf '%s\n' "$output" | awk '$1 == "pid" { print $2 }')"
  await_file "$BATS_TEST_TMPDIR/gc"
  gc="$(cat "$BATS_TEST_TMPDIR/gc")"
  kill -TERM "$WRAPPER"
  await_file "$s"
  [ "$(cat "$s")" = "143" ]
  n=0
  while kill -0 "$gc" 2>/dev/null && [ "$n" -lt 50 ]; do sleep 0.1; n=$((n + 1)); done
  run kill -0 "$gc"
  [ "$status" -ne 0 ]
}
