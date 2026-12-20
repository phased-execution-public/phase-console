#!/usr/bin/env bash
# Deterministic test entrypoint for the phased-execution skill.
# Runs the bats unit + integration suites (scripts under test execute under
# /bin/bash 3.2 via the test helper). Optional shellcheck lint if available.
#
# It prints a summary, not the suites (measured-console phase 6, the audit's
# A4 — a session pays for every line it reads): per section its counts and the
# `not ok` line of each failing test, and on red the path of the log that holds
# everything — shellcheck's findings and both suites' full TAP. The log lives
# under ${TMPDIR:-/tmp}, never in the tree, and is removed when all is green.
# Exit status is unchanged: 0 green, 1 any section red, 127 without bats.
#
# A section runs as RUN_TESTS_JOBS (default 4) bats processes at once, its files
# dealt by size so no shard waits on another (measured-console phase 7, the
# audit's C1). Not `bats --jobs`: that needs GNU parallel, which a stock
# macOS has not, and a gate that needs an extra install is a gate nobody runs.
# RUN_TESTS_JOBS=1 is one bats over the directory, as before.
#
# RUN_TESTS_ONLY="<file> …" runs those .bats files alone, as one section named
# `selected` (measured-console phase 15): the phase tier's selected form of this
# line (scripts/verify-select.env). Paths are relative to the repository root.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
JOBS="${RUN_TESTS_JOBS:-4}"
# Read once and taken out of the environment: the suites below run run-tests.sh
# themselves (gates.bats), and a selection must never reach a nested run.
ONLY="${RUN_TESTS_ONLY:-}"
unset RUN_TESTS_ONLY
case "$JOBS" in ''|*[!0-9]*|0) JOBS=1 ;; esac

if ! command -v bats >/dev/null 2>&1; then
  cat >&2 <<'MSG'
ERROR: bats-core is not installed (required to run the test suite).
  macOS:  brew install bats-core
  npm:    npm install -g bats
Then re-run: tests/run-tests.sh
MSG
  exit 127
fi

# A session Phase Console supervises runs this with the console's variables
# exported — the run's owner, lock mirror, channel files and issue policy — and
# each of them steers a script under test (#230: a planted PE_ISSUES_SOURCE
# turned three issue-policy tests red). So every PE_* variable, and DOCS_ROOT,
# leaves the environment before bats starts, and the names are printed: a test
# sets what it needs, and nothing a session carries leaks in.
scrubbed=""
for name in $(compgen -e); do
  case "$name" in
    PE_*|DOCS_ROOT) unset "$name"; scrubbed="$scrubbed $name" ;;
  esac
done
if [ -n "$scrubbed" ]; then
  echo "== environment: scrubbed${scrubbed} =="
else
  echo "== environment: no PE_* or DOCS_ROOT to scrub =="
fi

fail=0
TMP_BASE="${TMPDIR:-/tmp}"
LOG_DIR="$(mktemp -d "${TMP_BASE%/}/phase-console-run-tests.XXXXXX")"
LOG="$LOG_DIR/run-tests.log"
: > "$LOG"
# How many failing tests a section names here; the rest are in the log.
NAME_CAP=30

