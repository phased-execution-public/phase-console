#!/usr/bin/env bash
# Record (or revoke) a phase-gate approval in docs/handoffs/<slug>/gate-status.md —
# the clearance record scripts/phase-graph.sh --gate-status reads. An approved row
# clears a gate of ANY kind (human, ai, auto): it is the operator's override from
# the console's Gate card, or an AI session's recorded evidence that it verified
# and did the gate work itself. Deterministic upsert so the console and sessions
# never hand-edit the table inconsistently (idempotent, atomic tmp+mv, no git —
# the caller commits).
#
# A separate file from test-status.md ON PURPOSE: that file's existence switches
# QA gating on, and approving a gate must never flip an unrelated regime.
#
# A MANUAL gate is a person's (control-tower phase 107, #174). An unattended
# session once cleared one as `ai-session-delegated` and then changed production
# data. The `--by` text is whatever the caller writes, so it is never the
# witness: this script names the DOOR it was invoked through from its own
# environment and records it in the row's `Door` cell —
#   session   any session marker: `PE_OWNER=autopilot/*|console/*`, an outcome
#             file, a session kind, a Claude Code shell (`CLAUDECODE=1`);
#   console   the console's own write path (`PE_GATE_DOOR=console`), which sets
#             it only for a person's press — the Gate card, a phone's Approve,
#             a chat act a person confirmed — and never from a session;
#   terminal  a person's shell: stdin is a terminal, and no session marker;
#   script    anything else.
# A gate whose kind is `human` (a `manual` Gate-check, or a type the engine does
# not know, which it reads as manual) is approved only through `console` or
# `terminal`, and never by an approver named like an automatic one (`ai-*`,
# `autopilot*`, `console/*`); --gate-status ignores a manual row any other door
# wrote. A revoke is taken from any door: closing a gate is nobody's privilege.
#
# The NOTE is kept whole (steady-console phase 26, #568): it is the person's
# brief to the phase the gate opens. It goes, line breaks kept and byte for
# byte, to docs/handoffs/<slug>/gate-notes/phase-NN.md — one file per phase,
# the current row's note, written by this script alone — and the boot prompt
# of that phase prints the file whole. The row's Note cell keeps a one-line
# lead of at most 120 characters that names the file. ONE limit,
# `GATE_NOTE_MAX` (scripts/gates.env, in characters), which the console's route
# and the Gate card read too: a longer note exits 2 and nothing is written.
#
# A DELEGATION (#564, N-23) is a person's standing word that a NAMED delegate
# may approve this plan's manual gates (and, through `--covers`, answer its
# approval cards) until an expiry at most `GATE_DELEGATION_MAX_DAYS` ahead:
#   --delegate      appends one grant row to docs/handoffs/<slug>/gate-delegations.md,
#                   only through a person's door (`console` or `terminal`); a
#                   grant is immutable — wider or longer is a NEW grant — and its
#                   own Door cell is this script's reading of its environment;
#   --revoke-delegation  marks one grant revoked, from any door;
#   --delegation    records an approval BY the delegate, whose Door cell reads
#                   `delegated:<id>`. Refused from a lane of a run
#                   (`PE_OWNER=autopilot/*`, an outcome file) whatever --by
#                   names, and refused outside the grant — another plan, a phase
#                   or a gate class it does not name, a --by that is not its
#                   delegate, after its expiry or revocation. The engine reads
#                   the grant again wherever the clearance is read.
#
# Usage: see usage() below.
set -euo pipefail

usage() {
  cat <<'USAGE'
usage: gate-approve.sh <slug> <phase> [--by WHO] [--note TEXT] [--revoke] [--delegation ID]
       gate-approve.sh <slug> --delegate WHO --expires ISO|Nd [--phases LIST] [--class WORD] [--covers WORDS] [--by WHO]
       gate-approve.sh <slug> --revoke-delegation ID [--by WHO]
USAGE
}

