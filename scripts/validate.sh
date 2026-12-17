#!/usr/bin/env bash
# Deterministic validator for a phased-execution plan + its handoffs.
#   the plan : structural lint, delegated to phase-graph.sh --lint — every gating
#              lint exits non-zero and the advisories ride stderr (the list:
#              phase-graph.sh --explain <F-code>, scripts/lints.env).
#   F10      : handoff body + consistency checks — valid status, required
#              sections present, and depends_on agreeing with the plan graph;
#              warnings for a body over 300 lines and a secret's shape in a
#              handoff or a guide (measured-console phase 4).
#   --phase N: ONE phase's handoff (steady-console phase 4, #496) — the F10
#              checks over phase N's handoff files alone, and no structural
#              lint, so another phase's broken handoff, or the plan's, never
#              answers for this one. A phase with no handoff yet is OK. This is
#              what the Stop hook holds a finishing session on, and what the
#              console reads when the plan's own lint masks a phase's handoff.
#   --key    : the lint's KEY, no lint (steady-console phase 48, #685): one line,
#              `plan=<digest> engine=<digest>` — the plan with every file under
#              its handoff folder but `.locks/`, and this engine's scripts. A
#              whole-plan `VALIDATE OK` run by a console's session (one with
#              `PE_OUTCOME_FILE`) leaves `run-<id>-p<N>-lint.json` beside that
#              file, keyed so; the console's finish reuses it at the same key
#              instead of linting the plan a second time.
#
# Usage: validate.sh <slug> [--phase <N>] [--key]   (run from the repo root, or set DOCS_ROOT)
# Exit 0 = valid (`VALIDATE OK: <slug>`, or `VALIDATE OK: <slug> phase N`),
# 1 = problems (printed to stderr, then `VALIDATE FAIL: <slug>[ phase N] — k
# handoff problem(s)`), 70 = the engine could not run (`VALIDATE UNRUN: …`),
# 2 = a usage error.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
slug="${1:?usage: validate.sh <slug> [--phase <N>] [--key]}"
shift
only_phase=""
key_only=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --phase)
      case "${2:-}" in
        ''|*[!0-9]*) echo "usage: validate.sh <slug> [--phase <N>] [--key] — --phase takes a phase number, not '${2:-}'" >&2; exit 2 ;;
      esac
      only_phase="$((10#$2))"; shift 2 ;;
    --key) key_only=1; shift ;;
    *) echo "usage: validate.sh <slug> [--phase <N>] [--key] — unknown argument: $1" >&2; exit 2 ;;
  esac
done
# The handoff files a --phase read checks: the engine's own naming
# (`handoff_files` in phase-graph.sh), phase-<NN>-*.md.
only_pad=""
[ -n "$only_phase" ] && only_pad="$(printf '%02d' "$only_phase")"
# The verdict's subject: the plan, or one phase of it.
subject="$slug"
[ -n "$only_phase" ] && subject="$slug phase $only_phase"
# shellcheck source=/dev/null
. "$SCRIPT_DIR/instance.sh"
DOCS_ROOT="$(pe_docs_root)"
BASH_BIN="${BASH:-bash}"

