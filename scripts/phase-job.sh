#!/usr/bin/env bash
# Start a long job of a session's own — a suite, a build, a soak — so that it
# runs DETACHED, takes a seat in the machine's heavy-job budget when it is
# heavy, and leaves its exit code in a sentinel file the session can watch.
# THE way a session starts a long job (references/mode-phase-finish.md
# §Stopping before the end): a command a session backgrounds itself holds no
# seat, so a console that counted the machine's heavy jobs never saw it.
#
# Usage:
#   phase-job.sh run [--heavy] --sentinel <file> [--log <file>] -- <command…>
#   phase-job.sh --help | -h
#
#   run         fork ONE detached wrapper (its own process group, stdin from
#               /dev/null, stdout and stderr to the log) and return at once.
#   --heavy     the wrapper first waits for a seat (viewer/server/jobs-cli.ts
#               `acquire`: the machine's token protocol, purpose `session-job`,
#               the wrapper's pid as the holder, a waiting marker while it
#               waits), and releases the seat when the command ends. Without
#               it no seat is taken and node is not needed.
#   --sentinel  REQUIRED. The file the exit code is written to — LAST, after
#               the seat is released, through a temp file and a rename, so the
#               file's existence means the job is over. A sentinel that
#               already exists is refused (exit 2). A job that never got its
#               seat (the wrapper was stopped while waiting) writes a non-zero
#               code too: a watcher never waits for ever.
#   --log       where the command's output goes (default `<sentinel>.log`).
#   --          what follows is the command's argv, run as given.
#
# Prints four lines and exits 0:
#   job <id>
#   pid <the wrapper's pid>
#   sentinel <absolute path>
#   log <absolute path>
# Then: `phase-outcome.sh waiting-external --watch cmd:"test -f <sentinel>"`.
#
# Exit: 0 started · 2 a usage error or an existing sentinel.
# Environment: PE_SLUG, PE_PHASE and PE_RUN_ID (a console's session sets them)
# name the job's plan, phase and run in its token. PE_JOB_BUDGET is a TEST knob:
# it is forwarded to jobs-cli as `--budget`. PE_NODE names node (default `node`).
# If node or jobs-cli.ts cannot be found the job runs WITHOUT a seat, and the
# log says so — a missing helper never stops a session's job.

set -u

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
self="$here/$(basename "${BASH_SOURCE[0]}")"
cli="$here/../viewer/server/jobs-cli.ts"

usage() {
  cat <<'EOF'
usage: phase-job.sh run [--heavy] --sentinel <file> [--log <file>] -- <command...>
       phase-job.sh --help | -h

  run         start the command detached and return at once; prints
              job <id>, pid <wrapper pid>, sentinel <path>, log <path>
  --heavy     wait for a seat in the machine's heavy-job budget first
  --sentinel  required: the file the exit code is written to, last
              (an existing file is refused, exit 2)
  --log       the command's output (default <sentinel>.log)
  --          the command's argv follows
  --help, -h  this text
EOF
}

die() { printf 'phase-job: %s\n' "$1" >&2; usage >&2; exit 2; }

# The wrapper: waits for a seat, runs the command, releases, writes the sentinel.
wrap() {
  id="$1"; heavy="$2"; sentinel="$3"; shift 3
  [ "$1" = "--" ] && shift
  node_bin="${PE_NODE:-node}"
  child=""
  seated=0
  code=1
  finish() {
    trap '' TERM INT HUP
    if [ "$seated" = 1 ]; then "$node_bin" "$cli" release --id "$id" --pid "$$" >/dev/null 2>&1; fi
    printf '%s\n' "$code" > "$sentinel.tmp.$$" && mv -f "$sentinel.tmp.$$" "$sentinel"
    exit "$code"
  }
  # shellcheck disable=SC2329  # called through the trap
  stop() {
    # Once: a second signal never re-enters and never rewrites the sentinel.
    trap '' TERM INT HUP
    code=143
    # The wrapper leads its own process group (setsid / set -m): end the job's whole
    # tree, not only its first process, so no grandchild runs on without a seat.
    [ -n "$child" ] && { kill -TERM -- "-$$" 2>/dev/null || kill "$child" 2>/dev/null; }
    [ -n "$child" ] && wait "$child" 2>/dev/null
    finish
  }
  trap stop TERM INT HUP
  if [ "$heavy" = 1 ]; then
    if [ -f "$cli" ] && command -v "$node_bin" >/dev/null 2>&1; then
      budget=()
      [ -n "${PE_JOB_BUDGET:-}" ] && budget=(--budget "$PE_JOB_BUDGET")
      "$node_bin" "$cli" acquire --id "$id" --pid "$$" --command "$*" ${budget[@]+"${budget[@]}"} >/dev/null &
      child=$!
      wait "$child"; rc=$?
      child=""
      if [ "$rc" -ne 0 ]; then
        printf 'phase-job: no seat was taken (acquire exited %s); the command did not run\n' "$rc"
        code="$rc"
        finish
      fi
      seated=1
    else
      printf 'phase-job: jobs-cli or node not found; running without a seat\n'
    fi
  fi
  "$@" &
  child=$!
  wait "$child"; code=$?
  child=""
  finish
}

case "${1:-}" in
  --help|-h|help) usage; exit 0 ;;
  __wrap) shift; wrap "$@" ;;
  run) shift ;;
  '') die "a verb is required" ;;
  *) die "unknown verb: $1" ;;
esac

heavy=0; sentinel=""; log=""
while [ $# -gt 0 ]; do
  case "$1" in
    --heavy) heavy=1; shift ;;
    --sentinel) [ $# -ge 2 ] || die "--sentinel needs a file"; sentinel="$2"; shift 2 ;;
    --log) [ $# -ge 2 ] || die "--log needs a file"; log="$2"; shift 2 ;;
    --help|-h) usage; exit 0 ;;
    --) shift; break ;;
    *) die "unknown flag: $1" ;;
  esac
done
[ -n "$sentinel" ] || die "--sentinel is required"
[ $# -gt 0 ] || die "no command after --"
[ -e "$sentinel" ] && { printf 'phase-job: the sentinel %s already exists\n' "$sentinel" >&2; exit 2; }
[ -n "$log" ] || log="$sentinel.log"

absolute() {
  mkdir -p "$(dirname "$1")" 2>/dev/null || return 1
  printf '%s/%s' "$(cd "$(dirname "$1")" && pwd)" "$(basename "$1")"
}
sentinel="$(absolute "$sentinel")" || die "cannot make the sentinel's directory"
log="$(absolute "$log")" || die "cannot make the log's directory"

id="job-$(date +%s)-$$-$RANDOM"

# Its own process group: macOS has no setsid(1), perl does it; else job control.
if command -v perl >/dev/null 2>&1; then
  perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' /bin/bash "$self" __wrap "$id" "$heavy" "$sentinel" -- "$@" </dev/null >>"$log" 2>&1 &
elif command -v setsid >/dev/null 2>&1; then
  setsid /bin/bash "$self" __wrap "$id" "$heavy" "$sentinel" -- "$@" </dev/null >>"$log" 2>&1 &
else
  set -m
  /bin/bash "$self" __wrap "$id" "$heavy" "$sentinel" -- "$@" </dev/null >>"$log" 2>&1 &
fi
pid=$!

printf 'job %s\npid %s\nsentinel %s\nlog %s\n' "$id" "$pid" "$sentinel" "$log"
