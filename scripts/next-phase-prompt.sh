#!/usr/bin/env bash
# End-of-phase output for Mode 3 (phase-finish): a stop banner, the live DAG board,
# and the boot for EVERY phase that is now unblocked — not just the next number:
# one phase's whole copy-paste prompt, or, for a fan-out, the shared boot once and
# each phase's own block (#115), with `--phase N` composing any one of them whole.
# Delegates all graph logic to phase-graph.sh (the engine).
#
# Usage: next-phase-prompt.sh <slug> <completed-phase|none> [--phase N]
#   --phase N        : print only phase N's full prompt, composed now from the plan
#                      (`--boot-prompt N`, framed for copying) — what a fan-out's
#                      shared boot and block stand for, put together at launch.
#   slug             : plan/handoff/memory slug
#   completed-phase  : the phase that just finished (its deps-unblocking is computed
#                      via the engine's --ready-after, so it counts as done even before
#                      the handoff is committed). Pass "none"/"last" to force closeout.
#
# Run from the repo root that owns docs/, or set DOCS_ROOT.
set -euo pipefail

slug="${1:?usage: next-phase-prompt.sh <slug> <completed-phase|none>}"
completed="${2:?completed-phase number (or 'none') required}"
shift 2
only=""
while [ $# -gt 0 ]; do
  case "$1" in
    --phase) only="${2:?--phase needs a phase number}"; shift 2 ;;
    *)       shift ;;   # the old third positional, documented as unused
  esac
done

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE="$SKILL_DIR/scripts/phase-graph.sh"
# What this prints is the WHOLE prompt (measured-console phase 4): a person pastes
# it into a session no presence hook briefs, so a `PE_BRIEF=hook` inherited from a
# supervised session must not trim it. The prompt's Skill-tool line is the engine's
# — the plan's skills, then the `suggested_skills:` of the handoffs before it.
unset PE_BRIEF PE_BRIEF_MAX

# shellcheck source=/dev/null
. "$SKILL_DIR/scripts/instance.sh"
DOCS_ROOT="$(pe_docs_root)"; export DOCS_ROOT
# The prefix every PRINTED command carries — the same contract phase-graph.sh
# keeps. `export DOCS_ROOT` above reaches this script's own children and nothing
# else; a line printed for a person to paste runs in THEIR session, whose cwd
# decides the root unless the line says otherwise.
CMD="DOCS_ROOT=$DOCS_ROOT bash $SKILL_DIR/scripts"
plan_file="$DOCS_ROOT/docs/plans/${slug}.md"
[ -f "$plan_file" ] || { printf 'ERROR: plan not found: %s\n' "$plan_file" >&2; exit 1; }

memory_key="$(grep -m1 '^memory:' "$plan_file" | sed 's/^memory:[[:space:]]*//; s/[[:space:]]*#.*$//' || true)"
memory_key="${memory_key:-project_${slug}}"

# ---------------------------------------------------------------------------
# Final-phase closeout (explicit "none", or auto-detected all-done below).
# QA is opt-in (v3): the qa-full subagent brief prints only when the plan's
# qa-mode is "on" — waived plans get a note, qa-off plans nothing QA-related.
# §End-to-end verification is always run by the finishing session itself.
# ---------------------------------------------------------------------------
print_closeout() {
  local qa_mode
  qa_mode="$(bash "$ENGINE" "$slug" --qa-mode 2>/dev/null || echo off)"
  printf '\n🏁  All phases complete.\n\n'
  case "$qa_mode" in
    on*)
      printf 'Final full-plan QA (this plan runs QA: %s) — dispatch a FRESH qa-full QA subagent\n' "$qa_mode"
      printf '(clean context) with this brief before closing out:\n'
      printf '── QA SUBAGENT BRIEF ────────────────────────────────────────────\n'
      printf 'qa-full %s — independently verify the whole plan end-to-end. `git pull`; run the plan'\''s\n' "$slug"
      printf '§End-to-end verification for real; re-check every phase'\''s QA result; write the final report\n'
      printf 'under docs/handoffs/%s/reports/ and confirm test-status.md shows every phase pass|waived.\n' "$slug"
      printf 'Surface any regression before the plan is marked complete.\n'
      printf '── END BRIEF ────────────────────────────────────────────────────\n\n'
      ;;
    waived*)
      printf 'QA gate: %s — do NOT dispatch a qa-full subagent; run the verification yourself.\n\n' "$qa_mode"
      ;;
  esac
  # The close is LAST (#153): a closed plan reads finished to every reader, so
  # closing it before its end-to-end proof ran claims what nothing has shown.
  printf 'Remaining steps:\n'
  printf '  1. Run §End-to-end verification in  docs/plans/%s.md  (always — QA on or off)\n' "$slug"
  printf '  2. Check memory %s for outstanding user gates (push / prod deploy).\n' "$memory_key"
  printf '  3. Close the plan, only once every line is green (this is what stops it appearing as\n'
  printf '     outstanding work):\n'
  printf '     %s/close-plan.sh %s --status complete --reason "<what shipped>"\n' "$CMD" "$slug"
  printf '  4. /clear — this project is done.\n\n'
}

