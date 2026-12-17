#!/usr/bin/env bats
# gate-approve.sh + the engine's approval short-circuit: an approved row in
# docs/handoffs/<slug>/gate-status.md clears --gate-status for EVERY gate kind
# (human, ai, auto — the operator's override, like a QA waiver); revoke restores
# the gate; and the sidecar must never flip QA gating on (it is deliberately a
# different file from test-status.md). Also pins the category-aware boot prompt.
load ../helpers/test_helper

@test "gate-approve: records an approval and the manual gate clears" {
  setup_docs gatecheck gatecheck
  run pg gatecheck --gate-status 5
  [ "$status" -ne 0 ]
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by tester --note "did the steps"
  [ "$status" -eq 0 ]
  assert_contains "$output" "approved: gatecheck phase 5 by tester on 2026-01-03"
  [ -f "$DOCS_ROOT/docs/handoffs/gatecheck/gate-status.md" ]
  run pg gatecheck --gate-status 5
  [ "$status" -eq 0 ]
  assert_contains "$output" "clear (approved by tester on 2026-01-03)"
}

@test "gate-approve: clears ai and auto gates too (operator override)" {
  setup_docs gatecheck gatecheck
  run pg gatecheck --gate-status 10
  [ "$status" -ne 0 ]
  assert_contains "$output" "ai:"
  PE_TODAY=2026-01-03 run gate_approve gatecheck 10 --by op
  run pg gatecheck --gate-status 10
  [ "$status" -eq 0 ]
  assert_contains "$output" "approved by op"
  PE_TODAY=2026-01-03 run gate_approve gatecheck 2 --by op --note "window waived"
  run pg gatecheck --gate-status 2
  [ "$status" -eq 0 ]
  assert_contains "$output" "approved by op"
}

@test "gate-approve: an OVERDUE deadline clears once approved" {
  setup_docs gatecheck gatecheck
  run pg gatecheck --gate-status 8
  [ "$status" -ne 0 ]
  assert_contains "$output" "OVERDUE"
  PE_TODAY=2026-01-03 run gate_approve gatecheck 8 --by op
  run pg gatecheck --gate-status 8
  [ "$status" -eq 0 ]
}

@test "gate-approve: revoke restores the gate" {
  setup_docs gatecheck gatecheck
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by tester
  run pg gatecheck --gate-status 5
  [ "$status" -eq 0 ]
  PE_TODAY=2026-01-04 run gate_approve gatecheck 5 --revoke --by tester
  assert_contains "$output" "revoked: gatecheck phase 5"
  run pg gatecheck --gate-status 5
  [ "$status" -ne 0 ]
  assert_contains "$output" "manual"
}

@test "gate-approve: upsert is idempotent — one row per phase, last write wins" {
  setup_docs gatecheck gatecheck
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by first
  PE_TODAY=2026-01-04 run gate_approve_console gatecheck 5 --by second
  n="$(grep -c '^| 5 |' "$DOCS_ROOT/docs/handoffs/gatecheck/gate-status.md")"
  [ "$n" -eq 1 ]
  run pg gatecheck --gate-status 5
  assert_contains "$output" "approved by second on 2026-01-04"
}

@test "gate-approve: the sidecar never flips QA gating on" {
  setup_docs gatecheck gatecheck
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by tester
  run pg gatecheck --qa-mode
  [ "$output" = "off" ]
}

@test "gate-approve: an approved but ungated phase still answers clear (no gate)" {
  setup_docs gatecheck gatecheck
  PE_TODAY=2026-01-03 run gate_approve gatecheck 1 --by tester
  run pg gatecheck --gate-status 1
  [ "$status" -eq 0 ]
  assert_contains "$output" "clear (no gate)"
}

@test "gate-approve: the board shows kind and approval" {
  setup_docs gatecheck gatecheck
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by tester
  run pg gatecheck
  assert_contains "$output" "GATED·human ✓approved"
  assert_contains "$output" "GATED·ai"
  assert_contains "$output" "GATED·auto"
}

@test "boot-prompt: an ai gate carries the FULL multi-line conditions and the clearance command" {
  setup_docs gatecheck gatecheck
  run pg gatecheck --boot-prompt 10
  [ "$status" -eq 0 ]
  assert_contains "$output" "GATED phase (ai-clearable)"
  assert_contains "$output" "seventh condition"
  assert_contains "$output" "gate-approve.sh gatecheck 10"
  assert_contains "$output" "commit + push"
}

@test "boot-prompt: a human gate says STOP and points at the console Gate card" {
  setup_docs gatecheck gatecheck
  run pg gatecheck --boot-prompt 5
  assert_contains "$output" "GATED phase (human)"
  assert_contains "$output" "Gate card"
  assert_contains "$output" "Do NOT implement"
}