# The lint's key (#685): what its verdict reads, and the engine that reads it,
# each one digest. `plan` is the plan and every file under its handoff folder
# (the handoffs, and the decisions, gate notes, QA rows and landing ledger the
# engine's lint reads) but `.locks/`, which the console rewrites on every
# lease; `engine` is this folder's scripts. Names are sorted bytewise and
# framed, so neither a locale's collation nor a byte moved between two files
# can give two trees one key. Any digest the machine has serves: the session
# and the console that compare keys run on one machine.
lint_digest() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 | cut -c1-64
  elif command -v sha256sum >/dev/null 2>&1; then sha256sum | cut -c1-64
  else cksum | tr -d ' \t'
  fi
}
lint_framed() {  # lint_framed <dir> <file>…  → each file framed by its path under <dir>
  local dir="$1" f
  shift
  for f in "$@"; do printf '\n@@ %s\n' "${f#"$dir/"}"; cat "$f" 2>/dev/null || true; done
}
lint_files() {  # lint_files <find args…>  → the files, one per line, sorted bytewise
  find "$@" 2>/dev/null | LC_ALL=C sort
}
lint_key() {
  local ho="$DOCS_ROOT/docs/handoffs/$slug" plan engine f
  local -a files=()
  if [ -d "$ho" ]; then
    while IFS= read -r f; do [ -n "$f" ] && files+=("$f"); done <<EOF
$(lint_files "$ho" -type f ! -path "$ho/.locks/*")
EOF
  fi
  plan="$( { cat "$DOCS_ROOT/docs/plans/$slug.md" 2>/dev/null || true; lint_framed "$ho" ${files[@]+"${files[@]}"}; } | lint_digest)"
  files=()
  while IFS= read -r f; do [ -n "$f" ] && files+=("$f"); done <<EOF
$(lint_files "$SCRIPT_DIR" -maxdepth 1 -type f \( -name '*.sh' -o -name '*.env' \))
EOF
  engine="$(lint_framed "$SCRIPT_DIR" ${files[@]+"${files[@]}"} | lint_digest)"
  printf 'plan=%s engine=%s\n' "$plan" "$engine"
}
if [ -n "$key_only" ]; then
  lint_key
  exit 0
fi

# Where a console's session leaves its whole-plan verdict for the console's
# finish (#685): beside its outcome file, `run-<id>-p<N>-lint.json`. Nothing
# outside a session, and nothing under --phase, which checks one handoff.
lint_record=""
case "${PE_OUTCOME_FILE:-}" in
  *-outcome.json) [ -n "$only_phase" ] || lint_record="${PE_OUTCOME_FILE%-outcome.json}-lint.json" ;;
esac
lint_key_before=""
[ -z "$lint_record" ] || lint_key_before="$(lint_key)"

# 0) Closed plans are not validated. Validation exists to keep work runnable, and a
# closed plan has no work; without this, an abandoned plan flunks its handoff checks
# forever and there is no way to make it stop short of finishing what was abandoned.
# Ask the engine rather than re-reading frontmatter — closure is defined in one place.
if closed="$("$BASH_BIN" "$SCRIPT_DIR/phase-graph.sh" "$slug" --closed 2>/dev/null)"; then
  # G13: even a closed plan gets a frontmatter SHAPE check, warning tier only.
  # A pasted-over `status:` line (a prompt fragment where the value should be)
  # makes the board silently read the phase as not-started forever — and a
  # closed plan is exactly where nobody would otherwise look again. Warnings
  # go to stderr; the exit code stays 0 (closure means no gate).
  ho_dir="$DOCS_ROOT/docs/handoffs/$slug"
  if [ -d "$ho_dir" ]; then
    for f in "$ho_dir"/phase-*.md; do
      [ -e "$f" ] || continue
      st="$(grep -m1 '^status:' "$f" | sed 's/^status:[[:space:]]*//; s/[[:space:]]*#.*$//' || true)"
      case "$st" in
        complete|in-progress|blocked|pending) : ;;
        *) printf '  ⚠ %s: status "%.60s" is not one of complete|in-progress|blocked|pending — the board reads this phase as not-started\n' \
             "$(basename "$f")" "${st:-(none)}" >&2 ;;
      esac
    done
  fi
  echo "VALIDATE SKIPPED (${closed#closed }): $slug is closed — reopen it to validate again"
  exit 0
fi