# A closed plan hands off to nobody. Printing boot prompts for one would invite a
# fresh session to pick up work the operator has explicitly walked away from.
if closed="$(bash "$ENGINE" "$slug" --closed 2>/dev/null)"; then
  printf '\n🔒  %s is closed (%s) — no next phase.\n\n' "$slug" "${closed#closed }"
  printf 'Nothing here is outstanding work. To resume this plan:\n'
  printf '  %s/close-plan.sh %s --reopen\n\n' "$CMD" "$slug"
  exit 0
fi

# One phase's full prompt, composed at launch (#115) — the copy a fan-out's
# shared boot and block stand for. The engine refuses a phase the plan lacks.
if [ -n "$only" ]; then
  prompt="$(bash "$ENGINE" "$slug" --boot-prompt "$only")" || exit $?
  gmark=""
  if [ "$(bash "$ENGINE" "$slug" --gated "$only" 2>/dev/null || echo no)" = yes ]; then
    case "$(bash "$ENGINE" "$slug" --gate-kind "$only" 2>/dev/null || echo human)" in
      ai)   gmark=" — 🔒 GATED·ai (session clears the gate first)" ;;
      auto) gmark=" — 🔒 GATED·auto (confirm --gate-status is clear)" ;;
      *)    gmark=" — 🔒 GATED·human (operator must approve first)" ;;
    esac
  fi
  printf '\n── START COPY — Phase %s%s ─────────────────────────────────\n' "$only" "$gmark"
  printf '%s\n' "$prompt"
  printf '── END COPY ────────────────────────────────────────────────────\n\n'
  exit 0
fi

if [ "$completed" = none ] || [ "$completed" = last ]; then
  print_closeout
  exit 0
fi

# ---------------------------------------------------------------------------
# Stop banner + live board.
# ---------------------------------------------------------------------------
printf '\n✅  Phase %s complete — committed, handoff written, memory updated.\n' "$completed"
bash "$ENGINE" "$slug"   # the human DAG board (done / ready / waiting summary)

# QA is opt-in (v3): when the plan's qa-mode is "on", the skill dispatched a fresh
# QA subagent before this script and it recorded pass — so this script just shows
# what is ready to start next. With qa-mode off/waived there was nothing to wait on.

# Ready set = everything startable now, treating the just-finished phase as done.
ready="$(bash "$ENGINE" "$slug" --ready-after "$completed")"

if [ -z "$ready" ]; then
  # Either the whole plan is done, or every remaining phase is still blocked.
  remaining="$(bash "$ENGINE" "$slug" --ready)"   # without the just-finished override
  if [ -z "$remaining" ]; then
    # nothing ready even without override — check if all done by re-reading the board's tail
    if bash "$ENGINE" "$slug" | grep -q 'All .* phases done'; then
      print_closeout
    else
      printf '\n⚠️  No phase is ready to start — every remaining phase is waiting on an\n'
      printf '   unfinished (or stuck) dependency. See WAITING above; resolve the blocker first.\n\n'
    fi
  fi
  exit 0
fi

# ---------------------------------------------------------------------------
# One boot prompt per ready phase.
# ---------------------------------------------------------------------------
n_ready="$(printf '%s\n' $ready | grep -c . || true)"

if [ "$n_ready" -gt 1 ]; then
  printf '\n▶  %s phases unblocked: %s — independent, and runnable in any order.\n' "$n_ready" "$(echo $ready | sed 's/ /, /g')"
  # Which of them share a working tree? Disjoint scopes may run as SEPARATE
  # sessions at the same time; anything overlapping is still one at a time.
  # shellcheck source=/dev/null
  . "$(dirname "$ENGINE")/scope.sh"
  # Read each ready phase's scope ONCE, then compare the pairs — the engine
  # was asked once per PAIR before, n(n-1) passes for n ready phases (72 for
  # 9: ~13 minutes) (#708).
  scopes_file="${TMPDIR:-/tmp}/pe-ready-scopes-$$.tsv"
  trap 'rm -f "$scopes_file"' EXIT
  : > "$scopes_file"
  for p in $ready; do
    printf '%s\t%s\n' "$p" "$(bash "$ENGINE" "$slug" --repos "$p" 2>/dev/null || echo all)" >> "$scopes_file"
  done
  pairs=""; overlap=""
  for a in $ready; do
    for b in $ready; do
      [ "$a" -lt "$b" ] || continue
      sa="$(awk -F'\t' -v p="$a" '$1 == p { print $2 }' "$scopes_file")"
      sb="$(awk -F'\t' -v p="$b" '$1 == p { print $2 }' "$scopes_file")"
      if scope_intersects "$sa" "$sb"; then overlap="$overlap ${a}∩${b}"; else pairs="$pairs ${a}∥${b}"; fi
    done
  done
  if [ -n "$pairs" ]; then
    printf '   Disjoint scopes (may run as PARALLEL sessions, one session per phase):%s\n' "$pairs"
  fi
  if [ -n "$overlap" ]; then
    printf '   Shared scope (SERIALIZE — never two live sessions on these):%s\n' "$overlap"
  fi
  printf '   Check before you start either way:\n   %s/phase-lock.sh %s conflicts <N> --scope "<csv>" --git\n' "$CMD" "$slug"
  printf '   Driving by hand, if the remaining session budget allows (your live context meter —\n'
  printf '   references/sizing.md), you MAY also continue into ONE of them in THIS session (not a\n'
  printf '   🔒GATED one — those always start fresh after their gates are confirmed). Under Phase\n'
  printf '   Console (PE_OUTCOME_FILE set) stop after your handoff — it runs one phase per session.\n'
  printf '   Commit before switching sessions; never `git stash` to hand off.\n'