@test "boot-prompt: an approved gate says proceed" {
  setup_docs gatecheck gatecheck
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by tester
  run pg gatecheck --boot-prompt 5
  assert_contains "$output" "already approved by tester"
  refute_contains "$output" "Do NOT implement"
}

@test "boot-prompt: an auto gate surfaces the live verdict without executing cmd gates" {
  setup_docs gatecheck gatecheck
  run pg gatecheck --boot-prompt 2
  assert_contains "$output" "GATED phase (auto-checked)"
  assert_contains "$output" "blocked: opens on 2099-01-01"
  # a cmd gate's boot prompt must NEVER execute the command, even if the caller
  # exported the opt-in — the prompt is generated on page views too
  PHASE_EXEC_GATES=1 run pg gatecheck --boot-prompt 9
  assert_contains "$output" "cmd gate not executed"
}

# --- a manual gate is a person's (control-tower phase 107, #174) -------------
# An unattended session cleared a MANUAL gate as `ai-session-delegated` and then
# changed production data. The approver's NAME is free text the session fills
# in, so it is never the witness: gate-approve.sh names the DOOR it was invoked
# through from its own environment — `console` (the console's Gate card, a
# phone's Approve, a confirmed chat act), `terminal` (a person's shell, stdin a
# tty), `session` (any session marker) or `script` (anything else) — refuses a
# manual gate from a door that is not a person's, and records the door in the
# row; --gate-status honours a manual row only when a person's door wrote it.

gate_file() { printf '%s' "$DOCS_ROOT/docs/handoffs/gatecheck/gate-status.md"; }

# A gate-status.md written by hand, as a session (or an older script) could.
# usage: hand_rows <row>…   (rows WITHOUT a Door cell get the five-column header)
hand_rows() {
  local f header
  f="$(gate_file)"
  mkdir -p "$(dirname "$f")"
  header='| Phase | Approved | By | Date | Note |\n|------:|----------|----|------|------|'
  case "$1" in *'|'*'|'*'|'*'|'*'|'*'|'*'|'*) header='| Phase | Approved | By | Date | Note | Door |\n|------:|----------|----|------|------|------|' ;; esac
  { printf '# Gate approvals — gatecheck\n\n## Gate approvals\n\n'; printf "$header\n"; printf '%s\n' "$@"; } > "$f"
}

@test "#174: a manual gate refuses an approval from an unattended session, whatever --by says" {
  setup_docs gatecheck gatecheck
  PE_OWNER=autopilot/r1 PE_TODAY=2026-01-03 run gate_approve gatecheck 5 --by "mobin (operator)" --note "the owner granted all permissions"
  [ "$status" -eq 1 ]
  assert_contains "$output" "manual"
  assert_contains "$output" "Gate card"
  assert_contains "$output" "needs-human --needs gates"
  ! grep -q '^| 5 |' "$(gate_file)" 2>/dev/null || false
  run pg gatecheck --gate-status 5
  [ "$status" -eq 1 ]
  assert_contains "$output" "manual: ops sign-off before launch"
}

@test "#174: every session marker is an unattended door, and a session cannot borrow the console's" {
  setup_docs gatecheck gatecheck
  PE_OUTCOME_FILE="$BATS_TEST_TMPDIR/o.json" run gate_approve gatecheck 5 --by op
  [ "$status" -eq 1 ]
  PE_SESSION_KIND=author run gate_approve gatecheck 5 --by op
  [ "$status" -eq 1 ]
  CLAUDECODE=1 run gate_approve gatecheck 5 --by op
  [ "$status" -eq 1 ]
  PE_OWNER=console/mcp-probe run gate_approve gatecheck 5 --by op
  [ "$status" -eq 1 ]
  PE_OWNER=autopilot/r1 PE_GATE_DOOR=console run gate_approve gatecheck 5 --by op
  [ "$status" -eq 1 ]
  CLAUDECODE=1 PE_GATE_DOOR=console run gate_approve gatecheck 5 --by op
  [ "$status" -eq 1 ]
  run pg gatecheck --gate-status 5
  [ "$status" -eq 1 ]
}

@test "#174: an ai-* or automatic approver never clears a manual gate, even through the console's door" {
  setup_docs gatecheck gatecheck
  for who in ai-session-delegated ai-session AI-Session autopilot/r1 console/mcp-probe; do
    run gate_approve_console gatecheck 5 --by "$who"
    [ "$status" -eq 1 ]
    assert_contains "$output" "$who"
  done
  run pg gatecheck --gate-status 5
  [ "$status" -eq 1 ]
}

@test "#174: a script with no person behind it — no terminal, no console door — is refused too" {
  setup_docs gatecheck gatecheck
  run gate_approve gatecheck 5 --by op
  [ "$status" -eq 1 ]
  assert_contains "$output" "script"
}