[ $# -ge 1 ] || { usage >&2; exit 2; }
slug="$1"; shift
action="approve"; phase=""
case "${1:-}" in
  --delegate|--revoke-delegation) ;;
  -h|--help) usage; exit 0 ;;
  '') usage >&2; exit 2 ;;
  *) phase="$1"; shift ;;
esac
by=""; note="-"; verdict="yes"; delegation=""
grantee=""; expires=""; phases=""; class=""; covers=""; revoke_id=""
while [ $# -gt 0 ]; do
  case "$1" in
    --by)       by="${2:?--by needs a name}"; shift 2 ;;
    --note)     note="${2:?--note needs text}"; shift 2 ;;
    --revoke)   verdict="revoked"; shift ;;
    --delegation) delegation="${2:?--delegation needs a grant id}"; shift 2 ;;
    --delegate) action="grant"; grantee="${2:?--delegate needs a name}"; shift 2 ;;
    --expires)  expires="${2:?--expires needs an ISO 8601 instant or Nd}"; shift 2 ;;
    --phases)   phases="${2:?--phases needs a list like 3,4}"; shift 2 ;;
    --class)    class="${2:?--class needs one word}"; shift 2 ;;
    --covers)   covers="${2:?--covers needs words}"; shift 2 ;;
    --revoke-delegation) action="revoke-grant"; revoke_id="${2:?--revoke-delegation needs a grant id}"; shift 2 ;;
    -h|--help)  usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done