# section_summary <title> <tap-file> <rc> — one counts line, then each failing
# test's `not ok` line (capped), from a bats --tap stream.
section_summary() {
  awk -v title="$1" -v rc="$3" -v cap="$NAME_CAP" '
    /^ok [0-9]+/ { if ($0 ~ /# [Ss][Kk][Ii][Pp]/) skipped++; else ok++; next }
    /^not ok [0-9]+/ { bad++; if (bad <= cap) names[bad] = $0; next }
    END {
      printf "== %s: %d ok, %d not ok, %d skipped ==\n", title, ok, bad, skipped
      for (i = 1; i <= bad && i <= cap; i++) print names[i]
      if (bad > cap) printf "… and %d more not ok (the log has them all)\n", bad - cap
      if (rc != 0 && bad == 0) printf "%s exited %s naming no failing test — read the log\n", title, rc
    }' "$2"
}

# shard_files <jobs> <file>… — one line per shard, its files space-separated:
# largest file first, each to the shard holding the fewest bytes so far.
shard_files() {
  local jobs=$1; shift
  local f
  for f in "$@"; do printf '%s %s\n' "$(wc -c < "$f" | tr -d ' ')" "$f"; done \
    | sort -rn | awk -v jobs="$jobs" '
      { best = 1; for (i = 2; i <= jobs; i++) if (load[i] < load[best]) best = i
        load[best] += $1; files[best] = files[best] (files[best] == "" ? "" : " ") $2 }
      END { for (i = 1; i <= jobs; i++) if (files[i] != "") print files[i] }'
}

# run_section <title> <dir> — bats over one directory, its TAP into the log.
run_section() {
  local title=$1 tap="$LOG_DIR/$1.tap" rc=0 files=() n=0 shard pids="" pid
  local f
  if [ "$#" -gt 2 ]; then
    shift 2; for f in "$@"; do [ -f "$f" ] && files+=("$f"); done
  else
    for f in "$2"/*.bats; do [ -f "$f" ] && files+=("$f"); done
  fi
  if [ "${#files[@]}" -eq 0 ]; then
    : > "$tap"
  elif [ "$JOBS" -le 1 ] || [ "${#files[@]}" -le 1 ]; then
    bats --tap "${files[@]}" > "$tap" 2>&1 || rc=$?
  else
    # Word-split on purpose: a shard line is its files, and no test file's name holds a space.
    while IFS= read -r shard; do
      n=$((n + 1))
      # shellcheck disable=SC2086
      bats --tap $shard > "$tap.$n" 2>&1 &
      pids="$pids $!"
    done < <(shard_files "$JOBS" "${files[@]}")
    for pid in $pids; do wait "$pid" || rc=1; done
    : > "$tap"
    local k=1; while [ "$k" -le "$n" ]; do cat "$tap.$k" >> "$tap"; rm -f "$tap.$k"; k=$((k + 1)); done
  fi
  { echo "== $title =="; cat "$tap"; } >> "$LOG"
  section_summary "$title" "$tap" "$rc"
  rm -f "$tap"
  [ "$rc" -eq 0 ] || fail=1
}

if command -v shellcheck >/dev/null 2>&1; then
  # -e SC1090/SC1091: dynamic 'source' paths are intentional. --severity=warning
  # drops info/style noise (intentional literal-backtick printf + word-split lists).
  sc_rc=0
  shellcheck -x -e SC1090,SC1091 --severity=warning "$HERE"/../scripts/*.sh > "$LOG_DIR/shellcheck.out" 2>&1 || sc_rc=$?
  { echo "== shellcheck =="; cat "$LOG_DIR/shellcheck.out"; } >> "$LOG"
  if [ "$sc_rc" -eq 0 ]; then
    echo "== shellcheck: clean =="
  else
    fail=1
    echo "== shellcheck: $(grep -c '^In ' "$LOG_DIR/shellcheck.out" || true) finding(s) in $(grep '^In ' "$LOG_DIR/shellcheck.out" | awk '{print $2}' | sort -u | wc -l | tr -d ' ') file(s) =="
  fi
  rm -f "$LOG_DIR/shellcheck.out"
else
  echo "== shellcheck (skipped — not installed) =="
fi

# The bare-! guard (#678, SC2314): under bats a bare `! cmd` line is DEAD —
# errexit is suspended for an inverted status, so the line can never fail its
# test. `run ! cmd` or `! cmd || false` can. The one shape that still fails
# its test is a test's LAST line (its status IS the test's), so that alone is
# allowed. Run always, with or without shellcheck: it is pure awk.
guard_bare_bangs() {
  local bad=0 findings=""
  local f
  for f in "$HERE"/unit/*.bats "$HERE"/integration/*.bats; do
    [ -f "$f" ] || continue
    findings="$findings
$(awk -v file="$f" '
      BEGIN { pending = 0 }
      {
        if (pending) {
          if ($0 !~ /^[[:space:]]*$/ && $0 !~ /^[[:space:]]*\}/) {
            print file ":" pendingline ": a bare `! cmd` line is dead under bats (SC2314) — write `run ! cmd`, or end the line in `|| false`"
            bad = 1
          }
          if ($0 !~ /^[[:space:]]*$/) pending = 0
        }
        if ($0 ~ /^[[:space:]]*! [^|]/ && $0 !~ /\|\|/) { pending = 1; pendingline = NR }
      }
      END { exit bad }
    ' "$f")" || bad=1
  done
  if [ "$bad" -ne 0 ]; then
    fail=1
    echo "== bare ! assertions =="
    printf '%s\n' "$findings" | sed '/^$/d'
  else
    echo "== bare ! assertions: clean =="
  fi
}
guard_bare_bangs

# The bare-[[ guard (#752): bash before 4.1 never lets a failed `[[ … ]]` or
# `(( … ))` trip errexit, so under bats on macOS /bin/bash 3.2 one can fail its
# test only as the test's LAST command (its status IS the test's), and `bats`
# runs on whichever bash is first on PATH. Anywhere else it ends in `|| false`.
# The awk reads each file as bash does: quotes, comments, heredocs, `$( )`, the
# conditions of if/while/until (not assertions), `;` and `&&`/`||` lists, so it
# names the `[[` of `x; [[ … ]]` and of `x || [[ … ]]` too, and a `[[` in a
# loop, a group or an if body. Pure awk, run always, like the bare-! guard.
guard_bare_brackets() {
  local bad=0 findings=""
  local f
  for f in "$HERE"/unit/*.bats "$HERE"/integration/*.bats "$HERE"/helpers/*.bash; do
    [ -f "$f" ] || continue
    findings="$findings
$(awk -v file="$f" '
      function flag(ln) {
        print file ":" ln ": a bare `[[ … ]]` or `(( … ))` that does not end its test is dead under bats on /bin/bash 3.2 (#752) — end it in `|| false`"
        bad = 1
      }
      # A command starts: a [[ ]] waiting on it ended its test only if this
      # command is the } that closes a function body.
      function resolve(w) {
        if (pend && !(w == "}" && bs[bsp] == "fn")) flag(pend)
        pend = 0
      }
      # An and-or list ends: a [[ ]] that was its last command waits.
      function endlist() { if (lastb) pend = lastb; lastb = 0; cs = 1; needcmd = 0; neg = 0 }
      function wordstart(w) {
        if (redir) { redir = 0; return }
        if (!cs) { if (fnhdr && w == "{") { bs[++bsp] = "fn"; fnhdr = 0; cs = 1 }; return }
        resolve(w); needcmd = 0
        if (w == "!") { neg = 1; return }
        if (w == "if" || w == "elif" || w == "while" || w == "until") { cond = 1; return }
        if (w == "then" || w == "do") { cond = 0; return }
        if (w == "else") return
        if (w == "{") { bs[++bsp] = fnhdr ? "fn" : "grp"; fnhdr = 0; return }
        cs = 0; fnname = 0
        if (w == "}") { if (bsp) bsp--; return }
        if (w == "[[") { lastb = (cond || neg) ? 0 : NR; neg = 0; inb = 1; return }
        neg = 0; lastb = 0
        if (w == "@test" || w == "function") fnhdr = 1
        else if (w != "" && w !~ /=/) fnname = 1
      }
      # A heredoc operator at line[i]: queue its delimiter, return the index past it.
      function heredoc(i,   j, dash, rest, d) {
        j = i + 2; dash = 0
        if (substr(line, j, 1) == "-") { dash = 1; j++ }
        while (substr(line, j, 1) ~ /[ \t]/) j++
        rest = substr(line, j)
        if (match(rest, "^" sq "[^" sq "]*" sq) || match(rest, /^"[^"]*"/)) d = substr(rest, 2, RLENGTH - 2)
        else if (match(rest, /^\\?[A-Za-z_][A-Za-z0-9_]*/)) { d = substr(rest, 1, RLENGTH); sub(/^\\/, "", d) }
        else return i + 2
        hdd[++nhd] = d; hds[nhd] = dash
        return j + RLENGTH
      }
      # A quote, a backtick, $( or an ANSI-C quote opens a context: S single, A ANSI-C, D double,
      # B backtick, P ( ) or $( ). Inside one nothing is a command of the test.
      function opens(i,   c, c2) {
        c = substr(line, i, 1); c2 = substr(line, i + 1, 1)
        if (c == sq) { ctx[++sp] = "S"; return 1 }
        if (c == "\"") { ctx[++sp] = "D"; return 1 }
        if (c == "`") { ctx[++sp] = "B"; return 1 }
        if (c == "$" && c2 == "(") { ctx[++sp] = "P"; return 2 }
        if (c == "$" && c2 == sq) { ctx[++sp] = "A"; return 2 }
        return 0
      }
      BEGIN { sq = sprintf("%c", 39); plain = "^[^ \t;&|()<>" sq "\"`\\\\$]+"; cs = 1 }
      {
        if (hd) {
          l = $0
          if (hds[hd]) sub(/^\t+/, "", l)
          if (l == hdd[hd]) { if (hd < nhd) hd++; else { hd = 0; nhd = 0 } }
          next
        }
        line = $0; n = length(line); i = 1; cont = 0
        while (i <= n) {
          c = substr(line, i, 1); t = ctx[sp]
          if (t == "S") { k = index(substr(line, i), sq); if (k) { sp--; i += k } else i = n + 1; continue }
          if (t == "A" || t == "B") {
            if (c == "\\") i += 2
            else { if ((t == "A" && c == sq) || (t == "B" && c == "`")) sp--; i++ }
            continue
          }
          if (t == "D") {
            if (match(substr(line, i), /^[^\\"$`]+/)) { i += RLENGTH; continue }
            if (c == "\\") { i += 2; continue }
            if (c == "\"") { sp--; i++; continue }
            if (c == "`") ctx[++sp] = "B"
            else if (c == "$" && substr(line, i + 1, 1) == "(") { ctx[++sp] = "P"; i++ }
            i++; continue
          }
          if (t == "P") {
            if (c == "\\") { i += 2; continue }
            if (k = opens(i)) { i += k; continue }
            if (c == "(") { ctx[++sp] = "P"; i++; continue }
            if (c == ")") { sp--; i++; continue }
            if (c == "#" && (i == 1 || substr(line, i - 1, 1) ~ /[ \t;&|()<>]/)) break
            if (substr(line, i, 3) == "<<<") { i += 3; continue }
            if (substr(line, i, 2) == "<<") { i = heredoc(i); continue }
            i++; continue
          }
          if (c == " " || c == "\t") { inword = 0; i++; continue }
          if (inb) {   # inside [[ … ]]: only its quotes and its closing ]] count
            if (!inword && substr(line, i, 2) == "]]" && (i + 2 > n || substr(line, i + 2, 1) ~ /[ \t;&|)<>]/)) { inb = 0; inword = 1; i += 2; continue }
            inword = 1
            if (c == "\\") { i += 2; continue }
            k = opens(i); i += k ? k : 1; continue
          }
          if (c == "#" && !inword) break
          two = substr(line, i, 2)
          if (two == "&&" || two == "||" || c == "|") { lastb = 0; needcmd = 1; cs = 1; inword = 0; i += (two == "&&" || two == "||" || two == "|&") ? 2 : 1; continue }
          if (two == ";;") { endlist(); resolve(";;"); inword = 0; i += 2; continue }
          if (c == ";" || (c == "&" && two != "&>")) { endlist(); inword = 0; i++; continue }
          if (c == "(") {
            inword = 0
            if (cs) {
              resolve("("); needcmd = 0; cs = 0
              if (two == "((") { lastb = (cond || neg) ? 0 : NR; ctx[++sp] = "P"; ctx[++sp] = "P"; i += 2 }
              else { lastb = 0; ctx[++sp] = "P"; i++ }
              neg = 0; continue
            }
            if (fnname && match(substr(line, i), /^\([ \t]*\)/)) { fnhdr = 1; fnname = 0; cs = 1; i += RLENGTH; continue }
            ctx[++sp] = "P"; i++; continue
          }
          if (c == ")") { cs = 1; inword = 0; i++; continue }
          if (c == "<" || c == ">" || two == "&>") {
            inword = 0
            if (substr(line, i, 3) == "<<<") { i += 3; redir = 1; continue }
            if (two == "<<") { i = heredoc(i); continue }
            i++; while (substr(line, i, 1) ~ /[<>&|]/) i++
            redir = 1; continue
          }
          if (c == "\\" && i == n) { cont = 1; break }
          if (!inword) {
            w = ""
            if (match(substr(line, i), plain) && (i + RLENGTH > n || substr(line, i + RLENGTH, 1) ~ /[ \t;&|()<>]/)) w = substr(line, i, RLENGTH)
            wordstart(w); inword = 1
          }
          if (c == "\\") { i += 2; continue }
          if (k = opens(i)) { i += k; continue }
          if (match(substr(line, i), plain)) i += RLENGTH; else i++
        }
        if (sp == 0 && !inb && !cont) { inword = 0; if (!needcmd) endlist() }
        if (nhd && !hd) hd = 1
      }
      END { exit bad }
    ' "$f")" || bad=1
  done
  if [ "$bad" -ne 0 ]; then
    fail=1
    echo "== bare [[ ]] assertions =="
    printf '%s\n' "$findings" | sed '/^$/d'
  else
    echo "== bare [[ ]] assertions: clean =="
  fi
}
guard_bare_brackets

if [ -n "$ONLY" ]; then
  only=()
  for f in $ONLY; do
    case "$f" in /*) ;; *) f="$HERE/../$f" ;; esac
    [ -f "$f" ] || { echo "run-tests: RUN_TESTS_ONLY names $f, which is not a file" >&2; exit 2; }
    only+=("$f")
  done
  run_section selected "$HERE" "${only[@]}"
else
  run_section unit "$HERE/unit"
  run_section integration "$HERE/integration"
fi

if [ "$fail" -eq 0 ]; then
  echo "ALL GREEN"
  rm -rf "$LOG_DIR"
else
  echo "FAILURES ABOVE — the whole output: $LOG"
fi
exit "$fail"