@test "#174: the console's door clears a manual gate, and the row names its door" {
  setup_docs gatecheck gatecheck
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by mobin
  [ "$status" -eq 0 ]
  grep -qx '| Phase | Approved | By | Date | Note | Door |' "$(gate_file)"
  grep -qx '| 5 | yes | mobin | 2026-01-03 | - | console |' "$(gate_file)"
  run pg gatecheck --gate-status 5
  [ "$status" -eq 0 ]
  [ "$output" = "clear (approved by mobin on 2026-01-03)" ]
}

@test "#174: a person's own terminal is a person's door" {
  command -v script >/dev/null 2>&1 || skip "no script(1) to give the run a terminal"
  setup_docs gatecheck gatecheck
  local cmd="DOCS_ROOT='$DOCS_ROOT' PE_TODAY=2026-01-03 /bin/bash '$PE_SCRIPTS/gate-approve.sh' gatecheck 5 --by mobin"
  # BSD script(1) takes `<file> <command…>`; util-linux takes `-c <command> <file>`.
  if script -q /dev/null true </dev/null >/dev/null 2>&1; then
    script -q /dev/null /bin/bash -c "$cmd" </dev/null >/dev/null 2>&1 || true
  else
    script -qec "$cmd" /dev/null </dev/null >/dev/null 2>&1 || true
  fi
  grep -qx '| 5 | yes | mobin | 2026-01-03 | - | terminal |' "$(gate_file)"
  run pg gatecheck --gate-status 5
  [ "$status" -eq 0 ]
}

@test "#174: an ai gate behaves as today — a session clears it, and its door is named" {
  setup_docs gatecheck gatecheck
  PE_OWNER=autopilot/r1 PE_TODAY=2026-01-03 run gate_approve gatecheck 10 --by ai-session --note "verified"
  [ "$status" -eq 0 ]
  grep -qx '| 10 | yes | ai-session | 2026-01-03 | verified | session |' "$(gate_file)"
  run pg gatecheck --gate-status 10
  [ "$status" -eq 0 ]
  # An auto gate's override is not a manual gate's either.
  PE_OWNER=autopilot/r1 PE_TODAY=2026-01-03 run gate_approve gatecheck 8 --by ai-session
  [ "$status" -eq 0 ]
}

@test "#174: a note or a name cannot write a row of its own — awk never decodes an escape in a cell" {
  setup_docs gatecheck gatecheck
  # A session may clear the ai gate (10). Its note spells a newline and a pipe
  # as escapes; awk would decode them in a `-v` value and print a SECOND row:
  # the manual gate (5), approved through a person's door.
  PE_OWNER=autopilot/r1 PE_TODAY=2026-01-03 run gate_approve gatecheck 10 --by 'ai\n| 5 | yes | mobin' \
    --note 'ok\n| 5 | yes | mobin | 2026-01-03 | - | terminal |\n'
  [ "$status" -eq 0 ]
  PE_OWNER=autopilot/r1 PE_TODAY=2026-01-03 run gate_approve gatecheck 10 --by ai-session \
    --note 'ok\012\174 5 \174 yes \174 mobin \174 2026-01-03 \174 - \174 terminal \174'
  [ "$status" -eq 0 ]
  run grep -c '^| 5 ' "$(gate_file)"
  [ "$output" = "0" ]
  # Every row is ONE line with its six cells, the escapes kept as text.
  run awk -F'|' '/^\| *[0-9]/ && NF != 8 { bad++ } END { print bad + 0 }' "$(gate_file)"
  [ "$output" = "0" ]
  grep -q 'ok\\012\\174 5' "$(gate_file)"
  run pg gatecheck --gate-status 5
  [ "$status" -ne 0 ]
}

@test "#174: anyone may REVOKE a manual gate's approval — closing a gate is never a person's privilege" {
  setup_docs gatecheck gatecheck
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by mobin
  run pg gatecheck --gate-status 5
  [ "$status" -eq 0 ]
  PE_OWNER=autopilot/r1 run gate_approve gatecheck 5 --revoke
  [ "$status" -eq 0 ]
  run pg gatecheck --gate-status 5
  [ "$status" -eq 1 ]
}