case "$slug" in ''|-*|*/*|.*) echo "a plan slug is required, got: $slug" >&2; exit 2 ;; esac
if [ "$action" = approve ]; then
  case "$phase" in ''|*[!0-9]*) echo "phase must be a number, got: $phase" >&2; exit 2 ;; esac
  if [ -n "$grantee$expires$phases$class$covers" ]; then
    echo "--expires, --phases, --class and --covers belong to a grant: gate-approve.sh $slug --delegate WHO --expires ISO|Nd" >&2; exit 2
  fi
  if [ -n "$delegation" ]; then
    [ "$verdict" = yes ] || { echo "a revoke needs no delegation: closing a gate is anybody's" >&2; exit 2; }
    [ -n "$by" ] || { echo "--delegation needs --by <the delegate's name>" >&2; exit 2; }
  fi
else
  if [ -n "$phase" ]; then
    echo "a grant is one plan's, not one phase's: gate-approve.sh $slug --delegate WHO --expires ISO|Nd --phases $phase" >&2; exit 2
  fi
  if [ "$verdict" != yes ] || [ "$note" != "-" ] || [ -n "$delegation" ]; then
    echo "--revoke, --note and --delegation belong to a phase's approval, not to a grant" >&2; exit 2
  fi
  if [ "$action" = revoke-grant ] && [ -n "$grantee$expires$phases$class$covers" ]; then
    echo "--revoke-delegation takes only --by" >&2; exit 2
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "$SCRIPT_DIR/instance.sh"
GATE_NOTE_MAX="8000"; GATE_DELEGATION_MAX_DAYS="30"; GATE_DELEGATION_COVERS="gates card-tool card-verify card-question"
# shellcheck source=/dev/null
[ -f "$SCRIPT_DIR/gates.env" ] && . "$SCRIPT_DIR/gates.env"
DOCS_ROOT="$(pe_docs_root)"
dir="$DOCS_ROOT/docs/handoffs/$slug"

# Who acted. Defaults to the autopilot's exported owner, else user@host — the
# same identity phase-lock.sh records, so the two artifacts read alike.
[ -n "$by" ] || by="${PE_OWNER:-$(whoami 2>/dev/null || echo operator)@$(hostname -s 2>/dev/null || hostname)}"
# Table cells: one line, no pipes, bounded.
by="$(printf '%s' "$by" | tr -d '|' | tr '\r\n\t' '   ' | cut -c1-64)"
# PE_NOW / PE_TODAY keep test assertions off the wall clock (close-plan.sh precedent).
now="${PE_NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
now_s="$(pe_iso_epoch "$now")" || { echo "PE_NOW must read YYYY-MM-DDTHH:MM:SSZ, got: $now" >&2; exit 2; }

# The door (see the header). Session markers first, so a session can never
# borrow the console's door by exporting its word.
door="script"
case "${PE_OWNER:-}" in autopilot/*|console/*) door="session" ;; esac
if [ "$door" = script ]; then
  if [ -n "${PE_OUTCOME_FILE:-}" ] || [ -n "${PE_SESSION_KIND:-}" ] || [ "${CLAUDECODE:-}" = "1" ]; then
    door="session"
  elif [ "${PE_GATE_DOOR:-}" = "console" ]; then
    door="console"
  elif [ -t 0 ]; then
    door="terminal"
  fi
fi
# A LANE of a run — the autopilot's phase session — never acts as a delegate,
# whatever name it claims: its markers are its run's owner and its outcome file.
lane=""
case "${PE_OWNER:-}" in autopilot/*) lane="yes" ;; esac
[ -z "${PE_OUTCOME_FILE:-}" ] || lane="yes"

automatic_name() {  # automatic_name <who> → 0 when the name is an automatic approver's
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    ai-*|ai_*|"ai "*|autopilot*|console/*) return 0 ;;
  esac
  return 1
}

# A grant row's cell for one word list: commas, no spaces.
csv_of() { printf '%s' "$1" | tr ' ' ',' | tr -s ',' | sed 's/^,//; s/,$//'; }

grants="$dir/gate-delegations.md"
grants_header() {
  printf '# Gate delegations — %s\n\n' "$slug"
  printf 'Standing grants a person made through their own door (the console'\''s Settings ▸ Permissions\n'
  printf 'or a terminal), written by gate-approve.sh alone: the named delegate may approve this plan'\''s\n'
  printf 'MANUAL gates (`gates`) and answer its approval cards (`card-tool`, `card-verify`,\n'
  printf '`card-question`) until the expiry, within the phases and the class the grant names. A grant\n'
  printf 'is never edited: wider or longer is a new grant, and `Revoked` ends one. The engine reads a\n'
  printf 'grant whose `Door` is not `console` or `terminal` as ignored. A delegate'\''s approval is\n'
  printf 'recorded in gate-status.md with the Door `delegated:<Id>`.\n\n'
  printf '## Delegations\n\n'
  printf '| Id | Delegate | Phases | Class | Covers | Expires | By | Granted | Door | Revoked |\n'
  printf '|----|----------|--------|-------|--------|---------|----|---------|------|---------|\n'
}

# ---- A grant -----------------------------------------------------------------
if [ "$action" = grant ]; then
  if [ "$door" != console ] && [ "$door" != terminal ]; then
    {
      printf 'refused: a delegation of %s'\''s gates is granted only through a person'\''s door — the console'\''s\n' "$slug"
      printf 'Settings ▸ Permissions ▸ Delegations, or a person'\''s own terminal — and this comes through the %s door.\n' "$door"
      printf 'A session never grants, widens or extends a delegation: declare what it needs —\n'
      printf '    phase-outcome.sh %s <N> needs-human --needs gates --reason "<what the gate needs>"\n' "$slug"
    } >&2
    exit 1
  fi
  if automatic_name "$by"; then
    printf 'refused: "%s" names an automatic grantor — a delegation is a person'\''s word, granted in their own name.\n' "$by" >&2
    exit 1
  fi
  if ! printf '%s' "$grantee" | grep -Eq '^[A-Za-z0-9_.@+][A-Za-z0-9_ .@+-]{0,63}$'; then
    echo "the delegate's name must be 1-64 characters: letters, digits, spaces, dots, @, +, _ or dashes, got: $grantee" >&2; exit 2
  fi
  [ -n "$expires" ] || { echo "a delegation needs --expires: an ISO 8601 UTC instant (2026-12-20, 2026-12-20T18:00Z) or Nd, at most ${GATE_DELEGATION_MAX_DAYS}d ahead" >&2; exit 2; }
  case "$expires" in
    *[!0-9]*d|d) exp_iso="" ;;
    *d) n="${expires%d}"; exp_iso="$(pe_epoch_iso $(( now_s + 10#$n * 86400 )))" ;;
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) exp_iso="${expires}T00:00:00Z" ;;
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]Z) exp_iso="${expires%Z}:00Z" ;;
    *) exp_iso="$expires" ;;
  esac
  exp_s="$(pe_iso_epoch "$exp_iso" 2>/dev/null)" || exp_s=""
  if [ -z "$exp_s" ]; then
    echo "--expires must be an ISO 8601 UTC instant (2026-12-20, 2026-12-20T18:00Z, 2026-12-20T18:00:00Z) or Nd, got: $expires" >&2; exit 2
  fi
  if [ "$exp_s" -le "$now_s" ]; then echo "--expires $expires is not ahead of now ($now)" >&2; exit 2; fi
  if [ $(( exp_s - now_s )) -gt $(( GATE_DELEGATION_MAX_DAYS * 86400 )) ]; then
    echo "--expires $expires is more than ${GATE_DELEGATION_MAX_DAYS} days ahead — a delegation ends within ${GATE_DELEGATION_MAX_DAYS} days; a new grant extends it" >&2; exit 2
  fi
  if [ -n "$phases" ]; then
    if ! printf '%s' "$phases" | grep -Eq '^[0-9]+(,[0-9]+)*$'; then
      echo "--phases must be phase numbers separated by commas, like 3,4 — got: $phases" >&2; exit 2
    fi
    norm=""; for p in $(printf '%s' "$phases" | tr ',' ' '); do norm="$norm,$((10#$p))"; done; phases="${norm#,}"
  else
    phases="-"
  fi
  if [ -n "$class" ]; then
    printf '%s' "$class" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$' || { echo "--class must be one word (letters, digits, dots, dashes), got: $class" >&2; exit 2; }
  else
    class="-"
  fi
  [ -n "$covers" ] || covers="gates"
  for w in $(printf '%s' "$covers" | tr ',' ' '); do
    case " $GATE_DELEGATION_COVERS " in *" $w "*) ;; *) echo "--covers takes $(printf '%s' "$GATE_DELEGATION_COVERS" | sed 's/ /, /g') — got: $w" >&2; exit 2 ;; esac
  done
  # In the vocabulary's order, each once.
  cv=""; for w in $GATE_DELEGATION_COVERS; do
    case " $(printf '%s' "$covers" | tr ',' ' ') " in *" $w "*) cv="$cv $w" ;; esac
  done
  covers="$(csv_of "$cv")"
  id="$(pe_sha256_hex "$slug $grantee $exp_iso $now $$ ${RANDOM:-0} $phases $class $covers" | cut -c1-12)"
  [ -n "$id" ] || id="$(printf '%08x%04x' "$now_s" "${RANDOM:-0}" | cut -c1-12)"
  mkdir -p "$dir"
  tmp="$grants.tmp.$$"
  if [ -f "$grants" ]; then cp "$grants" "$tmp"; else grants_header > "$tmp"; fi
  printf '| %s | %s | %s | %s | %s | %s | %s | %s | %s | - |\n' \
    "$id" "$grantee" "$phases" "$class" "$covers" "$exp_iso" "$by" "$now" "$door" >> "$tmp"
  mv "$tmp" "$grants"
  echo "granted: $slug delegation $id to $grantee until $exp_iso (phases: $phases, class: $class, covers: $covers) by $by (the $door door)  ->  $grants"
  exit 0
fi

# ---- A grant revoked (any door) ----------------------------------------------
if [ "$action" = revoke-grant ]; then
  case "$revoke_id" in *[!0-9a-f]*) echo "a grant id is 12 hex characters, got: $revoke_id" >&2; exit 2 ;; esac
  if [ ! -f "$grants" ] || ! grep -Eq "^\|[[:space:]]*${revoke_id}[[:space:]]*\|" "$grants"; then
    echo "refused: $slug holds no delegation $revoke_id (docs/handoffs/$slug/gate-delegations.md) — a grant is one plan's" >&2; exit 1
  fi
  tmp="$grants.tmp.$$"
  GD_ID="$revoke_id" GD_MARK="$now by $by ($door)" awk '
    function trim(s){ sub(/^[ \t]+/,"",s); sub(/[ \t]+$/,"",s); return s }
    BEGIN { id = ENVIRON["GD_ID"]; mark = ENVIRON["GD_MARK"]; state = "absent" }
    /^[[:space:]]*\|/ {
      n = split($0, c, "|")
      if (trim(c[2]) == id && n >= 12) {
        if (trim(c[11]) != "" && trim(c[11]) != "-") { state = "already"; print; next }
        out = "|"; for (i = 2; i <= 10; i++) out = out " " trim(c[i]) " |"
        print out " " mark " |"; state = "revoked"; next
      }
    }
    { print }
    END { print state > "/dev/stderr" }
  ' "$grants" > "$tmp" 2>"$tmp.state"
  state="$(cat "$tmp.state")"; rm -f "$tmp.state"
  if [ "$state" = absent ]; then
    rm -f "$tmp"; echo "refused: delegation $revoke_id's row in docs/handoffs/$slug/gate-delegations.md is not a grant row" >&2; exit 1
  fi
  if [ "$state" = revoked ]; then
    mv "$tmp" "$grants"
    echo "revoked: $slug delegation $revoke_id by $by on $now (the $door door)  ->  $grants"
  else
    rm -f "$tmp"
    echo "already revoked: $slug delegation $revoke_id  ->  $grants"
  fi
  exit 0
fi

# ---- A phase's approval ------------------------------------------------------
# The note's one limit, in characters (code points, whatever the locale): every
# byte that is not a UTF-8 continuation byte starts one.
nchars() { printf '%s' "$1" | LC_ALL=C tr -d '\200-\277' | wc -c | tr -d ' '; }
[ "$note" != "-" ] || note=""
# A note of nothing but blanks is no note.
[ -n "$(printf '%s' "$note" | tr -d ' \r\n\t')" ] || note=""
if [ -n "$note" ]; then
  len="$(nchars "$note")"
  if [ "$len" -gt "$GATE_NOTE_MAX" ]; then
    printf 'refused: the note is %s characters, over the limit of %s (GATE_NOTE_MAX, scripts/gates.env) — nothing was written.\nShorten it; a note is never cut.\n' "$len" "$GATE_NOTE_MAX" >&2
    exit 2
  fi
fi

if [ -n "$delegation" ]; then
  # A delegate's approval: the grant is read through the engine, which reads it
  # again wherever the clearance is read.
  if [ -n "$lane" ]; then
    {
      printf 'refused (gate.delegation-refused): a lane of a run never acts as a delegate, whatever --by names ("%s").\n' "$by"
      printf 'A delegate presses through the console, or runs this from a session that is not a run'\''s lane.\n'
      printf 'Unattended, hand off and declare what the gate needs —\n'
      printf '    phase-outcome.sh %s %s needs-human --needs gates --reason "<what the gate needs>"\n' "$slug" "$phase"
    } >&2
    exit 1
  fi
  case "$delegation" in *[!0-9a-f]*) echo "a grant id is 12 hex characters, got: $delegation" >&2; exit 2 ;; esac
  if ! rows="$(DOCS_ROOT="$DOCS_ROOT" "$SCRIPT_DIR/phase-graph.sh" "$slug" --gate-delegations "$phase" 2>/dev/null)"; then
    printf 'refused (gate.delegation-refused): the delegations of %s could not be read — never read as delegated.\n' "$slug" >&2
    exit 1
  fi
  row="$(printf '%s\n' "$rows" | awk -F'\t' -v id="$delegation" '$1 == id' | head -1)"
  why=""
  if [ -z "$row" ]; then
    why="$slug holds no delegation $delegation — a grant is one plan's"
  else
    g_delegate="$(printf '%s\n' "$row" | cut -f2)"; g_state="$(printf '%s\n' "$row" | cut -f11)"
    g_why="$(printf '%s\n' "$row" | cut -f12)"; g_scope="$(printf '%s\n' "$row" | cut -f13)"
    if [ "$g_state" != live ]; then why="delegation $delegation is $g_state — $g_why"
    elif [ "$g_delegate" != "$by" ]; then why="\"$by\" is not the delegate delegation $delegation names ($g_delegate)"
    elif [ "$g_scope" != yes ]; then why="delegation $delegation does not reach phase $phase: $g_scope"
    fi
  fi
  if [ -n "$why" ]; then
    printf 'refused (gate.delegation-refused): %s. The gate stays shut.\n' "$why" >&2
    exit 1
  fi
  door="delegated:$delegation"
elif [ "$verdict" = yes ]; then
  # A manual gate is a person's. The kind is the engine's answer, and a read that
  # fails is treated as manual — the safe side of a person's gate.
  kind="$(DOCS_ROOT="$DOCS_ROOT" "$SCRIPT_DIR/phase-graph.sh" "$slug" --gate-kind "$phase" 2>/dev/null)" || kind="human"
  if [ "$kind" = human ]; then
    automatic=""
    if automatic_name "$by"; then automatic="yes"; fi
    if [ -n "$automatic" ] || { [ "$door" != console ] && [ "$door" != terminal ]; }; then
      {
        if [ -n "$automatic" ]; then
          printf 'refused: phase %s of %s has a MANUAL gate — a person'\''s to clear — and "%s" names an automatic approver.\n' "$phase" "$slug" "$by"
        else
          printf 'refused: phase %s of %s has a MANUAL gate — a person'\''s to clear — and this approval comes through the %s door, not a person'\''s.\n' "$phase" "$slug" "$door"
        fi
        printf 'A person approves it on the console'\''s Gate card (plan → phase %s → Approve), or runs this in their own terminal:\n' "$phase"
        printf '    gate-approve.sh %s %s --by "<your name>" --note "<what was done>"\n' "$slug" "$phase"
        printf 'An unattended session never clears a manual gate: hand off and declare what the gate needs —\n'
        printf '    phase-outcome.sh %s %s needs-human --needs gates --reason "<what the gate needs>"\n' "$slug" "$phase"
      } >&2
      exit 1
    fi
  fi
fi

# The row's day. A delegate's row is dated in UTC, the clock its grant keeps,
# so the engine's "recorded while the grant was live" reads one calendar.
if [ -n "$delegation" ]; then today="${PE_TODAY:-${now%%T*}}"; else today="${PE_TODAY:-$(date +%F)}"; fi
today="$(printf '%s' "$today" | tr -d '|' | tr '\r\n\t' '   ' | cut -c1-32)"

mkdir -p "$dir"
f="$dir/gate-status.md"
notes_dir="$dir/gate-notes"
note_name="phase-$(printf '%02d' "$((10#$phase))").md"
note_file="$notes_dir/$note_name"

# The Note cell: the note itself when it is one short line, else a one-line
# lead of at most 120 characters that names the file holding it whole.
cell="-"
if [ -n "$note" ]; then
  flat="$(printf '%s' "$note" | LC_ALL=C tr '\r\n\t|' '    ' | LC_ALL=C sed 's/  */ /g; s/^ //; s/ *$//')"
  if [ "$flat" = "$note" ] && [ "$(nchars "$note")" -le 120 ]; then
    cell="$note"
  else
    lead="$(printf '%s' "$flat" | LC_ALL=C awk -v n=120 '
      { s = s (NR > 1 ? " " : "") $0 }
      END {
        out = ""; c = 0; L = length(s)
        for (i = 1; i <= L; i++) {
          b = substr(s, i, 1)
          if (b < "\200" || b > "\277") { c++; if (c > n) { cut = 1; break } }
          out = out b
        }
        printf "%s%s", out, (cut ? "…" : "")
      }')"
    cell="${lead:+$lead }(whole note: gate-notes/$note_name)"
  fi
