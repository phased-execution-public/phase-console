#!/usr/bin/env bash
# Cooperative phase locking for phased-execution — the concurrency guard.
#
# A lock is a small file at docs/handoffs/<slug>/.locks/phase-NN.lock recording
# WHO is working a phase and a LEASE (expiry time). It lets a second session
# detect that another session already holds a phase and decide what to do, rather
# than two sessions silently building the same phase on top of each other.
#
# Cross-account / cross-machine: locks live in the project repo (work/docs), so
# pass --git to `git pull` before checking and commit+push the lock after
# claiming; other clones see it on their next pull. This is COOPERATIVE (relies on
# pull-before-claim), not a hard distributed mutex — on a real conflict it asks a
# human to decide.
#
# A lock also records the SCOPE of the phase — the repos it touches, from the
# plan's Repos column. Sessions on disjoint scopes cannot collide, so they may
# run at the same time; `conflicts` is the read-only question "would my scope hit
# any live lock, in ANY plan?". Claiming deliberately does NOT enforce scope: it
# still refuses only the same phase of the same plan, so an old console and an
# old script keep working. The policy lives where the answer can be acted on.
#
# A lock may also name the Claude SESSION that holds it (`session=`): the id the
# session-presence hook reports to Phase Console, which lets the console tell a
# lock whose session has ENDED (debris, released at once) from one whose session
# is live (queue behind it) — instead of waiting out the lease either way.
#
# A lock may also name the BRANCH the session's work rides (`branch=`) and the
# working TREE it edits (`worktree=`). The PAIR is acted on: two claims whose
# scopes intersect are nevertheless disjoint when BOTH name a branch AND a tree
# and both differ (a tree nested inside another is the same ground). A claim
# unqualified in either dimension collides with everything, exactly like an
# unstated scope. See `claim_disjoint` in scripts/scope.sh.
#
# Usage:
#   phase-lock.sh <slug> claim   <N> [--owner ID] [--lease SECS] [--scope CSV] [--session ID] [--branch NAME] [--worktree DIR] [--here] [--git] [--force]
#   phase-lock.sh <slug> release <N> [--owner ID] [--git] [--force]
#   phase-lock.sh <slug> status  <N>
#   phase-lock.sh <slug> list
#   phase-lock.sh <slug> conflicts [N] [--scope CSV] [--branch NAME] [--worktree DIR] [--here] [--owner ID] [--git]
#   phase-lock.sh <slug> mirror  <N> [--owner ID]
#   phase-lock.sh <slug> mirror-file <gate-status.md|gate-delegations.md|landing.md>
#
# `mirror-file` is `mirror`'s contract for the other work-state files the
# console WRITES (steady-console phase 22, N-52): `gate-status.md` (a Gate
# press — with the gate-notes/ folder beside it, where the press's note is kept
# whole, steady-console phase 26), `gate-delegations.md` (a delegation granted
# or revoked) and `landing.md` (a landing record), all under docs/handoffs/<slug>/.
# The same pathspec-only commit of that one file inside the docs root's
# critical section, never pulled and never pushed — so a session never meets
# them untracked and reads them as another session's. Any other path exits 2.
#
# Under an AUTOPILOT the console owns the lock's git mirror (control-tower phase
# 63, #85): it runs `mirror` itself, outside the session's turn, and exports
# PE_LOCK_MIRROR=console to every session it spawns — on which a `--git` passed
# to claim, release or conflicts is skipped with one line on stderr, so the
# session's own lock calls are file-only. `mirror` commits this phase's lock
# path ALONE (a pathspec commit, so a file somebody else staged never rides
# along) inside the docs root's critical section, and it never pulls and never
# pushes: the console publishes nothing, and the next push of the docs root —
# a person's, or a session's own — carries the commit. A hand session keeps
# `--git`, which commits the same way and still pulls and pushes.
#
# The docs root's CRITICAL SECTION is a directory at
# `<git-dir>/pe-root-section` taken with mkdir around every commit and every
# pull this script makes there — short on purpose: a commit or a rebase, never
# the push. PE_ROOT_SECTION_WAIT (seconds, default 30) bounds the wait; a
# section whose writer's pid is gone — or, should the pid have been reused,
# one older than PE_ROOT_SECTION_STALE (default 900) — was left by a writer
# that died and is broken. A writer removes only a section it still owns.
#
# Owner defaults to "$PE_OWNER" or "<user>@<host>". Pass a per-SESSION --owner
# (e.g. "account/conversation-id") so two sessions on the same host are distinct.
# Scope defaults to "$PE_SCOPE", else the plan's Repos cell for the phase.
# Session defaults to "$PE_SESSION_ID" (runner-injected), else
# "$CLAUDE_CODE_SESSION_ID" (Claude Code exports it to its own subprocesses);
# a same-owner refresh that states none keeps the line the lock already has.
# Branch defaults to "$PE_BRANCH" and is kept by a refresh the same way.
#
# Exit: 0 = ok / claimed / refreshed / taken-over / free / released / no conflict;
#       1 = held by another live session, or scope conflicts;  2 = usage error.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "$SCRIPT_DIR/scope.sh"

# The header's Usage and Exit blocks, printed from this file so the text has one
# source (#437: `--help` used to answer with the ${2:?} guard's expansion error).
usage() {
  sed -n -e '/^# Usage:$/,/^#$/s/^# \{0,1\}//p' \
         -e '/^# Exit:/,/usage error\.$/s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
}
case "${1-}:${2-}" in
  -h:*|--help:*|*:-h|*:--help) usage; exit 0 ;;