# 1) Structural lint of the plan (aborts here on F1/F2/F3 via the engine's exit code).
#    Not under --phase: a phase's own handoff is the whole question there.
#
# The engine answers with a code that is a VERDICT: 0 clean, 1 issues, each
# named on stderr. Anything else is the engine failing to RUN, and the two are
# not the same fact. `set -e` used to hand the difference on unchanged, so the
# bash 3.2 allocator death (#17) reached a plan author as exit 133 over an
# empty stderr — which reads as "nothing to fix" to a person and as a lint
# failure to a console. Name it, and answer with a code of our own (70,
# EX_SOFTWARE) so no caller can mistake it for a statement about the plan.
lint_status=0
[ -n "$only_phase" ] || "$BASH_BIN" "$SCRIPT_DIR/phase-graph.sh" "$slug" --lint || lint_status=$?
if [ "$lint_status" -ge 2 ]; then
  if [ "$lint_status" -ge 128 ]; then
    printf "VALIDATE UNRUN: the engine's lint crashed (signal %s) — run it under bash 5 or report the plan\n" \
      "$((lint_status - 128))" >&2
  else
    printf "VALIDATE UNRUN: the engine's lint crashed (exit %s) — run it under bash 5 or report the plan\n" \
      "$lint_status" >&2
  fi
  exit 70
fi
[ "$lint_status" -eq 0 ] || exit "$lint_status"

# One phase's dependencies as the plan graph answers them, with the call's own
# status and stderr kept (#474, steady-console phase 2): `deps_out` (the
# answer, one line), `deps_status`, and the stderr in "$deps_err". The handoff
# loop below reads it, once more when the first read fails.
deps_err="$(mktemp "${TMPDIR:-/tmp}/pe-validate-deps.XXXXXX")"
trap 'rm -f "$deps_err"' EXIT
#
# Every phase's answer comes from ONE engine call, `--deps` with no phase
# (#647, steady-console phase 48). One call per handoff re-read the whole plan
# each time — 48 reads of a 780 KB plan, most of a lint's minutes on a busy
# machine (#685). The table is read when the first handoff needs it, and read
# again at most once: when a phase's answer fails, or comes back empty where
# its handoff names dependencies (#474's second read, in the loop below). A
# phase number that is not plain digits asks the engine about that phase
# alone, as before.
all_deps="" all_status=0 all_reads=0
read_all_deps() {
  all_reads=$((all_reads + 1))
  all_status=0
  all_deps="$("$BASH_BIN" "$SCRIPT_DIR/phase-graph.sh" "$slug" --deps 2>"$deps_err")" || all_status=$?
}
read_deps() {  # read_deps <phase> [again]
  deps_status=0
  case "$1" in
    ''|*[!0-9]*)
      deps_out="$("$BASH_BIN" "$SCRIPT_DIR/phase-graph.sh" "$slug" --deps "$1" 2>"$deps_err")" || deps_status=$?
      ;;
    *)
      if [ "$all_reads" -eq 0 ] || { [ -n "${2:-}" ] && [ "$all_reads" -lt 2 ]; }; then read_all_deps; fi
      deps_status=$all_status
      deps_out="$(printf '%s\n' "$all_deps" | awk -F'\t' -v p="$((10#$1))" '$1 == p { print $2; exit }')"
      ;;
  esac
  deps_out="$(printf '%s' "$deps_out" | tr '\n' ' ' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
}

# A secret's shape in a handoff or a guide (measured-console phase 4, A8):
# named by file and line, never echoed — a handoff says where a secret lives,
# never its value. The shapes are human-steps.env's, the ones phase-outcome.sh
# refuses in a declaration, each anchored at a word boundary (prose holds
# "task-page", which the bare `sk-` shape reads as a key) — less the bare 6–8
# digit code, which is a one-time code in a step's field and a byte count in
# prose. A WARNING, never a problem.
HUMAN_STEP_SECRET_PATTERNS=''
# shellcheck source=/dev/null
[ -f "$SCRIPT_DIR/human-steps.env" ] && . "$SCRIPT_DIR/human-steps.env"
secret_scan() {  # secret_scan <file> <label>
  local pat hit
  set -f
  for pat in $HUMAN_STEP_SECRET_PATTERNS; do
    case "$pat" in *'[0-9]{6,8}'*) continue ;; esac
    hit="$(LC_ALL=C grep -niE -- "(^|[^[:alnum:]_])($pat)" "$1" 2>/dev/null | cut -d: -f1 | head -5 | paste -sd, - || true)"
    [ -n "$hit" ] && printf '  ⚠ %s:%s: a secret'"'"'s shape (%.24s…) — redact it; a handoff or a guide names where a secret is kept, never its value\n' \
      "$2" "$hit" "$pat" >&2
  done
  set +f
  return 0
}