@test "#174: --gate-status ignores a manual row no person's door wrote — the By text is never the witness" {
  setup_docs gatecheck gatecheck
  # The legacy five-column row #174's session wrote, in its shape.
  hand_rows '| 5 | yes | ai-session-delegated | 2026-09-29 | the owner granted all permissions |'
  run pg gatecheck --gate-status 5
  [ "$status" -eq 1 ]
  assert_contains "$output" "manual: ops sign-off before launch"
  assert_contains "$output" "does not clear a manual gate"
  # A door-less row naming a person is no better: nothing says a person wrote it.
  hand_rows '| 5 | yes | mobin | 2026-09-29 | - |'
  run pg gatecheck --gate-status 5
  [ "$status" -eq 1 ]
  # Nor is a session's door or a script's, whatever name the row gives.
  for door in session script; do
    hand_rows "| 5 | yes | mobin | 2026-09-29 | - | $door |"
    run pg gatecheck --gate-status 5
    [ "$status" -eq 1 ]
    assert_contains "$output" "$door"
  done
  # A person's door is.
  for door in console terminal; do
    hand_rows "| 5 | yes | mobin | 2026-09-29 | - | $door |"
    run pg gatecheck --gate-status 5
    [ "$status" -eq 0 ]
    [ "$output" = "clear (approved by mobin on 2026-09-29)" ]
  done
}

@test "#174: an ignored approval is not painted approved — the board and the boot prompt agree with the gate" {
  setup_docs gatecheck gatecheck
  hand_rows '| 5 | yes | ai-session-delegated | 2026-09-29 | - |'
  run pg gatecheck
  refute_contains "$output" "GATED·human ✓approved"
  run pg gatecheck --boot-prompt 5
  refute_contains "$output" "already approved"
  assert_contains "$output" "Do NOT implement"
}

@test "#174: a legacy approval still clears a gate that is not manual (ai, auto)" {
  setup_docs gatecheck gatecheck
  hand_rows '| 10 | yes | ai-session | 2026-09-29 | - |' '| 8 | yes | ai-session | 2026-09-29 | - |'
  run pg gatecheck --gate-status 10
  [ "$status" -eq 0 ]
  run pg gatecheck --gate-status 8
  [ "$status" -eq 0 ]
}

@test "#174: the boot prompt never tells a session to clear a manual gate — delegated or not" {
  setup_docs gatecheck gatecheck
  for delegate in 0 1; do
    PE_GATE_DELEGATE=$delegate run pg gatecheck --boot-prompt 5
    assert_contains "$output" "GATED phase (human)"
    assert_contains "$output" "Do NOT implement"
    assert_contains "$output" "needs-human --needs gates"
    refute_contains "$output" "ai-session-delegated"
    refute_contains "$output" "DELEGATED to you"
  done
}

@test "#174: an existing five-column table gains its Door column on the next write, its old rows kept" {
  setup_docs gatecheck gatecheck
  hand_rows '| 10 | yes | ai-session | 2026-09-29 | evidence |'
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by mobin
  [ "$status" -eq 0 ]
  grep -qx '| Phase | Approved | By | Date | Note | Door |' "$(gate_file)"
  grep -qx '|------:|----------|----|------|------|------|' "$(gate_file)"
  grep -qx '| 10 | yes | ai-session | 2026-09-29 | evidence |' "$(gate_file)"
  grep -qx '| 5 | yes | mobin | 2026-01-03 | - | console |' "$(gate_file)"
  [ "$(grep -c '^| Phase |' "$(gate_file)")" -eq 1 ]
}

# --- the note, whole (steady-console phase 26, #568) --------------------------
# The Gate card's note is the person's brief to the phase the gate opens. It was
# cut at 200 characters twice — the route, then this script — and flattened to
# one line. Now the script writes it WHOLE to gate-notes/phase-NN.md, the row's
# Note cell keeps a one-line lead naming that file, and ONE limit
# (GATE_NOTE_MAX, gates.env) refuses a longer note: exit 2, nothing written.

note_file() { printf '%s' "$DOCS_ROOT/docs/handoffs/${2:-gatecheck}/gate-notes/phase-$(printf '%02d' "$1").md"; }

# three_paragraphs <chars> → a note of three paragraphs, exactly <chars> characters
three_paragraphs() {
  local each=$(( ($1 - 4) / 3 )) last
  last=$(( $1 - 4 - 2 * each ))
  printf '%*s' "$each" '' | tr ' ' 'a'; printf '\n\n'
  printf '%*s' "$each" '' | tr ' ' 'b'; printf '\n\n'
  printf '%*s' "$last" '' | tr ' ' 'c'
}

@test "#568: a note of three paragraphs is kept whole, byte for byte; the cell is a one-line lead naming the file" {
  setup_docs gatecheck gatecheck
  three_paragraphs 3000 > "$BATS_TEST_TMPDIR/note"
  [ "$(wc -c < "$BATS_TEST_TMPDIR/note" | tr -d ' ')" -eq 3000 ]
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by mobin --note "$(cat "$BATS_TEST_TMPDIR/note")"
  [ "$status" -eq 0 ]
  cmp "$BATS_TEST_TMPDIR/note" "$(note_file 5)"
  row="$(grep '^| 5 |' "$(gate_file)")"
  cell="$(printf '%s\n' "$row" | awk -F'|' '{ print $6 }')"
  assert_contains "$cell" "(whole note: gate-notes/phase-05.md)"
  lead="${cell%% (whole note:*}"; lead="${lead# }"
  [ "$(printf '%s' "$lead" | LC_ALL=C tr -d '\200-\277' | wc -c | tr -d ' ')" -le 121 ]
  # One row, six cells, one line.
  [ "$(awk -F'|' '/^\| *5 /{ print NF }' "$(gate_file)")" = "8" ]
  run pg gatecheck --gate-status 5
  [ "$status" -eq 0 ]
}