esac
if [ $# -lt 2 ]; then usage >&2; exit 2; fi
slug="$1"
action="$2"
shift 2

phase=""
case "$action" in
  claim|release|status|mirror)
    if [ $# -eq 0 ]; then
      echo "usage: phase-lock.sh <slug> $action <N> ..." >&2; usage >&2; exit 2
    fi
    phase="$1"; shift
    case "$phase" in ''|*[!0-9]*) echo "phase must be a number, got: $phase" >&2; exit 2 ;; esac
    ;;
  conflicts)
    # The phase is optional here: asking "does this scope collide with anything
    # live?" is a fair question before you know which phase you will take.
    if [ $# -gt 0 ]; then
      case "$1" in [0-9]*) phase="$1"; shift ;; esac
    fi
    ;;
  list) : ;;
  mirror-file)
    # Three files, by name, and nothing else: this verb commits what the console
    # wrote, and a path it was not told about is not the console's to commit.
    if [ $# -eq 0 ]; then
      echo "usage: phase-lock.sh <slug> mirror-file <gate-status.md|gate-delegations.md|landing.md>" >&2; exit 2
    fi
    mfile="$1"; shift
    case "$mfile" in
      gate-status.md|gate-delegations.md|landing.md) ;;
      *) echo "mirror-file commits gate-status.md, gate-delegations.md or landing.md only, got: $mfile" >&2; exit 2 ;;
    esac
    case "$slug" in
      ''|*/*|.*|*..*) echo "mirror-file needs a plan slug, got: $slug" >&2; exit 2 ;;
    esac
    ;;
  *) echo "unknown action: $action (want claim|release|status|list|conflicts|mirror|mirror-file)" >&2; exit 2 ;;
esac
# Handoff files are `phase-08-*.md`, so `08` is what gets copied into a command —
# and to bash it is an invalid octal literal, not the number eight. Normalise
# once, at the door, so the lock path and every arithmetic below agree.
case "$phase" in ''|*[!0-9]*) ;; *) phase=$((10#$phase)) ;; esac

owner="${PE_OWNER:-$(id -un)@$(hostname -s 2>/dev/null || hostname)}"
# The default lease: 2 hours.
#
# 🔴 Raised from 30 minutes, because 30 was shorter than a phase. A lapsed
# lease is silently taken over by anyone — that is the cooperative design and it
# is right — so the number has to be longer than the work it protects, and a
# real phase of a real plan runs for 45 minutes to two hours. The console's own
# sessions never depended on it (the runner refreshes on a timer), which is
# exactly why the wrong number survived: it only ever hurt a session driven by
# hand, which has nothing refreshing anything.
#
# The runner still passes `--lease 5400` explicitly — `RUNNER_LEASE_S`, a
# literal in seconds (90 min: nine times its 10-minute refresh cadence), so
# eight refreshes may be missed before a claim it is actively holding can
# lapse.
lease=7200
scope="${PE_SCOPE:-}"
session="${PE_SESSION_ID:-${CLAUDE_CODE_SESSION_ID:-}}"
# The working tree this session's work rides — `--worktree` / `$PE_WORKTREE`,
# or derived from the cwd by `--here`. ACTED ON since the tree dimension
# joined the carve rule: two claims whose scopes intersect are disjoint only
# when BOTH the branches and the trees differ (`claim_disjoint`), because a
# branch alone says nothing about two sessions editing one shared checkout.
worktree="${PE_WORKTREE:-}"
# The branch this session's work rides — `--branch` / `$PE_BRANCH`.
#
# Acted on TOGETHER with `worktree=`: `conflicts` treats two claims whose
# scopes intersect as disjoint only when both name a branch AND a tree and
# both differ. See `claim_disjoint` in scope.sh for the rule and why it is safe.
branch="${PE_BRANCH:-}"
use_git=0
here=0
force=0
while [ $# -gt 0 ]; do
  case "$1" in
    --owner)   owner="${2:?--owner needs a value}"; shift 2 ;;
    --lease)   lease="${2:?--lease needs seconds}"; shift 2 ;;
    --scope)   scope="${2:?--scope needs a csv}"; shift 2 ;;
    --session) session="${2:?--session needs an id}"; shift 2 ;;
    --worktree) worktree="${2:?--worktree needs a path}"; shift 2 ;;
    --branch)  branch="${2:?--branch needs a branch name}"; shift 2 ;;
    --here)    here=1; shift ;;
    --git)     use_git=1; shift ;;
    --force)   force=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
# `--here`: both qualification dimensions read off the cwd in one flag — the
# branch this checkout stands on and the PHYSICAL path of its toplevel
# (`pwd -P`, so a symlinked spelling cannot fake a tree difference). A detached
# HEAD derives no branch, and neither value overrides one given explicitly.
if [ "$here" = 1 ]; then
  _top="$(git rev-parse --show-toplevel 2>/dev/null || true)"
  if [ -n "$_top" ]; then
    [ -n "$worktree" ] || worktree="$(cd "$_top" 2>/dev/null && pwd -P || printf '%s' "$_top")"
    if [ -z "$branch" ]; then
      _b="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
      if [ -n "$_b" ] && [ "$_b" != "HEAD" ]; then branch="$_b"; fi
    fi
  fi
fi
case "$lease" in
  ''|*[!0-9]*|0) echo "--lease must be a positive number of seconds, got: $lease" >&2; exit 2 ;;
esac
# 🔴 An autopilot session's `--git` was the console's work done in the turn
# (#85): every claim pulled, committed and pushed the docs root — 107 s at the
# median on the hub, 36 of 92 claims outran the CLI's 120 s Bash timeout and
# went to the background unread — while the console already held the grant and
# the lease. So the console mirrors (`mirror`, above) and says so in the child's
# environment; a `--git` here is skipped rather than refused, because SKILL.md
# and every older prompt still print it and a refusal would strand a session on
# a flag it was told to pass. `mirror` itself is the console's verb and is never
# skipped.
if [ "$use_git" = 1 ] && [ "${PE_LOCK_MIRROR:-}" = console ] && [ "$action" != mirror ]; then
  use_git=0
  printf 'phase-lock: --git skipped — under this autopilot the console mirrors the lock to git outside your turn (PE_LOCK_MIRROR=console)\n' >&2
fi
scope="$(scope_normalize "$scope")"
# One line in a key=value file: the id is kept to the characters an id has.
session="$(printf '%s' "$session" | tr -cd 'A-Za-z0-9._-' | cut -c1-128)"
# The same reasoning for the owner, which is the field every reader keys on. It
# was the one value written raw, so a newline in it injected whole lines into the
# middle of the lock — and the two readers resolve duplicate keys in OPPOSITE
# directions (bash `grep -m1` takes the first, the TS parser took the last), so
# the halves of the system disagreed about who held the lock.
owner="$(printf '%s' "$owner" | tr -d '\n\r' | cut -c1-128)"
# Same treatment for the worktree path: one line in a key=value file, and a
# newline in it would inject whole lines the two readers resolve differently.
# Trimmed like the branch, because the tree joined the comparison the carve is
# decided on — a leading space must not read as a different place.
worktree="$(printf '%s' "$worktree" | tr -d '\n\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | cut -c1-256)"
# And for the branch, plus a trim: the TS reader calls `.trim()` on every value,
# so a leading space here would make the two halves compare different strings —
# and this is the one field a comparison DECIDES something on.
branch="$(printf '%s' "$branch" | tr -d '\n\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | cut -c1-256)"
[ -n "$owner" ] || { echo "--owner must not be empty" >&2; exit 2; }

# shellcheck source=/dev/null
. "$SCRIPT_DIR/instance.sh"
DOCS_ROOT="$(pe_docs_root)"
lockdir="$DOCS_ROOT/docs/handoffs/$slug/.locks"
pad=""; [ -n "$phase" ] && pad="$(printf '%02d' "$phase")"
lockfile="$lockdir/phase-$pad.lock"
now="$(date +%s)"

_field()  { grep -m1 "^$1=" "$lockfile" 2>/dev/null | sed "s/^$1=//" || true; }
_fmt()    { [ -z "${1:-}" ] && { printf '?'; return; }; date -r "$1" '+%Y-%m-%d %H:%M' 2>/dev/null || printf '%s' "$1"; }
# The string `owner` takes when nobody states one. It is the SAME for every
# hand-driven session on this machine, which is why `conflicts` may not read it
# as proof of ownership — see the mine/foreign test there.
default_owner="$(id -un)@$(hostname -s 2>/dev/null || hostname)"
_write()  {
  # Last resort before the file is written: `conflicts` has always read the
  # plan's Repos cell when told no --scope; `claim` refused to, so a hand claim
  # (and EVERY console-issued claim — writes.ts passes no --scope at all) wrote
  # `unstated`, which every reader treats as colliding with everything. Asking
  # the same question of the same source makes the pair mean something.
  #
  # LAST, deliberately: an explicit --scope wins, and so does the scope already
  # on a lock this same owner is refreshing. What the holder stated about its own
  # session outranks what the plan states about the phase.
  if [ -z "$scope" ] && [ -n "$phase" ]; then
    scope="$(scope_normalize "$("$SCRIPT_DIR/phase-graph.sh" "$slug" --repos "$phase" 2>/dev/null || true)")"
  fi
  # `worktree=` is the half of the carve rule that names a PLACE, and a place has
  # exactly one physical spelling: on macOS `/tmp/x` and `/private/tmp/x` are one
  # directory, and comparing the two raw strings carved a session away from
  # itself — it read its own live lock as somebody else's tree. `--here` already
  # resolved with `pwd -P`; an explicit `--worktree` (and `$PE_WORKTREE`, which
  # the runner exports from the console's own state, unresolved) did not, so the
  # one dimension a claim is DECIDED on depended on how the caller spelled it.
  if [ -n "$worktree" ] && [ -d "$worktree" ]; then
    worktree="$(cd "$worktree" 2>/dev/null && pwd -P || printf '%s' "$worktree")"
  fi
  mkdir -p "$lockdir"
  local tmp="$lockfile.tmp.$$"
  # `release` on ANOTHER phase of this slug rmdir's `.locks` the moment it takes
  # the last lock away, and that can land between the mkdir above and this
  # redirect — a claim failing because somebody else FINISHED. One retry after
  # re-creating the directory is the whole of that race.
  if ! _lock_body > "$tmp" 2>/dev/null; then
    mkdir -p "$lockdir"
    _lock_body > "$tmp"
  fi
  if [ "${1:-}" = create ]; then
    # Create-if-absent, atomically. `mv` cannot do this — it clobbers — so two
    # claimers racing the `[ -f "$lockfile" ]` test in the claim arm BOTH wrote
    # and BOTH were told "claimed": measured at 40 winners in 20 rounds. `ln`
    # fails when the target exists, which is the only primitive POSIX offers
    # that DECIDES a race rather than joining it. (A hard link, not a symlink:
    # the lock must stay a plain file to every reader.)
    if ln "$tmp" "$lockfile" 2>/dev/null; then rm -f "$tmp"; return 0; fi
    rm -f "$tmp"; return 1
  fi
  mv "$tmp" "$lockfile"
}
# `mv` clobbers, so "I wrote it" is not "I hold it": two force-claims (or two
# takeovers of one lapsed lease) landing together leave exactly ONE owner in the
# file and both callers believing they won. Read it back and believe the file —
# the only claim a caller may act on is the one the lock actually carries.
_confirm_held() {  # _confirm_held <verb>
  local got; got="$(_field owner)"
  [ "$got" = "$owner" ] && return 0
  printf 'phase %s: %s lost to %s — that session holds the lock now.\n' "$phase" "$1" "$got" >&2
  return 1
}
_lock_body() {
  {
    printf 'slug=%s\n'        "$slug"
    printf 'phase=%s\n'       "$phase"
    printf 'owner=%s\n'       "$owner"
    printf 'host=%s\n'        "$(hostname -s 2>/dev/null || hostname)"
    printf 'claimed_at=%s\n'  "$now"
    printf 'lease_until=%s\n' "$((now + lease))"
    # Only when stated. An absent scope reads as "unknown" — which every reader
    # treats as colliding — and that is the right meaning for a lock written by
    # an older copy of this script.
    [ -n "$scope" ] && printf 'scope=%s\n' "$scope"
    # Only when known. Absent means the console falls back to lease rules.
    [ -n "$session" ] && printf 'session=%s\n' "$session"
    # The session's own linked worktree, when it has one.
    #
    # 🔴 It does NOT narrow the claim, and reading it as though it did is the
    # mistake this comment exists to prevent. A worktree lane holds a second
    # checkout of the SAME repository: the object database, the refs and the
    # branch are shared, so two lanes in two worktrees still contend for the
    # branch they both commit to, and `git worktree add` on a repo somebody
    # else is mid-`rebase` in is still a bad afternoon. The scope stays the
    # REPO, exactly as it would without a worktree, and every reader
    # (`conflicts`, the console's scheduler) goes on serialising on it.
    #
    # What the line is for is the OUTSIDE observer: `phase-lock.sh list` and
    # the console's Pulse can say where a session is actually working, so
    # somebody looking at a busy repo with a clean `git status` knows to look
    # in the linked worktree rather than concluding the lock is stale.
    [ -n "$worktree" ] && printf 'worktree=%s\n' "$worktree"
    # The branch this session's work rides — and, unlike the line above, one
    # that CHANGES an answer: `conflicts` reads it and lets two claims on one
    # repo through when both name a branch and the two differ. Only when
    # stated, and for the usual reason: a lock written by an older copy of this
    # script, or by a session that never said, must go on colliding with
    # everything rather than silently qualifying as disjoint.
    [ -n "$branch" ] && printf 'branch=%s\n' "$branch"
    # Which drive took this lock (5.1.0) — the trace the console put in this
    # session's environment when it spawned it.
    #
    # It narrows nothing and is read by nobody who decides anything: like
    # `worktree=`, it is for the OUTSIDE observer. A stale lock whose owner is
    # the machine default used to be a dead end — now it names the run whose
    # journal explains it, and `grep <trace>` over the console log finds the
    # drive that took it. `span=` rides WITH `trace=`, never without: a span id
    # alone points into a trace nobody named.
    if [ -n "${PE_TRACE_ID:-}" ]; then
      printf 'trace=%s\n' "$PE_TRACE_ID"
      [ -n "${PE_SPAN_ID:-}" ] && printf 'span=%s\n' "$PE_SPAN_ID"
    fi
    # The pid of the process that took the lock. A lock could already say WHO,
    # WHERE and WHICH SESSION; the one thing it could never say is whether the
    # process holding it is still alive — which is exactly the fact a reader
    # wants when the owner is the machine default and no session id was ever
    # known (see `conflicts`). Recorded here, acted on by the console later.
    #
    # It is also the one field that always prints, which is load-bearing: every
    # line above is conditional, so with no scope, session, tree or branch the
    # group's exit status was the last failing `[ -n … ]` test, and this function
    # is called in a position where `set -e` reads that as a write failure.
    printf 'pid=%s\n' "$$"
  }
}
# Refresh the docs clone, and REPORT. Two things used to be wrong with the
# one-liner this replaces: it swallowed git's exit code (`|| true`), so
# `_git_sync`'s retry loop pulled between attempts without ever learning that
# the pull itself had failed and kept retrying a push that could not land; and a
# `pull --rebase` that stops on a conflict leaves the repo MID-REBASE — detached
# HEAD, a half-applied lock commit, `git status` full of conflict markers — for
# whatever session next touches the docs repo, which in this system is every
# session on the machine. A conflicted rebase is not a transient failure and
# must not be left in place: abort it (best effort) so the tree is exactly as it
# was, and hand the real code back to the caller.
# The docs root's critical section (control-tower phase 63, #88). Every phase
# of every plan commits its handoff and its lock into ONE root index, and the
# scheduler rightly admits lanes on disjoint scopes side by side — so the root
# is carved here, for the length of a commit or a rebase, and never for the
# length of a phase (the per-slug token `docs/handoffs/<slug>` declares the
# writes; this section orders them). mkdir is the one atomic test-and-set bash
# 3.2 has on every filesystem this runs on.
_root_wait="${PE_ROOT_SECTION_WAIT:-30}"
_root_stale="${PE_ROOT_SECTION_STALE:-900}"
case "$_root_wait" in ''|*[!0-9]*) _root_wait=30 ;; esac
case "$_root_stale" in ''|*[!0-9]*) _root_stale=900 ;; esac
_root_dir=""
_root_held=0
_root_token=""
_root_enter() {
  local gitdir waited=0 at pid broke=0
  gitdir="$(git -C "$DOCS_ROOT" rev-parse --git-dir 2>/dev/null || true)"
  # No repository, nothing shared to order.
  [ -n "$gitdir" ] || return 0
  case "$gitdir" in /*) ;; *) gitdir="$DOCS_ROOT/$gitdir" ;; esac
  _root_dir="$gitdir/pe-root-section"
  while ! mkdir "$_root_dir" 2>/dev/null; do
    at="$(cat "$_root_dir/at" 2>/dev/null || true)"
    case "$at" in ''|*[!0-9]*) at=0 ;; esac
    pid="$(cat "$_root_dir/pid" 2>/dev/null || true)"
    case "$pid" in ''|*[!0-9]*) pid=0 ;; esac
    # A writer that died inside its section leaves the directory behind, and
    # waiting on it would stop every writer on the machine for good. Every
    # writer is a process on THIS machine (the section lives in a local git
    # dir), so a gone pid is proof; the age bound is only for a pid the system
    # has since reused, and it is long because a live writer's commit through a
    # repository's hooks can take minutes — breaking THAT is worse than waiting.
    if { [ "$pid" -gt 0 ] && ! kill -0 "$pid" 2>/dev/null; } \
       || { [ "$at" -gt 0 ] && [ $(( $(date +%s) - at )) -ge "$_root_stale" ]; }; then
      rm -rf "$_root_dir" 2>/dev/null || true
      printf 'phase-lock: broke a stale docs-root critical section (held since %s)\n' "$(_fmt "$at")" >&2
      continue
    fi
    if [ "$waited" -ge "$_root_wait" ]; then
      # Still unstamped after the whole wait: its writer died between its
      # mkdir and its stamp. Broken once, never twice.
      if [ "$at" = 0 ] && [ "$broke" = 0 ]; then
        broke=1; rm -rf "$_root_dir" 2>/dev/null || true; continue
      fi
      return 1
    fi
    sleep 1; waited=$((waited + 1))
  done
  _root_token="$$.$(date +%s).${RANDOM:-0}"
  date +%s > "$_root_dir/at" 2>/dev/null || true
  printf '%s\n' "$$" > "$_root_dir/pid" 2>/dev/null || true
  printf '%s\n' "$_root_token" > "$_root_dir/token" 2>/dev/null || true
  printf '%s\n' "$owner" > "$_root_dir/owner" 2>/dev/null || true
  _root_held=1
  return 0
}
_root_leave() {
  [ "$_root_held" = 1 ] || return 0
  # Only a section this process still OWNS: one broken and re-taken by another
  # writer while this one ran is that writer's, and removing it would let a
  # third writer in beside it.
  if [ "$(cat "$_root_dir/token" 2>/dev/null || true)" = "$_root_token" ]; then
    rm -rf "$_root_dir" 2>/dev/null || true
  fi
  _root_held=0
}
# A section this process holds never outlives it, whatever path `exit` took.
trap '_root_leave' EXIT
_git_pull() {
  [ "$use_git" = 1 ] || return 0
  local code gitdir was_rebasing=0
  # The rebase is the root's MERGE: inside the section, or two writers rebase
  # one index at once.
  if ! _root_enter; then
    printf 'phase-lock: the docs root'"'"'s critical section stayed held for %ss — pull skipped\n' "$_root_wait" >&2
    return 1
  fi
  # Was a rebase ALREADY in progress before we touched anything? This is a docs
  # repo every session on the machine shares, and a pull that fails because
  # somebody else holds `index.lock` while they are mid-rebase must not abort
  # THEIR rebase. Only a rebase this call started is this call's to clean up.
  gitdir="$(git -C "$DOCS_ROOT" rev-parse --git-dir 2>/dev/null || true)"
  case "$gitdir" in /*) ;; ?*) gitdir="$DOCS_ROOT/$gitdir" ;; esac
  if [ -n "$gitdir" ] && { [ -d "$gitdir/rebase-merge" ] || [ -d "$gitdir/rebase-apply" ]; }; then
    was_rebasing=1
  fi
  git -C "$DOCS_ROOT" pull --rebase --autostash >/dev/null 2>&1
  code=$?
  if [ "$code" -ne 0 ] && [ "$was_rebasing" = 0 ]; then
    git -C "$DOCS_ROOT" rebase --abort >/dev/null 2>&1 || true
  fi
  _root_leave
  return "$code"
}
# Commit this phase's lock path ALONE. `git commit` with no pathspec — what
# this script ran until phase 63 — commits the whole index, so a file another
# session had staged in the shared docs root rode along under a `phase-lock:`
# subject. `--only` takes the lock path's working-tree state and leaves every
# other staged path exactly as it was. Runs inside the critical section.
_commit_lock() {  # _commit_lock <verb> <who>
  local rel="docs/handoffs/$slug/.locks/phase-$pad.lock"
  ( cd "$DOCS_ROOT" || exit 1
    # Nothing to record — already committed (a retry after a rejected push), or
    # a lock that was claimed and released without ever reaching git.
    [ -z "$(git status --porcelain -- "$rel" 2>/dev/null)" ] && exit 0
    # A failed add is a FAILURE — somebody else's index.lock — never "nothing
    # staged": read that way, the caller pushed nothing and reported success.
    git add -A -- "$rel" >/dev/null 2>&1 || exit 1
    git diff --cached --quiet -- "$rel" && exit 0
    git commit -q -m "phase-lock: $1 phase $phase ($slug) by $2" --only -- "$rel" >/dev/null 2>&1 )
}
# Two sessions finishing phases at the same moment write the same handoff folder
# from different clones, and git says so: a held index.lock, or a push rejected
# because the other one landed first. Both clear by themselves — so rebase onto
# what landed and try again rather than losing the lock commit. Never fatal: a
# lock that failed to publish is a cooperative miss, not a reason to abort the
# claim the caller already has on disk.
_git_retries="${PE_GIT_RETRIES:-3}"
_git_retry_delay="${PE_GIT_RETRY_DELAY:-2}"
# The read-side refresh. Never fatal — a clone that could not be refreshed is a
# stale read, not a reason to refuse a claim the caller has every right to make,
# and `set -e` is on so a bare `_git_pull` would now abort the script. Never
# SILENT either, which is the only thing `|| true` ever bought: a session that
# claims off a stale view is exactly the session that needs to know it did.
_git_refresh() {
  _git_pull && return 0
  printf 'phase-lock: could not refresh %s (%s) — reading the local copy\n' "$DOCS_ROOT" "$action" >&2
  return 0
}
# Out of retries: the lock commit is on this clone and can never be published.
#
# Leaving it there is what turned a missed push into a permanent injury. Every
# later `_git_refresh` rebases that commit onto the upstream, conflicts on the
# same lock path, aborts — so the clone can never pull ANYTHING again, and its
# `conflicts` answers for the rest of its life from a view frozen at the moment
# it lost one race. The docs index is the one tree every session on the machine
# touches, so one session's dead clone is every session's stale answer (G-IDX).
#
# So take our own commit off (`--mixed`, which keeps the files), and then ask
# the upstream the question the push was never able to: who holds this lock
# THERE? Two different facts, two different answers:
#
#   • somebody else holds it → this claim is not merely unpublished, it is
#     WRONG. Drop the local file and refuse, because reporting "claimed" here is
#     the same lie the silent `return 0` used to tell.
#   • nobody does (or it is ours) → the claim is true and simply local-only,
#     which is exactly what UNPUBLISHED has always meant. Keep it, say so in a
#     word a caller can grep for, on stdout (where the verb reports) AND on
#     stderr (where a supervisor looks).
#
# Either way the commit comes off, so the clone can pull again.
_resolve_unpublishable() {  # _resolve_unpublishable <verb>
  local verb="$1" rel up_owner ahead
  rel="docs/handoffs/$slug/.locks/phase-$pad.lock"
  ahead="$( cd "$DOCS_ROOT" && git rev-list --count '@{upstream}..HEAD' 2>/dev/null || printf 0 )"
  if [ "${ahead:-0}" -gt 0 ]; then
    ( cd "$DOCS_ROOT" && git reset --mixed HEAD~1 >/dev/null 2>&1 ) || true
  fi
  # Fetch first: the rebase retries may have left the remote-tracking ref behind
  # the upstream we were losing to.
  ( cd "$DOCS_ROOT" && git fetch -q >/dev/null 2>&1 ) || true
  up_owner="$( cd "$DOCS_ROOT" \
      && git show "@{upstream}:$rel" 2>/dev/null | grep -m1 '^owner=' | sed 's/^owner=//' || true )"
  case "$verb" in
    claim|refresh|takeover|force)
      if [ -n "$up_owner" ] && [ "$up_owner" != "$owner" ]; then
        rm -f "$lockfile"
        printf 'phase %s: the %s could not be published and the upstream lock is held by %s — NOT claimed.\n' \
          "$phase" "$verb" "$up_owner" >&2
        printf '  → pull, then take a ready phase with a disjoint scope, or --force once that session is gone.\n' >&2
        exit 1
      fi
      ;;
  esac
  printf 'UNPUBLISHED: phase %s lock is on disk but its commit could not be pushed after %s attempts — other clones will not see it until docs/handoffs/%s/.locks is pushed\n' \
    "$phase" "$_git_retries" "$slug"
  printf 'phase-lock: UNPUBLISHED — %s phase %s (%s): the lock is local-only after %s attempts\n' \
    "$verb" "$phase" "$slug" "$_git_retries" >&2
}
_git_sync() {  # _git_sync <verb>
  [ "$use_git" = 1 ] || return 0
  local attempt=1 committed
  while :; do
    # Commit only when something is staged: after a rejected push the commit is
    # already made, and re-running it would fail with "nothing to commit" and
    # break the chain before the retry ever reached the push — which is the
    # whole point of retrying. The commit is inside the root's critical
    # section and the push is not: the section orders writers of one index,
    # and a push writes no index — holding it across the network is what
    # would make it long.
    committed=0
    if _root_enter; then
      _commit_lock "$1" "$owner" && committed=1
      _root_leave
    fi
    if [ "$committed" = 1 ] && ( cd "$DOCS_ROOT" && git push >/dev/null 2>&1 ); then
      return 0
    fi
    attempt=$((attempt + 1))
    if [ "$attempt" -gt "$_git_retries" ]; then
      _resolve_unpublishable "$1"
      return 0
    fi
    printf 'phase-lock: git sync retry %s/%s (%s)\n' "$attempt" "$_git_retries" "$1" >&2
    # A pull that itself failed is worth naming: it is the usual reason the next
    # push fails too, and `_git_pull` has already aborted any rebase it left.
    _git_refresh
    [ "$_git_retry_delay" = 0 ] || sleep "$_git_retry_delay"
  done
}

case "$action" in
  claim)
    _git_refresh
    if [ -f "$lockfile" ]; then
      cur_owner="$(_field owner)"; cur_lease="$(_field lease_until)"
      if [ "$cur_owner" = "$owner" ]; then
        # A refresh that names no session keeps the one the lock carries — the
        # runner's keepalive and a hand re-claim must not strip the line the
        # session's own claim wrote. The SAME is true of the scope, and it was
        # missing: _write only emits `scope=` when it has one, so a plain
        # re-claim rewrote the file without it and the lock started colliding
        # with every scope in every plan. The console's own Claim-lock action
        # passes no --scope at all, so this was its every write; the runner
        # carried a workaround (always pass --scope) whose comment said the fix
        # belonged here.
        [ -n "$session" ] || session="$(_field session)"
        [ -n "$scope" ]   || scope="$(_field scope)"
        [ -n "$worktree" ] || worktree="$(_field worktree)"
        # The keepalive MUST preserve this one. A refresh that dropped `branch=`
        # would silently re-qualify a lane's lock as unqualified — and an
        # unqualified lock collides with everything, so the carve-out this field
        # exists for would evaporate one third of a lease into the run.
        [ -n "$branch" ] || branch="$(_field branch)"
        _write; _confirm_held refresh || exit 1; _git_sync refresh
        printf 'phase %s: lock refreshed for %s (lease %ss)\n' "$phase" "$owner" "$lease"; exit 0
      fi
      if [ -n "$cur_lease" ] && [ "$now" -ge "$cur_lease" ]; then
        _write; _confirm_held takeover || exit 1; _git_sync takeover
        printf 'phase %s: takeover — previous lease (held by %s) had expired\n' "$phase" "$cur_owner"; exit 0
      fi
      if [ "$force" = 1 ]; then
        _write; _confirm_held force || exit 1; _git_sync force
        printf 'phase %s: force-claimed from %s\n' "$phase" "$cur_owner"; exit 0
      fi
      printf 'phase %s is being worked by %s (lease until %s).\n' "$phase" "$cur_owner" "$(_fmt "$cur_lease")" >&2
      printf '  → stop that session, re-run with --force to take over, or start another ready phase.\n' >&2
      exit 1
    fi
    # The free-phase branch, and the one that has to DECIDE a race: the test
    # above and this write are two steps, and two sessions boarded inside that
    # gap were both told "claimed". `_write create` links the file into place and
    # fails if anything is already there, so losing here means somebody landed in
    # between — and they get the same answer the test above would have given.
    if _write create; then
      _git_sync claim
      printf 'phase %s: claimed by %s (lease %ss)\n' "$phase" "$owner" "$lease"; exit 0
    fi
    cur_owner="$(_field owner)"; cur_lease="$(_field lease_until)"
    if [ "$cur_owner" = "$owner" ]; then
      # Lost the race to OURSELVES — a second claim by the same owner is the
      # refresh it would have been had it arrived a millisecond later.
      _write; _confirm_held refresh || exit 1; _git_sync refresh
      printf 'phase %s: lock refreshed for %s (lease %ss)\n' "$phase" "$owner" "$lease"; exit 0
    fi
    printf 'phase %s is being worked by %s (lease until %s).\n' "$phase" "$cur_owner" "$(_fmt "$cur_lease")" >&2
    printf '  → stop that session, re-run with --force to take over, or start another ready phase.\n' >&2
    exit 1
    ;;
  release)
    _git_refresh
    if [ ! -f "$lockfile" ]; then printf 'phase %s: already free\n' "$phase"; exit 0; fi
    cur_owner="$(_field owner)"
    if [ "$cur_owner" = "$owner" ] || [ "$force" = 1 ]; then
      rm -f "$lockfile"
      # Releasing the LAST lock of a slug that has no handoffs must not leave
      # an empty husk under docs/handoffs/ — a folder with no files and an
      # empty .locks/ reads as an orphan that exists for no reason (the
      # viewer's store test rightly objects; one such husk was found live).
      # Best-effort only: rmdir refuses non-empty directories, which is
      # exactly the guard wanted here.
      rmdir "$lockdir" 2>/dev/null || true
      rmdir "$DOCS_ROOT/docs/handoffs/$slug" 2>/dev/null || true
      _git_sync release
      printf 'phase %s: released\n' "$phase"; exit 0
    fi
    printf 'phase %s: held by %s, not %s — use --force to override\n' "$phase" "$cur_owner" "$owner" >&2
    exit 1
    ;;
  mirror)
    # The console's verb (control-tower phase 63, #85): record where this
    # phase's lock stands NOW — claimed (the file) or released (no file) — as
    # one commit of that path alone, outside any session's turn. It decides
    # nothing about who holds the phase and never refuses; it never pulls and
    # never pushes (the console publishes nothing — `never-push.test.ts`), so
    # the next push of the docs root carries it. Never fatal: a mirror that
    # could not land says UNMIRRORED and leaves the lock on disk, where every
    # session on this machine reads it anyway.
    if ! git -C "$DOCS_ROOT" rev-parse --git-dir >/dev/null 2>&1; then
      printf 'phase %s: nothing to mirror — %s is not a git repository\n' "$phase" "$DOCS_ROOT"; exit 0
    fi
    rel="docs/handoffs/$slug/.locks/phase-$pad.lock"
    if [ -z "$(git -C "$DOCS_ROOT" status --porcelain -- "$rel" 2>/dev/null)" ]; then
      printf 'phase %s: nothing to mirror\n' "$phase"; exit 0
    fi
    if [ -f "$lockfile" ]; then mverb=claim; who="$(_field owner)"; else mverb=release; who="$owner"; fi
    [ -n "$who" ] || who="$owner"
    if ! _root_enter; then
      printf 'UNMIRRORED: phase %s — the docs root'"'"'s critical section stayed held for %ss; the lock is on disk and the next mirror commits it\n' "$phase" "$_root_wait"
      exit 0
    fi
    if _commit_lock "$mverb" "$who"; then
      _root_leave
      printf 'phase %s: mirrored (%s) at %s\n' "$phase" "$mverb" "$(git -C "$DOCS_ROOT" rev-parse --short HEAD 2>/dev/null || printf '?')"
      exit 0
    fi
    _root_leave
    printf 'UNMIRRORED: phase %s — the commit failed; the lock is on disk and the next mirror commits it\n' "$phase"
    exit 0
    ;;
  mirror-file)
    # The console's verb for the work-state files it WRITES (N-52): `mirror`'s
    # contract for one more path. Never fatal past the door — a commit that
    # could not land says UNMIRRORED and leaves the file on disk.
    if ! git -C "$DOCS_ROOT" rev-parse --git-dir >/dev/null 2>&1; then
      printf '%s: nothing to mirror — %s is not a git repository\n' "$mfile" "$DOCS_ROOT"; exit 0
    fi
    rel="docs/handoffs/$slug/$mfile"
    # A gate press's note is kept whole beside its row (gate-notes/phase-NN.md):
    # the two ride one commit, so no session meets a row naming a note it lacks.
    notes=""
    if [ "$mfile" = gate-status.md ] && [ -n "$(git -C "$DOCS_ROOT" status --porcelain -- "docs/handoffs/$slug/gate-notes" 2>/dev/null)" ]; then
      notes="docs/handoffs/$slug/gate-notes"
    fi
    if [ -z "$(git -C "$DOCS_ROOT" status --porcelain -- "$rel" 2>/dev/null)" ] && [ -z "$notes" ]; then
      printf '%s: nothing to mirror\n' "$rel"; exit 0
    fi
    if ! _root_enter; then
      printf 'UNMIRRORED: %s — the docs root'"'"'s critical section stayed held for %ss; the file is on disk and the next mirror commits it\n' "$rel" "$_root_wait"
      exit 0
    fi
    # The file ALONE (`--only`): a path somebody else staged stays staged.
    if ( cd "$DOCS_ROOT" || exit 1
         # shellcheck disable=SC2086 # $notes is one path, or none
         git add -A -- "$rel" $notes >/dev/null 2>&1 || exit 1
         # shellcheck disable=SC2086
         git diff --cached --quiet -- "$rel" $notes && exit 0
         # shellcheck disable=SC2086
         git commit -q -m "phase-console: $mfile ($slug), written by the console" --only -- "$rel" $notes >/dev/null 2>&1 ); then
      _root_leave
      printf '%s: mirrored at %s\n' "$rel" "$(git -C "$DOCS_ROOT" rev-parse --short HEAD 2>/dev/null || printf '?')"
      exit 0
    fi
    _root_leave
    printf 'UNMIRRORED: %s — the commit failed; the file is on disk and the next mirror commits it\n' "$rel"
    exit 0
    ;;
  status)
    if [ ! -f "$lockfile" ]; then printf 'phase %s: free\n' "$phase"; exit 0; fi
    cur_owner="$(_field owner)"; cur_lease="$(_field lease_until)"; cur_at="$(_field claimed_at)"
    cur_scope="$(_field scope)"; cur_session="$(_field session)"; cur_wt="$(_field worktree)"
    cur_branch="$(_field branch)"
    exp=""; [ -n "$cur_lease" ] && [ "$now" -ge "$cur_lease" ] && exp=" (EXPIRED — free to take over)"
    sc=""; [ -n "$cur_scope" ] && sc=" [scope: $cur_scope]"
    se=""; [ -n "$cur_session" ] && se=" [session: $cur_session]"
    # Where the work is actually happening. The scope above is still the repo —
    # a linked worktree shares its refs, so it narrows nothing.
    wt=""; [ -n "$cur_wt" ] && wt=" [worktree: $cur_wt]"
    # The branch, on the other hand, DOES narrow: a reader deciding whether to
    # wait needs to see whether this claim is qualified at all.
    br=""; [ -n "$cur_branch" ] && br=" [branch: $cur_branch]"
    printf 'phase %s: held by %s since %s, lease until %s%s%s%s%s%s\n' \
      "$phase" "$cur_owner" "$(_fmt "$cur_at")" "$(_fmt "$cur_lease")" "$exp" "$sc" "$se" "$wt" "$br"
    exit 0
    ;;
  list)
    if [ ! -d "$lockdir" ]; then printf 'no active locks for %s\n' "$slug"; exit 0; fi
    found=0
    for f in "$lockdir"/phase-*.lock; do
      [ -e "$f" ] || continue
      found=1
      o="$(grep -m1 '^owner=' "$f" | sed 's/^owner=//')"
      l="$(grep -m1 '^lease_until=' "$f" | sed 's/^lease_until=//')"
      p="$(grep -m1 '^phase=' "$f" | sed 's/^phase=//')"
      s="$(grep -m1 '^scope=' "$f" | sed 's/^scope=//' || true)"
      se="$(grep -m1 '^session=' "$f" | sed 's/^session=//' || true)"
      wt="$(grep -m1 '^worktree=' "$f" | sed 's/^worktree=//' || true)"
      br="$(grep -m1 '^branch=' "$f" | sed 's/^branch=//' || true)"
      wt="$(grep -m1 '^worktree=' "$f" | sed 's/^worktree=//' || true)"
      exp=""; [ -n "$l" ] && [ "$now" -ge "$l" ] && exp=" (expired)"
      sc=""; [ -n "$s" ] && sc=" [scope: $s]"
      [ -n "$se" ] && sc="$sc [session: $se]"
      [ -n "$wt" ] && sc="$sc [worktree: $wt]"
      [ -n "$br" ] && sc="$sc [branch: $br]"
      printf 'phase %s: %s until %s%s%s\n' "$p" "$o" "$(_fmt "$l")" "$exp" "$sc"
    done
    [ "$found" = 0 ] && printf 'no active locks for %s\n' "$slug"
    exit 0
    ;;
  conflicts)
    # Read-only, and deliberately across ALL plans: the thing that makes two
    # sessions unsafe is a shared working tree, and working trees do not know
    # which plan asked for them.
    _git_refresh
    if [ -z "$scope" ] && [ -n "$phase" ]; then
      scope="$("$SCRIPT_DIR/phase-graph.sh" "$slug" --repos "$phase" 2>/dev/null || true)"
      scope="$(scope_normalize "$scope")"
    fi
    if [ -z "$scope" ]; then
      printf 'usage: phase-lock.sh %s conflicts [N] --scope "<csv>"\n' "$slug" >&2
      printf '  (no --scope, no $PE_SCOPE, and no phase to read the plan Repos cell from)\n' >&2
      exit 2
    fi
    hits=0
    for f in "$DOCS_ROOT"/docs/handoffs/*/.locks/phase-*.lock; do
      [ -e "$f" ] || continue
      o="$(grep -m1 '^owner=' "$f" | sed 's/^owner=//' || true)"
      l="$(grep -m1 '^lease_until=' "$f" | sed 's/^lease_until=//' || true)"
      p="$(grep -m1 '^phase=' "$f" | sed 's/^phase=//' || true)"
      s="$(grep -m1 '^slug=' "$f" | sed 's/^slug=//' || true)"
      sc="$(grep -m1 '^scope=' "$f" | sed 's/^scope=//' || true)"
      se="$(grep -m1 '^session=' "$f" | sed 's/^session=//' || true)"
      br="$(grep -m1 '^branch=' "$f" | sed 's/^branch=//' || true)"
      wt="$(grep -m1 '^worktree=' "$f" | sed 's/^worktree=//' || true)"
      # The lock's own recorded tree, resolved the way the caller's is. The
      # claim side canonicalises from now on, but this comparison runs against a
      # file SOMEBODY ELSE wrote — every lock written before that, and every one
      # written by something that is not this script. `/tmp/x` and
      # `/private/tmp/x` are one directory on macOS, and comparing the two raw
      # strings carved two sessions apart into one working tree: the one
      # dimension a claim is decided on, decided by a spelling.
      if [ -n "$wt" ] && [ -d "$wt" ]; then
        wt="$(cd "$wt" 2>/dev/null && pwd -P || printf '%s' "$wt")"
      fi
      [ -n "$l" ] && [ "$now" -ge "$l" ] && continue      # expired: free to take
      # Ours only when we can PROVE it, which owner alone cannot do. `owner`
      # defaults to `<user>@<host>` — the SAME string for every hand-driven
      # session on one machine — so skipping on owner equality made this scan
      # blind to every other local session. It really happened: a live lock on
      # `scope=phased-execution` held by another session was reported as "no
      # scope conflicts — safe to start", and a shared working tree is the one
      # thing this command exists to refuse.
      #
      # `session=` is the identity, so it decides whenever the LOCK carries one.
      # A lock naming a session that is not ours is not ours, whatever the owner
      # says — and with no session id of our own we cannot claim it either. Only
      # a lock with NO session recorded falls back to owner, which is then all
      # there is to go on, and which keeps one session's OTHER phases (a batch)
      # from crying wolf against themselves.
      #
      # And the fallback itself is only evidence when the owner is a name the
      # CALLER chose. `<user>@<host>` is what every hand-driven session on this
      # machine gets when it states none, so two of them read each other as
      # "mine" and each was told "safe to start" over the other's live lock. A
      # session-less lock carrying the machine default is therefore FOREIGN: we
      # cannot prove it is ours, so it is not. (`pid=` is written for the day a
      # reader may prove it; nothing acts on it yet.)
      mine=0
      if [ -n "$se" ]; then
        if [ -n "$session" ] && [ "$se" = "$session" ]; then mine=1; fi
      elif [ "$o" = "$owner" ] && [ "$o" != "$default_owner" ]; then
        mine=1
      fi
      [ "$mine" = 1 ] && continue
      # A closed plan has no live sessions by definition, so a lock it left behind is
      # debris — and because this scan crosses every plan, that debris would otherwise
      # block work on unrelated plans until its lease happened to lapse.
      [ -n "$s" ] && bash "$SCRIPT_DIR/phase-graph.sh" "$s" --closed >/dev/null 2>&1 && continue
      scope_intersects "$scope" "$sc" || continue
      # Branch+tree qualification, applied AFTER the scope test and only ever
      # as a narrowing of it: two claims on one repository are nevertheless
      # disjoint when BOTH name a branch AND a working tree and both differ
      # (`claim_disjoint`). Either side unqualified in either dimension ⇒ the
      # collision stands — which keeps every lock written before these fields
      # existed exactly as safe as it was, and retires the false carve a
      # branch alone bought two sessions sharing one checkout.
      #
      # One case the qualification may NOT carve, and the scheduler already knew
      # it as `sameUnitOfWork`: two claims on ONE phase of ONE plan. However they
      # are qualified they write the same handoff, take the same lock and make
      # the same commit, so a different branch in a different tree does not make
      # them different work — it makes them the same work done twice. Without
      # this, bash answered "disjoint" exactly where the console answered
      # "collides", and the two halves of one guard disagreed about the single
      # case the guard exists for.
      _same_unit=0
      if [ -n "$phase" ] && [ "$s" = "$slug" ] && [ "$p" = "$phase" ]; then _same_unit=1; fi
      if [ "$_same_unit" = 0 ] && claim_disjoint "$branch" "$worktree" "$br" "$wt"; then continue; fi
      hits=$((hits + 1))
      overlap="$(scope_overlap "$scope" "$sc")"
      [ -n "$sc" ] || sc="unstated"
      [ -n "$overlap" ] || overlap="unstated"
      # `status` and `list` already render the session, and this is the one output
      # a person reads while deciding whether to stop. Since a conflict can now
      # be against our own OWNER, the id is what says which window to look at.
      _se=""; [ -n "$se" ] && _se=" [session: $se]"
      # And the branch, because "why is this a conflict when we are on different
      # branches" is the first question a qualified caller asks: an unqualified
      # holder shows `branch: unstated`, which is the answer.
      _br=" [branch: ${br:-unstated}] [worktree: ${wt:-unstated}]"
      printf 'CONFLICT %s phase %s — held by %s%s until %s [scope: %s]%s overlaps: %s\n' \
        "${s:-?}" "${p:-?}" "${o:-?}" "$_se" "$(_fmt "$l")" "$sc" "$_br" "$overlap"
    done
    # A RUN's hold on a shared tree (control-tower phase 40, #41). A lock is per
    # PHASE; the branch a run checked a shared repository onto is per RUN and
    # outlives every lock it takes. The scheduler reads these very records
    # (`viewer/server/runner/tree-state.ts`), so a hand session and the autopilot
    # get one answer: a repository of this scope standing on the branch another
    # open run holds is a conflict until that run settles or the tree leaves the
    # branch — and a claim in a tree of its own is not touched by it.
    held=0
    _wt_p="$worktree"
    if [ -n "$_wt_p" ] && [ -d "$_wt_p" ]; then _wt_p="$(cd "$_wt_p" 2>/dev/null && pwd -P || printf '%s' "$_wt_p")"; fi
    for f in "$(pe_state_home)"/trees/*.hold; do
      [ -e "$f" ] || continue
      hr="$(grep -m1 '^run=' "$f" | sed 's/^run=//' || true)"
      hs="$(grep -m1 '^slug=' "$f" | sed 's/^slug=//' || true)"
      ho="$(grep -m1 '^owner=' "$f" | sed 's/^owner=//' || true)"
      hrepo="$(grep -m1 '^repo=' "$f" | sed 's/^repo=//' || true)"
      hrel="$(grep -m1 '^rel=' "$f" | sed 's/^rel=//' || true)"
      hb="$(grep -m1 '^branch=' "$f" | sed 's/^branch=//' || true)"
      hrf="$(grep -m1 '^run_file=' "$f" | sed 's/^run_file=//' || true)"
      [ -n "$hr" ] && [ -n "$hrepo" ] && [ -n "$hb" ] || continue
      hold_lapsed "$hrf" && continue
      # The caller's own run: every session of it carries the run's owner.
      [ -n "$ho" ] && [ "$ho" = "$owner" ] && continue
      [ -d "$hrepo" ] || continue
      _cur="$(git -C "$hrepo" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
      [ "$_cur" = "$hb" ] || continue
      hold_in_scope "$DOCS_ROOT" "$scope" "$hrepo" || continue
      claim_disjoint_hold "$hb" "$hrepo" "$branch" "$_wt_p" && continue
      hits=$((hits + 1)); held=$((held + 1))
      _head="$(git -C "$hrepo" rev-parse --short=10 HEAD 2>/dev/null || true)"
      printf 'CONFLICT %s run %s — holds %s on %s%s until the run settles [branch: %s] [worktree: %s]\n' \
        "${hs:-?}" "$hr" "${hrel:-.}" "$hb" "${_head:+ at $_head}" "${branch:-unstated}" "${worktree:-unstated}"
    done
    if [ "$hits" = 0 ]; then
      _on=""; [ -n "$branch" ] && _on=" on branch $branch"
      printf 'no scope conflicts for [%s]%s — safe to start\n' "$scope" "$_on"
      exit 0
    fi
    printf '  → %s live session(s) share a working tree with [%s].\n' "$hits" "$scope" >&2
    if [ "$held" -gt 0 ]; then
      printf '    %s of them: a RUN holding a shared repository on its branch — it frees when that run\n' "$held" >&2
      printf '    settles or the tree leaves the branch; a checkout of your own (phase-lane.sh) is untouched.\n' >&2
    fi
    printf '    Stop and ask: wait for them, take a phase with a disjoint scope, or (if you know\n' >&2
    printf '    that session is dead) --force the claim.\n' >&2
    exit 1
    ;;
esac