# 2) Handoff body + consistency checks (F10).
ho_dir="$DOCS_ROOT/docs/handoffs/$slug"
problems=0
if [ -d "$ho_dir" ]; then
  for f in "$ho_dir"/phase-*.md; do
    [ -e "$f" ] || continue
    base="$(basename "$f")"
    if [ -n "$only_pad" ]; then
      case "$base" in "phase-$only_pad-"*) : ;; *) continue ;; esac
    fi

    st="$(grep -m1 '^status:' "$f" | sed 's/^status:[[:space:]]*//; s/[[:space:]]*#.*$//' || true)"
    case "$st" in
      complete|in-progress|blocked|pending) : ;;
      *) echo "  ✗ $base: invalid/missing status: '${st:-(none)}'" >&2; problems=$((problems + 1)) ;;
    esac

    # The handoff must be actionable: it needs the boot section (the next phase(s)
    # prompts, or the final closeout). Prose section NAMES vary legitimately across
    # handoffs, so don't enforce them rigidly — bootstrap-ability is the contract.
    grep -qiE 'start next phase|final phase|closeout' "$f" \
      || { echo "  ✗ $base: missing the '▶ Start next phase(s)' boot section" >&2; problems=$((problems + 1)); }

    # …and it must be a brief, not an archive (measured-console phase 4, A8; it
    # was the boot section's size, #115). A handoff points at artifacts — the
    # plan, a report, a commit — and copies none of them, so its BODY is held to
    # 300 lines: everything but the frontmatter and the `▶ Start next phase(s)`
    # section, which new-handoff.sh writes and a reader composes. A WARNING,
    # never a problem: the exit code is untouched. Fences are skipped, since a
    # `## ` inside a prompt is not a heading.
    awk -v base="$base" '
      NR == 1 && /^---[[:space:]]*$/ { fm = 1; next }
      fm { if ($0 ~ /^---[[:space:]]*$/) fm = 0; next }
      /^```/ || /^~~~/ { fence = !fence }
      !fence && /^## / { ins = ($0 ~ /[Ss]tart next phase/) }
      !ins { body++ }
      END {
        if (body > 300)
          printf "  ⚠ %s: its body is %d lines — over 300, without the frontmatter and the \047▶ Start next phase(s)\047 section; a handoff points at the plan, the reports and the commits rather than copying them (references/handoff-format.md)\n", base, body
      }' "$f" >&2

    secret_scan "$f" "$base"

    # …and a person's `!` line must not point into a console RUN TREE
    # (control-tower phase 90, #123). A parked phase's handoff gave the operator
    # production apply lines that `cd` into the run's mirror, and the console
    # pruned that mirror at the end of the very session that wrote them. A run
    # tree is pruned on the console's schedule; an errand tree
    # (`.worktrees/hand/<slug>/p<N>-errand`, POST /api/run/<slug>/errand-tree)
    # is removed only by a person. A WARNING, like the one above.
    awk -v base="$base" '
      {
        line = $0
        sub(/^[[:space:]>*+-]*`?/, "", line)
        if (line ~ /^![[:space:]]*[^[:space:]=]/ && ($0 ~ /\/\.worktrees\/runs\// || $0 ~ /\/phase-console\/runs\/.*\/worktrees\//)) {
          printf "  ⚠ %s:%d: a `!` line points into a console run tree, which the console prunes on its own schedule — prepare an errand tree (POST /api/run/<slug>/errand-tree {phase}) under .worktrees/hand/ and point there instead (#123)\n", base, NR
        }
      }' "$f" >&2

    phnum="$(grep -m1 '^phase:' "$f" | sed 's/^phase:[[:space:]]*//; s/[[:space:]]*#.*$//' || true)"
    if [ -n "$phnum" ]; then
      # `|| true` on the handoff's side: under `set -eo pipefail`, a handoff
      # with NO depends_on line made grep fail the pipeline and killed this
      # validator mid-loop — exit 1 with no ✗ and no summary, the exact
      # silent-red shape this script exists to prevent. A missing line must be
      # REPORTED as a disagreement, not die unexplained.
      got="$(grep -m1 '^depends_on:' "$f" | sed 's/^depends_on:[[:space:]]*\[//; s/\].*$//; s/,/ /g' | tr '\n' ' ' | tr -s ' ' | tr ' ' '\n' | sed '/^$/d' | sort -n | tr '\n' ' ' | sed 's/ *$//' || true)"
      # …and the plan graph's side read WITH its own status (#474, steady-console
      # phase 2). `2>/dev/null … || true` turned a `--deps` call that DIED —
      # #509's exit 139, not a byte said — into "no dependencies", and so into a
      # disagreement with every handoff that has one: VALIDATE FAIL over a plan
      # nothing was wrong with. A call that fails, or answers nothing where the
      # handoff names dependencies, is read once more. A second failure is the
      # engine failing to RUN — said, exit 70, as a crashed lint is; a second
      # empty answer is the disagreement it then is (a real one survives a
      # second read).
      read_deps "$phnum"
      if [ "$deps_status" -ne 0 ] || { [ -z "$deps_out" ] && [ -n "$got" ]; }; then
        read_deps "$phnum" again
        if [ "$deps_status" -ne 0 ]; then
          printf 'VALIDATE UNRUN: the engine could not read the plan graph for phase %s (exit %s): %s\n' \
            "$phnum" "$deps_status" "$(head -n 1 "$deps_err" 2>/dev/null || true)" >&2
          exit 70
        fi
      fi
      want="$(printf '%s\n' "$deps_out" | tr ' ' '\n' | sed '/^$/d' | sort -n | tr '\n' ' ' | sed 's/ *$//' || true)"
      [ "$want" = "$got" ] || { echo "  ✗ $base: depends_on [$got] disagrees with plan graph [$want]" >&2; problems=$((problems + 1)); }
    fi
  done