@test "#568: a note of GATE_NOTE_MAX characters passes; one more is refused (exit 2) and nothing is written" {
  setup_docs gatecheck gatecheck
  max="$(sed -n 's/^GATE_NOTE_MAX="\([0-9]*\)"$/\1/p' "$PE_SCRIPTS/gates.env")"
  [ "$max" = 8000 ]
  # Characters, not bytes: 8,001 of `é` (two bytes each) is over; 8,000 is not.
  over="$(printf '%*s' 8001 '' | sed 's/ /é/g')"
  run gate_approve_console gatecheck 5 --by mobin --note "$over"
  [ "$status" -eq 2 ]
  assert_contains "$output" "8001 characters, over the limit of 8000"
  [ ! -e "$(gate_file)" ]
  [ ! -e "$(note_file 5)" ]
  run gate_approve_console gatecheck 5 --by mobin --note "${over%é}"
  [ "$status" -eq 0 ]
  [ "$(LC_ALL=C tr -d '\200-\277' < "$(note_file 5)" | wc -c | tr -d ' ')" -eq 8000 ]
}

@test "#568: a short one-line note is its own cell, kept in the file too; an approval with no note removes it" {
  setup_docs gatecheck gatecheck
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by mobin --note "checklist signed"
  grep -qx '| 5 | yes | mobin | 2026-01-03 | checklist signed | console |' "$(gate_file)"
  [ "$(cat "$(note_file 5)")" = "checklist signed" ]
  # A numbered list keeps its line breaks in the file; its cell is the lead.
  PE_TODAY=2026-01-04 run gate_approve_console gatecheck 5 --by mobin --note "$(printf '1. keep the header\n2. I have devised the footer')"
  [ "$(sed -n 2p "$(note_file 5)")" = "2. I have devised the footer" ]
  grep -q '| 1. keep the header 2. I have devised the footer (whole note: gate-notes/phase-05.md) | console |' "$(gate_file)"
  PE_TODAY=2026-01-05 run gate_approve_console gatecheck 5 --by mobin
  [ ! -e "$(note_file 5)" ]
  grep -qx '| 5 | yes | mobin | 2026-01-05 | - | console |' "$(gate_file)"
}

@test "#568: the boot prompt of the phase the gate opens prints the note whole" {
  setup_docs gatecheck gatecheck
  three_paragraphs 3000 > "$BATS_TEST_TMPDIR/note"
  PE_TODAY=2026-01-03 run gate_approve_console gatecheck 5 --by mobin --note "$(cat "$BATS_TEST_TMPDIR/note")"
  run pg gatecheck --boot-prompt 5
  assert_contains "$output" "gate already approved by mobin on 2026-01-03"
  assert_contains "$output" "gate-notes/phase-05.md"
  printf '%s\n' "$output" | awk '/^----- note -----$/{ on=1; next } /^----- end of note -----$/{ on=0 } on' > "$BATS_TEST_TMPDIR/printed"
  printf '\n' >> "$BATS_TEST_TMPDIR/note"
  cmp "$BATS_TEST_TMPDIR/note" "$BATS_TEST_TMPDIR/printed"
}

# --- a delegation only a person grants (steady-console phase 26, #564) -------
# A person hands a NAMED delegate one plan's manual gates for a bounded time,
# through their own door; the delegate's approval says what it is
# (`Door: delegated:<id>`). #174's wall stands: no session grants, widens or
# extends one, a lane never acts as a delegate, and with no live, in-scope
# grant every refusal above still holds.

dfile() { printf '%s' "$DOCS_ROOT/docs/handoffs/demo/gate-delegations.md"; }
dstatus() { printf '%s' "$DOCS_ROOT/docs/handoffs/demo/gate-status.md"; }
grant_id_of() { printf '%s\n' "$1" | sed -n 's/^granted: [^ ]* delegation \([0-9a-f]\{12\}\) .*/\1/p' | head -1; }

# A person's own terminal: script(1) gives gate-approve.sh a tty on stdin.
in_terminal() {
  local cmd="DOCS_ROOT='$DOCS_ROOT' PE_NOW='${PE_NOW:-}' /bin/bash '$PE_SCRIPTS/gate-approve.sh' $*"
  if script -q /dev/null true </dev/null >/dev/null 2>&1; then
    script -q /dev/null /bin/bash -c "$cmd" </dev/null >/dev/null 2>&1 || true
  else
    script -qec "$cmd" /dev/null </dev/null >/dev/null 2>&1 || true
  fi
}