fi

if [ ! -f "$f" ]; then
  {
    printf '# Gate approvals — %s\n\n' "$slug"
    printf 'Per-phase gate clearances recorded by phased-execution'\''s gate step (the console'\''s\n'
    printf 'Gate card, an AI session that verified the conditions, or gate-approve.sh by hand).\n'
    printf 'The engine reads the "Approved" column: a `yes` row clears that phase'\''s gate —\n'
    printf 'every kind — so the phase can start; `revoked` restores the gate. A MANUAL gate is\n'
    printf 'cleared only by a row whose "Door" is a person'\''s (`console` or `terminal`), or a\n'
    printf 'delegate'\''s (`delegated:<grant id>`, gate-delegations.md) while its grant stands. A\n'
    printf 'note is kept whole in gate-notes/phase-NN.md. This is NOT the QA table: it\n'
    printf 'deliberately lives apart from test-status.md, whose very existence switches QA\n'
    printf 'gating on.\n\n'
    printf '## Gate approvals\n\n| Phase | Approved | By | Date | Note | Door |\n|------:|----------|----|------|------|------|\n'
  } > "$f"
fi

# The note's file first, then the row: one per phase, the current row's note.
if [ -n "$note" ]; then
  mkdir -p "$notes_dir"
  printf '%s' "$note" > "$note_file.tmp.$$" && mv "$note_file.tmp.$$" "$note_file"
else
  rm -f "$note_file"
fi

# Upsert the row for this phase: replace in place if present, else append to the
# (contiguous, end-of-file) table. A table written before the Door column gains
# it here — its header and separator widened once, its older rows kept as they
# are (no door named: they clear no manual gate).
tmp="$f.tmp.$$"
# The cells reach awk through ENVIRON, never `-v`: awk decodes escapes in a
# `-v` value, so a note carrying the two characters `\n` (or `\174`, a pipe)
# would print a real newline and a forged row — another phase, a person's door
# (control-tower phase 107). ENVIRON values arrive verbatim.
GA_PHASE="$phase" GA_VERDICT="$verdict" GA_WHO="$by" GA_DATE="$today" GA_NOTE="$cell" GA_DOOR="$door" awk '
  function trim(s){ sub(/^[ \t]+/,"",s); sub(/[ \t]+$/,"",s); return s }
  BEGIN{
    ph=ENVIRON["GA_PHASE"]; v=ENVIRON["GA_VERDICT"]; who=ENVIRON["GA_WHO"]
    d=ENVIRON["GA_DATE"]; note=ENVIRON["GA_NOTE"]; door=ENVIRON["GA_DOOR"]
    done=0; widen=0
  }
  {
    if ($0 ~ /^[[:space:]]*\|/) {
      n=split($0, c, "|"); cell=trim(c[2]); gsub(/[*`]/,"",cell)
      if (tolower(cell) == "phase" && $0 !~ /\|[[:space:]]*Door[[:space:]]*\|/) {
        sub(/[[:space:]]*$/, ""); print $0 " Door |"; widen=1; next
      }
      if (widen && cell ~ /^:?-+:?$/) { sub(/[[:space:]]*$/, ""); print $0 "------|"; widen=0; next }
      widen=0
      if (cell == ph) { printf "| %s | %s | %s | %s | %s | %s |\n", ph, v, who, d, note, door; done=1; next }
    }
    print
  }
  END{ if (!done) printf "| %s | %s | %s | %s | %s | %s |\n", ph, v, who, d, note, door }
' "$f" > "$tmp" && mv "$tmp" "$f"

shown="the $door door"
case "$door" in delegated:*) shown="delegation ${door#delegated:}" ;; esac
if [ "$verdict" = yes ]; then
  echo "approved: $slug phase $phase by $by on $today ($shown)  ->  $f${note:+ (note: gate-notes/$note_name)}"
else
  echo "revoked: $slug phase $phase by $by on $today ($shown)  ->  $f"
fi
exit 0