fi
# …and every guide a person follows (`guides/`, the errand and human-step guides)
# — the plan's, so not under --phase.
if [ -z "$only_phase" ] && [ -d "$ho_dir/guides" ]; then
  find "$ho_dir/guides" -type f -name '*.md' 2>/dev/null | LC_ALL=C sort | while IFS= read -r g; do
    secret_scan "$g" "guides/${g#"$ho_dir/guides/"}"
  done
fi

if [ "$problems" -gt 0 ]; then
  echo "VALIDATE FAIL: $subject — $problems handoff problem(s)" >&2
  exit 1
fi
# The verdict is reusable only at the key it was reached at: read again after
# the lint, and a file that moved while it ran leaves no record at all.
if [ -n "$lint_record" ] && [ "$(lint_key)" = "$lint_key_before" ]; then
  lint_plan="${lint_key_before#plan=}"; lint_plan="${lint_plan%% *}"
  lint_engine="${lint_key_before##* engine=}"
  if printf '{"v":1,"slug":"%s","plan":"%s","engine":"%s","ok":true,"summary":"VALIDATE OK: %s","at":"%s"}\n' \
       "$slug" "$lint_plan" "$lint_engine" "$subject" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$lint_record.tmp.$" 2>/dev/null; then
    mv -f "$lint_record.tmp.$" "$lint_record" 2>/dev/null || true
  fi
  rm -f "$lint_record.tmp.$" 2>/dev/null || true
fi
echo "VALIDATE OK: $subject"