@test "#564: a person's terminal and the console's door each write one grant row with their door; --gate-delegations lists both live" {
  command -v script >/dev/null 2>&1 || skip "no script(1) to give the run a terminal"
  setup_docs delegated demo
  export PE_NOW=2026-12-13T10:00:00Z
  in_terminal demo --delegate ai-session-supervisor --expires 7d --phases 3,4 --by mobin
  grep -Eq '^\| [0-9a-f]{12} \| ai-session-supervisor \| 3,4 \| - \| gates \| 2026-12-20T10:00:00Z \| mobin \| 2026-12-13T10:00:00Z \| terminal \| - \|$' "$(dfile)"
  run gate_approve_console demo --delegate ai-session-supervisor --expires 2026-12-30 --class release --covers gates,card-tool --by mobin
  [ "$status" -eq 0 ]
  assert_contains "$output" "granted: demo delegation"
  grep -Eq '^\| [0-9a-f]{12} \| ai-session-supervisor \| - \| release \| gates,card-tool \| 2026-12-30T00:00:00Z \| mobin \| 2026-12-13T10:00:00Z \| console \| - \|$' "$(dfile)"
  run pg demo --gate-delegations
  [ "$status" -eq 0 ]
  [ "$(printf '%s\n' "$output" | grep -c .)" -eq 2 ]
  [ "$(printf '%s\n' "$output" | awk -F'\t' '$11 == "live"' | grep -c .)" -eq 2 ]
  printf '%s\n' "$output" | awk -F'\t' '$9 == "terminal" && $3 == "3,4"' | grep -q .
  printf '%s\n' "$output" | awk -F'\t' '$9 == "console" && $4 == "release"' | grep -q .
}

@test "#564: a grant from any session's door — or a pipe — exits 1 and writes nothing" {
  setup_docs delegated demo
  export PE_NOW=2026-12-13T10:00:00Z
  PE_OWNER=autopilot/x run gate_approve demo --delegate ai-session-supervisor --expires 7d
  [ "$status" -eq 1 ]; assert_contains "$output" "session door"
  PE_OWNER=console/x run gate_approve demo --delegate ai-session-supervisor --expires 7d
  [ "$status" -eq 1 ]
  CLAUDECODE=1 run gate_approve demo --delegate ai-session-supervisor --expires 7d
  [ "$status" -eq 1 ]
  PE_OUTCOME_FILE="$BATS_TEST_TMPDIR/o.json" run gate_approve demo --delegate ai-session-supervisor --expires 7d
  [ "$status" -eq 1 ]
  # A session cannot borrow the console's door by exporting its word.
  CLAUDECODE=1 run gate_approve_console demo --delegate ai-session-supervisor --expires 7d
  [ "$status" -eq 1 ]
  # A pipe: no terminal, no console door — a script with no person behind it.
  run gate_approve demo --delegate ai-session-supervisor --expires 7d
  [ "$status" -eq 1 ]; assert_contains "$output" "script door"
  [ ! -e "$(dfile)" ]
}

@test "#564: a grant's expiry is required and at most GATE_DELEGATION_MAX_DAYS ahead; its words are checked" {
  setup_docs delegated demo
  export PE_NOW=2026-12-13T10:00:00Z
  [ "$(sed -n 's/^GATE_DELEGATION_MAX_DAYS="\([0-9]*\)"$/\1/p' "$PE_SCRIPTS/gates.env")" = 30 ]
  run gate_approve_console demo --delegate x --by mobin
  [ "$status" -eq 2 ]; assert_contains "$output" "--expires"
  run gate_approve_console demo --delegate x --expires 31d --by mobin
  [ "$status" -eq 2 ]; assert_contains "$output" "more than 30 days"
  run gate_approve_console demo --delegate x --expires 2027-02-01 --by mobin
  [ "$status" -eq 2 ]
  run gate_approve_console demo --delegate x --expires 2026-12-01 --by mobin
  [ "$status" -eq 2 ]; assert_contains "$output" "not ahead"
  run gate_approve_console demo --delegate x --expires 2026-02-30 --by mobin
  [ "$status" -eq 2 ]
  run gate_approve_console demo --delegate x --expires 7d --covers everything --by mobin
  [ "$status" -eq 2 ]; assert_contains "$output" "card-question"
  run gate_approve_console demo --delegate x --expires 7d --phases 3-4 --by mobin
  [ "$status" -eq 2 ]
  run gate_approve_console demo --delegate 'x|y' --expires 7d --by mobin
  [ "$status" -eq 2 ]
  run gate_approve_console demo 3 --delegate x --expires 7d --by mobin
  [ "$status" -eq 2 ]
  # A grantor named like an automatic approver is no person.
  run gate_approve_console demo --delegate x --expires 7d --by ai-session
  [ "$status" -eq 1 ]
  [ ! -e "$(dfile)" ]
  run gate_approve_console demo --delegate x --expires 30d --by mobin
  [ "$status" -eq 0 ]
}