else
  # Single next phase: by hand, continue into it in THIS session whenever it fits the
  # remaining budget (only gates, a model switch, or a spent budget force a fresh
  # session). The console never batches — it boards every phase in a session of its own.
  sz="$(bash "$ENGINE" "$slug" --size "$ready" 2>/dev/null || echo M)"
  rdeps=" $(bash "$ENGINE" "$slug" --deps "$ready" 2>/dev/null || true) "
  gated_next="$(bash "$ENGINE" "$slug" --gated "$ready" 2>/dev/null || echo no)"
  seq=no; case "$rdeps" in *" $completed "*) seq=yes ;; esac
  if [ "$gated_next" = yes ]; then
    gk_next="$(bash "$ENGINE" "$slug" --gate-kind "$ready" 2>/dev/null || echo human)"
    case "$gk_next" in
      ai)
        printf '\n▶  Next ready phase: %s  (size %s) — 🔒 GATED (ai-clearable).\n' "$ready" "$sz"
        printf '   Start it in a FRESH session with the prompt below — the session itself verifies the\n'
        printf '   gate, does the work to clear it, records the clearance, then implements.\n'
        printf '   Gated phases are never batched past.\n'
        ;;
      auto)
        printf '\n▶  Next ready phase: %s  (size %s) — 🔒 GATED (auto-checked).\n' "$ready" "$sz"
        printf '   ⚠️  Confirm the check reads clear first:  %s/phase-graph.sh %s --gate-status %s\n' "$CMD" "$slug" "$ready"
        printf '   Then start it in a FRESH session using the prompt below (never batched past).\n'
        ;;
      *)
        printf '\n▶  Next ready phase: %s  (size %s) — 🔒 GATED (human).\n' "$ready" "$sz"
        printf '   ⚠️  STOP here — a person must do this gate'\''s steps, then approve it: Phase Console →\n'
        printf '   plan → phase %s → Gate card, or\n   %s/gate-approve.sh %s %s --by "<who>".\n' "$ready" "$CMD" "$slug" "$ready"
        printf '   Then start the phase in a FRESH session using the prompt below (never batched past).\n'
        ;;
    esac
  elif [ "$seq" = yes ]; then
    printf '\n▶  Next ready phase: %s  (size %s, sequential on Phase %s) — batch-friendly BY HAND.\n' "$ready" "$sz" "$completed"
    printf '   Driving by hand, if it fits the remaining session budget (references/sizing.md), just\n'
    printf '   continue into it in THIS session — saves a bootstrap and keeps the cache warm. Otherwise\n'
    printf '   /clear and paste the prompt below into a fresh session.\n'
  else
    printf '\n▶  Next ready phase: %s  (size %s, independent of the phase just finished).\n' "$ready" "$sz"
    printf '   Driving by hand, it may still share THIS session if the remaining budget allows\n'
    printf '   (references/sizing.md); otherwise /clear and start it fresh with the prompt below.\n'
  fi
  # The console never batches: it boards every phase in a session of its own.
  printf '   Under Phase Console (PE_OUTCOME_FILE set) stop after your handoff — the console runs one\n'
  printf '   phase per session and starts the next itself.\n'
fi

# A fan-out: the shared boot once and each phase's own block, as the handoff
# writes it — eight whole prompts printed as a session's last message were
# ~1,100 lines of copies of each other (#115).
if [ "$n_ready" -gt 1 ]; then
  printf '   Compose one phase'\''s full prompt when you start it — never assemble it by hand:\n'
  printf '     %s/next-phase-prompt.sh %s %s --phase <N>\n\n' "$CMD" "$slug" "$completed"
  bash "$ENGINE" "$slug" --boot-fanout "$ready"
  echo
  exit 0
fi

for p in $ready; do
  gated="$(bash "$ENGINE" "$slug" --gated "$p")"
  gmark=""
  if [ "$gated" = yes ]; then
    case "$(bash "$ENGINE" "$slug" --gate-kind "$p" 2>/dev/null || echo human)" in
      ai)   gmark=" — 🔒 GATED·ai (session clears the gate first)" ;;
      auto) gmark=" — 🔒 GATED·auto (confirm --gate-status is clear)" ;;
      *)    gmark=" — 🔒 GATED·human (operator must approve first)" ;;
    esac
  fi
  printf '\n── START COPY — Phase %s%s ─────────────────────────────────\n' "$p" "$gmark"
  bash "$ENGINE" "$slug" --boot-prompt "$p"
  printf '── END COPY ────────────────────────────────────────────────────\n'
done
echo