@test "#564: the delegate's approval — from a session that is not a lane, or a script — records Door delegated:<id>; --gate-status names the delegate and the grant" {
  setup_docs delegated demo
  export PE_NOW=2026-12-13T10:00:00Z
  run gate_approve_console demo --delegate ai-session-supervisor --expires 7d --phases 3,4 --by mobin
  id="$(grant_id_of "$output")"; [ -n "$id" ]
  run pg demo --gate-status 3
  [ "$status" -eq 1 ]
  CLAUDECODE=1 run gate_approve demo 3 --by ai-session-supervisor --delegation "$id" --note "copy reviewed against the brief"
  [ "$status" -eq 0 ]
  grep -qx "| 3 | yes | ai-session-supervisor | 2026-12-13 | copy reviewed against the brief | delegated:$id |" "$(dstatus)"
  run pg demo --gate-status 3
  [ "$status" -eq 0 ]
  [ "$output" = "clear (approved by ai-session-supervisor on 2026-12-13 through delegation $id)" ]
  run gate_approve demo 4 --by ai-session-supervisor --delegation "$id"
  [ "$status" -eq 0 ]
  grep -qx "| 4 | yes | ai-session-supervisor | 2026-12-13 | - | delegated:$id |" "$(dstatus)"
  run pg demo --boot-prompt 4
  assert_contains "$output" "already approved by ai-session-supervisor on 2026-12-13 through delegation $id"
}

@test "#564: a lane of a run never acts as a delegate, whatever --by names" {
  setup_docs delegated demo
  export PE_NOW=2026-12-13T10:00:00Z
  run gate_approve_console demo --delegate ai-session-supervisor --expires 7d --by mobin
  id="$(grant_id_of "$output")"; [ -n "$id" ]
  PE_OWNER=autopilot/run1 run gate_approve demo 3 --by ai-session-supervisor --delegation "$id"
  [ "$status" -eq 1 ]; assert_contains "$output" "a lane of a run never acts as a delegate"
  PE_OUTCOME_FILE="$BATS_TEST_TMPDIR/o.json" run gate_approve demo 3 --by ai-session-supervisor --delegation "$id"
  [ "$status" -eq 1 ]
  ! grep -q '^| 3 |' "$(dstatus)" 2>/dev/null || false
  run pg demo --gate-status 3
  [ "$status" -eq 1 ]
}

@test "#564: refused outside the grant — a phase, a class, a --by, another plan, after expiry, after revoke — each named, the gate shut" {
  setup_docs delegated demo
  mkdir -p "$DOCS_ROOT/docs/handoffs/other"; cp "$PE_DIR/tests/fixtures/plans/delegated.md" "$DOCS_ROOT/docs/plans/other.md"
  export PE_NOW=2026-12-13T10:00:00Z
  run gate_approve_console demo --delegate ai-session-supervisor --expires 7d --phases 3,4 --by mobin
  byphase="$(grant_id_of "$output")"
  run gate_approve_console demo --delegate ai-session-supervisor --expires 7d --class release --by mobin
  byclass="$(grant_id_of "$output")"
  run gate_approve demo 2 --by ai-session-supervisor --delegation "$byphase"
  [ "$status" -eq 1 ]; assert_contains "$output" "phase 2 is not one of its phases (3,4)"; assert_contains "$output" "gate.delegation-refused"
  run gate_approve demo 3 --by ai-session-supervisor --delegation "$byclass"
  [ "$status" -eq 1 ]; assert_contains "$output" 'holds no "release"'
  run gate_approve demo 3 --by mobin --delegation "$byphase"
  [ "$status" -eq 1 ]; assert_contains "$output" "is not the delegate"
  run gate_approve other 3 --by ai-session-supervisor --delegation "$byphase"
  [ "$status" -eq 1 ]; assert_contains "$output" "other holds no delegation $byphase"
  PE_NOW=2026-12-20T10:00:00Z run gate_approve demo 3 --by ai-session-supervisor --delegation "$byphase"
  [ "$status" -eq 1 ]; assert_contains "$output" "is expired"
  run gate_approve demo --revoke-delegation "$byphase" --by anybody
  [ "$status" -eq 0 ]; assert_contains "$output" "revoked: demo delegation $byphase"
  run gate_approve demo 3 --by ai-session-supervisor --delegation "$byphase"
  [ "$status" -eq 1 ]; assert_contains "$output" "is revoked"
  for p in 2 3; do run pg demo --gate-status "$p"; [ "$status" -eq 1 ]; done
  run pg other --gate-status 3
  [ "$status" -eq 1 ]
  # The class word reaches the release gate alone.
  run gate_approve demo 4 --by ai-session-supervisor --delegation "$byclass"
  [ "$status" -eq 0 ]
}

@test "#564: an approval recorded while its grant was live still clears its gate after the grant expires and is revoked" {
  setup_docs delegated demo
  export PE_NOW=2026-12-13T10:00:00Z
  run gate_approve_console demo --delegate ai-session-supervisor --expires 7d --by mobin
  id="$(grant_id_of "$output")"
  run gate_approve demo 3 --by ai-session-supervisor --delegation "$id"
  [ "$status" -eq 0 ]
  PE_NOW=2027-01-05T00:00:00Z run pg demo --gate-status 3
  [ "$status" -eq 0 ]
  PE_NOW=2026-12-14T00:00:00Z run gate_approve demo --revoke-delegation "$id"
  [ "$status" -eq 0 ]
  PE_NOW=2027-01-05T00:00:00Z run pg demo --gate-delegations
  assert_contains "$output" "revoked"
  PE_NOW=2027-01-05T00:00:00Z run pg demo --gate-status 3
  [ "$status" -eq 0 ]
  assert_contains "$output" "through delegation $id"
  # The gate's own revoke closes it.
  run gate_approve demo 3 --revoke
  run pg demo --gate-status 3
  [ "$status" -eq 1 ]
}

@test "#564: a forged grant — a door that is not a person's, a bound past the limit — reads ignored and clears nothing" {
  setup_docs delegated demo
  export PE_NOW=2026-12-13T10:00:00Z
  mkdir -p "$(dirname "$(dfile)")"
  {
    printf '# Gate delegations — demo\n\n## Delegations\n\n'
    printf '| Id | Delegate | Phases | Class | Covers | Expires | By | Granted | Door | Revoked |\n'
    printf '|----|----------|--------|-------|--------|---------|----|---------|------|---------|\n'
    printf '| aaaaaaaaaaaa | ai-session-supervisor | - | - | gates | 2026-12-20T00:00:00Z | mobin | 2026-12-13T00:00:00Z | session | - |\n'
    printf '| bbbbbbbbbbbb | ai-session-supervisor | - | - | gates | 2027-12-20T00:00:00Z | mobin | 2026-12-13T00:00:00Z | console | - |\n'
    printf '| cccccccccccc | ai-session-supervisor | - | - | gates | 2026-12-20T00:00:00Z | mobin | 2026-12-13T00:00:00Z | script | - |\n'
  } > "$(dfile)"
  run pg demo --gate-delegations
  [ "$(printf '%s\n' "$output" | awk -F'\t' '$11 == "ignored"' | grep -c .)" -eq 3 ]
  assert_contains "$output" "not a person's"
  for id in aaaaaaaaaaaa bbbbbbbbbbbb cccccccccccc; do
    run gate_approve demo 3 --by ai-session-supervisor --delegation "$id"
    [ "$status" -eq 1 ]
  done
  # A delegated row written by hand around the script clears nothing either.
  printf '# Gate approvals — demo\n\n## Gate approvals\n\n| Phase | Approved | By | Date | Note | Door |\n|------:|----------|----|------|------|------|\n| 3 | yes | ai-session-supervisor | 2026-12-13 | - | delegated:aaaaaaaaaaaa |\n| 4 | yes | ai-session-supervisor | 2026-12-13 | - | delegated:ffffffffffff |\n' > "$(dstatus)"
  run pg demo --gate-status 3
  [ "$status" -eq 1 ]; assert_contains "$output" "does not clear this manual gate"
  run pg demo --gate-status 4
  [ "$status" -eq 1 ]; assert_contains "$output" "holds no delegation ffffffffffff"
  run pg demo
  refute_contains "$output" "GATED·human ✓approved"
}

@test "#564: a grant is revoked from any door; an unknown id is refused" {
  setup_docs delegated demo
  export PE_NOW=2026-12-13T10:00:00Z
  run gate_approve_console demo --delegate ai-session-supervisor --expires 7d --by mobin
  id="$(grant_id_of "$output")"
  PE_OWNER=autopilot/r1 run gate_approve demo --revoke-delegation "$id"
  [ "$status" -eq 0 ]
  grep -Eq "^\| $id \|.*\| 2026-12-13T10:00:00Z by autopilot/r1 \(session\) \|$" "$(dfile)"
  run gate_approve demo --revoke-delegation "$id"
  [ "$status" -eq 0 ]; assert_contains "$output" "already revoked"
  run gate_approve demo --revoke-delegation 0123456789ab
  [ "$status" -eq 1 ]; assert_contains "$output" "holds no delegation"
}
