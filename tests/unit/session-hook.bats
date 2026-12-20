#!/usr/bin/env bats
# session-hook.sh — the user-scope Claude Code hook that tells Phase Console a
# session is live / still live / ended. Fail-open by contract: it ALWAYS exits 0,
# whatever node, curl or the console are doing. node and curl are stubbed on
# PATH so the suite runs without a console and without a network, and so the
# two fallbacks (no console answering; no node to ask) are exercised.
load ../helpers/test_helper

setup() {
  export XDG_STATE_HOME="$BATS_TEST_TMPDIR/state"
  # The registry the no-node fallback reads (FLT-8) — never the operator's.
  export XDG_CONFIG_HOME="$BATS_TEST_TMPDIR/config"
  export STUB="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$STUB"
  # Nothing inherited from the session this suite may itself be running in.
  unset PE_SESSION_ID PE_OWNER PE_SCOPE PE_SESSION_KIND PHASE_CONSOLE_URL PHASE_CONSOLE_HOOK_OFF PHASE_CONSOLE_PROBE CLAUDE_CODE_SESSION_ID
  unset PE_READ_ONLY
  # The process and the login the running session reports are ITS facts; a
  # case about either sets its own.
  unset CLAUDE_PID CLAUDE_CONFIG_DIR CLAUDE_PLUGIN_ROOT PE_PLUGIN_HOOKS
  # …and the rest of what a console exports into every session it spawns —
  # including the one running THIS suite under an autopilot. The hook honours
  # `$DOCS_ROOT` by design (a lane worktree's cwd is the wrong root), so with
  # the supervisor's value inherited, four cases recorded `root` as the
  # operator's hub instead of `$PROJ` and went red in exactly the run whose
  # verdict the supervisor reads (console-parallel-repaint P1, W13).
  unset DOCS_ROOT PE_WORKTREE PE_BRANCH PE_OUTCOME_FILE PE_TASKS_FILE PE_RULINGS_FILE
  # The brief's inputs (measured-console phase 4): a case about it sets its own.
  unset PE_SLUG PE_PHASE PE_BRIEF PE_BRIEF_MAX PE_LOCK_MIRROR
  # A project directory for the session to be standing in.
  export PROJ="$BATS_TEST_TMPDIR/proj"
  mkdir -p "$PROJ/docs/plans"
  # node: answers `shell --cwd` with the contents of $NODE_STUB_FILE, else fails.
  cat > "$STUB/node" <<'STUB'
#!/bin/bash
printf '%s\n' "$*" >> "${STUB:?}/node.log"
if [ -n "${NODE_STUB_FILE:-}" ] && [ -f "$NODE_STUB_FILE" ]; then cat "$NODE_STUB_FILE"; exit 0; fi
exit 1
STUB
  # curl: records the URL and the body, answers the configured code.
  cat > "$STUB/curl" <<'STUB'
#!/bin/bash
printf '%s\n' "$*" >> "${STUB:?}/curl.log"
while [ $# -gt 0 ]; do
  case "$1" in
    --data-binary) printf '%s' "$2" > "$STUB/curl.body"; shift 2 ;;
    *) shift ;;
  esac
done
# `-w "\n%{http_code}"`: the BODY, then a newline, then the code — which is
# what the hook splits on to read the console's answer (`peers`, and whatever
# else it learns to send).
printf '%s\n%s' "${CURL_STUB_BODY:-}" "${CURL_STUB_CODE:-200}"
exit "${CURL_STUB_EXIT:-0}"
STUB
  chmod +x "$STUB/node" "$STUB/curl"
  export PATH="$STUB:$PATH"
  export NODE_STUB_FILE="$BATS_TEST_TMPDIR/shell.out"
  # The console that owns $PROJ, as `instances.mjs shell --cwd` would describe it.
  cat > "$NODE_STUB_FILE" <<EOS
kind=registered
id=abcd1234-proj
name=proj
root=$PROJ
port=4999
url=http://127.0.0.1:4999
default=
unit=
generated_unit=com.phase-console.abcd1234-proj
unit_file=/dev/null
state_dir=$BATS_TEST_TMPDIR/sd
pid=
EOS
}

payload() { # <event> [extra-json-fields]
  printf '{"session_id":"s1","transcript_path":"/t/s1.jsonl","cwd":"%s","hook_event_name":"%s"%s}' "$PROJ" "$1" "${2:-}"
}

inbox_files() { find "$1" -type f -name '*.json' 2>/dev/null | sort; }

@test "hook: SessionStart POSTs the record to the owning console and tells the session its id" {
  run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  # node was asked which REGISTERED console owns THIS cwd (FLT-8: `owner`, no sole-instance fallback).
  grep -q -- "owner --cwd $PROJ" "$STUB/node.log"
  # one POST, to the console's /hooks/session
  grep -q "http://127.0.0.1:4999/hooks/session" "$STUB/curl.log"
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"version":1'
  assert_contains "$body" '"session_id":"s1"'
  assert_contains "$body" '"event":"SessionStart"'
  assert_contains "$body" "\"cwd\":\"$PROJ\""
  assert_contains "$body" '"transcript_path":"/t/s1.jsonl"'
  assert_contains "$body" '"source":"startup"'
  assert_contains "$body" "\"root\":\"$PROJ\""
  echo "$body" | grep -Eq '"pid":[0-9]+'
  echo "$body" | grep -Eq '"at":"20[0-9]{2}-'
  # delivered ⇒ no inbox file anywhere
  [ -z "$(inbox_files "$BATS_TEST_TMPDIR/sd")" ]
  [ -z "$(inbox_files "$XDG_STATE_HOME")" ]
  # the session is told its id and how to claim as itself
  assert_contains "$output" '"hookEventName":"SessionStart"'
  assert_contains "$output" 'additionalContext'
  assert_contains "$output" '--session s1'
  assert_contains "$output" 'PE_SESSION_ID=s1'
}

@test "hook: when the console does not answer, the record lands in the instance inbox instead" {
  CURL_STUB_EXIT=7 run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  f="$(inbox_files "$BATS_TEST_TMPDIR/sd/sessions/inbox")"
  [ -n "$f" ]
  case "$(basename "$f")" in *-s1-SessionStart.json) : ;; *) echo "bad name: $f"; false ;; esac
  assert_contains "$(cat "$f")" '"session_id":"s1"'
  assert_contains "$(cat "$f")" '"event":"SessionStart"'
  # tmp+mv: no residue
  [ -z "$(ls "$BATS_TEST_TMPDIR/sd/sessions/inbox"/*.tmp.* 2>/dev/null || true)" ]
  # still told its id
  assert_contains "$output" '--session s1'
}

@test "hook: a non-2xx answer is not delivery — the inbox gets it" {
  CURL_STUB_CODE=404 run bash -c "printf '%s' '$(payload SessionEnd ',"reason":"other"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  f="$(inbox_files "$BATS_TEST_TMPDIR/sd/sessions/inbox")"
  [ -n "$f" ]
  assert_contains "$(cat "$f")" '"event":"SessionEnd"'
  assert_contains "$(cat "$f")" '"reason":"other"'
}

@test "hook: SessionEnd and Stop say nothing to the session (stdout empty) and carry the reason" {
  run bash -c "printf '%s' '$(payload SessionEnd ',"reason":"prompt_input_exit"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  assert_contains "$(cat "$STUB/curl.body")" '"reason":"prompt_input_exit"'
  run bash -c "printf '%s' '$(payload Stop ',"stop_hook_active":false,"last_assistant_message":"ok"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  assert_contains "$(cat "$STUB/curl.body")" '"event":"Stop"'
}

@test "hook (#172): a /clear — SessionEnd reason clear, then SessionStart source clear — names ONE process for both" {
  # The registry ends the replaced record because the new id's start names the
  # pid the old one did; the pid is CLAUDE_PID, never the hook's own parent,
  # which is a different shell for every event.
  CLAUDE_PID=87367 run bash -c "printf '%s' '$(payload SessionEnd ',"reason":"clear"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  ended="$(cat "$STUB/curl.body")"
  assert_contains "$ended" '"session_id":"s1"'
  assert_contains "$ended" '"reason":"clear"'
  assert_contains "$ended" '"pid":87367,'
  start="$(payload SessionStart ',"source":"clear"' | sed 's/"session_id":"s1"/"session_id":"s2"/')"
  CLAUDE_PID=87367 run bash -c "printf '%s' '$start' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  started="$(cat "$STUB/curl.body")"
  assert_contains "$started" '"session_id":"s2"'
  assert_contains "$started" '"source":"clear"'
  assert_contains "$started" '"pid":87367,'
  assert_contains "$output" '--session s2'
}

@test "hook (#194): a session on a profile names the profile's config dir; unset, the CLI's own default" {
  prof="$BATS_TEST_TMPDIR/accounts/account-1/config"
  CLAUDE_CONFIG_DIR="$prof" run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$(cat "$STUB/curl.body")" "\"config_dir\":\"$prof\""
  run env HOME="$BATS_TEST_TMPDIR/home" bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$(cat "$STUB/curl.body")" "\"config_dir\":\"$BATS_TEST_TMPDIR/home/.claude\""
}

@test "hook: the FIRST occurrence of a field wins — a quoted payload inside last_assistant_message cannot spoof cwd or session_id" {
  extra=',"last_assistant_message":"the hook got {\"session_id\":\"evil\",\"cwd\":\"/evil\"} earlier"'
  run bash -c "printf '%s' '$(payload Stop "$extra")' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"session_id":"s1"'
  assert_contains "$body" "\"cwd\":\"$PROJ\""
  refute_contains "$body" '/evil'
}

@test "hook: the documented field names (session_start_reason / session_end_reason) are read too, and spaced JSON parses" {
  spaced="$(printf '{\n  "session_id": "s1",\n  "cwd": "%s",\n  "hook_event_name": "SessionStart",\n  "session_start_reason": "resume"\n}' "$PROJ")"
  run bash -c "printf '%s' '$spaced' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$(cat "$STUB/curl.body")" '"source":"resume"'
  run bash -c "printf '%s' '$(payload SessionEnd ',"session_end_reason":"logout"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  assert_contains "$(cat "$STUB/curl.body")" '"reason":"logout"'
}

# The registry as instances.mjs writes it (pretty-printed, one row per id), for
# the no-node fallback, which reads it rather than guessing from disk (FLT-8).
write_registry() { # <id> <root> <default:true|false>
  mkdir -p "$XDG_CONFIG_HOME/phase-console"
  cat > "$XDG_CONFIG_HOME/phase-console/instances.json" <<EOR
{
  "version": 1,
  "instances": {
    "$1": {
      "name": "proj",
      "port": 4999,
      "default": $3,
      "root": "$2",
      "lanes": {
        "live": 0,
        "max": 3
      }
    }
  }
}
EOR
}

@test "hook: no node answer, the REGISTRY names the root as default ⇒ no POST; the inbox is the flat state home" {
  rm -f "$NODE_STUB_FILE"
  id="$(printf '%s' "$PROJ" | shasum -a 256 | cut -c1-8)-proj"
  write_registry "$id" "$PROJ" true
  run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ ! -f "$STUB/curl.log" ]
  f="$(inbox_files "$XDG_STATE_HOME/phase-console/sessions/inbox")"
  [ -n "$f" ]
  assert_contains "$(cat "$f")" '"session_id":"s1"'
  assert_contains "$(cat "$f")" "\"root\":\"$PROJ\""
  assert_contains "$(cat "$f")" '"owner_kind":"registered"'
  assert_contains "$output" '--session s1'
}

@test "hook: no node answer, a registered NON-default instance ⇒ the inbox under instances/<id>" {
  rm -f "$NODE_STUB_FILE"
  id="$(printf '%s' "$PROJ" | shasum -a 256 | cut -c1-8)-proj"
  write_registry "$id" "$PROJ" false
  run bash -c "printf '%s' '$(payload SessionEnd ',"reason":"other"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  f="$(inbox_files "$XDG_STATE_HOME/phase-console/instances/$id/sessions/inbox")"
  [ -n "$f" ]
  [ -z "$(inbox_files "$XDG_STATE_HOME/phase-console/sessions")" ]
}

@test "hook (FLT-8): no node answer and a project the registry does not hold ⇒ recorded unowned, never guessed onto the default" {
  rm -f "$NODE_STUB_FILE"
  run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ -z "$(inbox_files "$XDG_STATE_HOME/phase-console/sessions")" ]
  f="$(inbox_files "$XDG_STATE_HOME/phase-console/fleet/sessions/inbox")"
  [ -n "$f" ]
  assert_contains "$(cat "$f")" '"owner_kind":"unowned"'
  assert_contains "$(cat "$f")" '"owner_how":"no-node"'
  assert_contains "$(cat "$f")" "\"root\":\"$PROJ\""
}

@test "hook (FLT-8): a directory no project owns is recorded unowned in the machine sink — and nothing is said" {
  rm -f "$NODE_STUB_FILE"
  nowhere="$BATS_TEST_TMPDIR/nowhere"; mkdir -p "$nowhere"
  run bash -c "printf '{\"session_id\":\"s9\",\"cwd\":\"%s\",\"hook_event_name\":\"SessionStart\",\"source\":\"startup\"}' '$nowhere' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ -z "$(inbox_files "$XDG_STATE_HOME/phase-console/sessions")" ]
  f="$(inbox_files "$XDG_STATE_HOME/phase-console/fleet/sessions/inbox")"
  [ -n "$f" ]
  assert_contains "$(cat "$f")" '"session_id":"s9"'
  assert_contains "$(cat "$f")" '"root":""'
}

@test "hook (FLT-8): node answers unowned ⇒ no POST, no drain, the drop lands in the machine sink" {
  cat > "$NODE_STUB_FILE" <<EOS
kind=unowned
how=candidate
root=$PROJ
inbox=$XDG_STATE_HOME/phase-console/fleet/sessions/inbox
EOS
  run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ ! -f "$STUB/curl.log" ]
  f="$(inbox_files "$XDG_STATE_HOME/phase-console/fleet/sessions/inbox")"
  [ -n "$f" ]
  assert_contains "$(cat "$f")" '"owner_how":"candidate"'
  # The node stub records every call: `owner` was asked, and no `sessions ingest` drain followed.
  assert_contains "$(cat "$STUB/node.log")" 'owner --cwd'
  ! grep -q 'sessions ingest' "$STUB/node.log" || false
}

@test "hook: malformed payloads never fail the session — no session_id, unknown event, garbage, empty" {
  for bad in '{"cwd":"/x","hook_event_name":"SessionStart"}' '{"session_id":"s1","hook_event_name":"PreToolUse"}' 'not json at all' ''; do
    run bash -c "printf '%s' '$bad' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
  done
  [ ! -f "$STUB/curl.log" ]
  [ -z "$(inbox_files "$BATS_TEST_TMPDIR/sd")" ]
}

@test "hook: a runner-injected session (PE_SESSION_ID, PE_OWNER, PE_SCOPE) is told it is already known, and the record names its owner" {
  PE_SESSION_ID=s1 PE_OWNER=autopilot/ab12cd34 PE_SCOPE=web-app run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$output" 'already exported'
  refute_contains "$output" '--session s1'
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"owner":"autopilot/ab12cd34"'
  assert_contains "$body" '"scope":"web-app"'
}

@test "PS-1: a console probe (PE_SESSION_KIND=probe) registers nothing — no POST, no inbox drop, no answer" {
  # #73: the MCP probe was a record the registry kept and hid — 307 of 319 —
  # and its ended records came back as "stuck" on a recycled pid. A probe is
  # not a session: every event of it is dropped here, before anything is read.
  local ev
  for ev in SessionStart Stop Notification SessionEnd; do
    PE_OWNER=console/mcp-probe PE_SESSION_KIND=probe run bash -c "printf '%s' '$(payload "$ev" ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    [ ! -e "$STUB/curl.body" ]
  done
  # …and the flag a console older than the rule sets on the same probes.
  PE_OWNER=console/mcp-probe PHASE_CONSOLE_PROBE=1 run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ ! -e "$STUB/curl.body" ]
  [ -z "$(inbox_files "$BATS_TEST_TMPDIR/sd")" ]
  [ -z "$(inbox_files "$XDG_STATE_HOME")" ]
  # Any other kind is a session like any other, and no body carries a probe flag.
  PE_SESSION_KIND=agent run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"event":"SessionStart"'
  refute_contains "$body" '"probe"'
}

@test "hook: PHASE_CONSOLE_URL overrides the resolved console; PHASE_CONSOLE_HOOK_OFF=1 makes it a no-op" {
  PHASE_CONSOLE_URL=http://127.0.0.1:4777 run bash -c "printf '%s' '$(payload Stop)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  grep -q "http://127.0.0.1:4777/hooks/session" "$STUB/curl.log"
  rm -f "$STUB/curl.log"
  PHASE_CONSOLE_HOOK_OFF=1 run bash -c "printf '%s' '$(payload SessionStart)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ ! -f "$STUB/curl.log" ]
}

@test "hook: the session id is kept to id characters and the record is one JSON line" {
  run bash -c "printf '{\"session_id\":\"s1 \\\\\"x\",\"cwd\":\"%s\",\"hook_event_name\":\"Stop\"}' '$PROJ' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"session_id":"s1x"'
  [ "$(printf '%s' "$body" | wc -l | tr -d ' ')" = "0" ]
}

@test "hook: Notification POSTs the event with the ask's own words in message" {
  run bash -c "printf '%s' '$(payload Notification ',"message":"Claude needs your permission to use Bash"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"event":"Notification"'
  assert_contains "$body" '"message":"Claude needs your permission to use Bash"'
  # Notification says nothing to the session — additionalContext is SessionStart's.
  [ -z "$output" ]
}

@test "hook: a Notification with no console answering lands in the inbox like every other event" {
  CURL_STUB_EXIT=7 run bash -c "printf '%s' '$(payload Notification ',"message":"Claude is waiting for your input"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  files="$(inbox_files "$BATS_TEST_TMPDIR/sd")"
  [ -n "$files" ]
  case "$files" in *-s1-Notification.json) : ;; *) echo "unexpected inbox name: $files"; false ;; esac
  assert_contains "$(cat $files)" '"message":"Claude is waiting for your input"'
}

@test "hook: message is read for Notification ONLY — a Stop carrying message-shaped text sends none" {
  run bash -c "printf '%s' '$(payload Stop ',"message":"not an ask","last_assistant_message":"done"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"event":"Stop"'
  assert_contains "$body" '"message":""'
}

# ---------------------------------------------------------------------------
# `notification_type` — WHICH notification this is, in the CLI's own word.
#
# The console used to sniff the message text for /permission/i, because it had
# nothing else. Every hook event therefore became a "session waiting on you"
# row and an URGENT push, including the ones that are the CLI talking to
# itself — and a channel that fires for everything is one that gets muted for
# the notification that mattered. These pin the field end to end: the hook
# forwards it, and `NOTIFICATION_WAIT_KINDS` in `sessions/registry.ts` maps
# only the three types that actually stop a session.
# ---------------------------------------------------------------------------

@test "hook: notification_type is forwarded for a Notification" {
  run bash -c "printf '%s' '$(payload Notification ',"notification_type":"permission_prompt","message":"Claude needs your permission to use Bash"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"notification_type":"permission_prompt"'
}

@test "hook: every notification_type the registry maps survives the trip verbatim" {
  # The three keys of NOTIFICATION_WAIT_KINDS. If the hook's sanitiser ever
  # eats one (it strips to [a-z_]), the console stops seeing that kind of ask
  # at all — silently, because an unmapped type is treated as "not a wait".
  for kind in permission_prompt elicitation_dialog idle_prompt; do
    run bash -c "printf '%s' '$(payload Notification ",\"notification_type\":\"$kind\"")' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
    [ "$status" -eq 0 ]
    assert_contains "$(cat "$STUB/curl.body")" "\"notification_type\":\"$kind\""
  done
}

@test "hook: notification_type is read for Notification ONLY" {
  # Same guard the `message` field has, for the same reason: another payload's
  # field of that name must never be mistaken for an ask.
  run bash -c "printf '%s' '$(payload Stop ',"notification_type":"permission_prompt"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$(cat "$STUB/curl.body")" '"notification_type":""'
}

@test "hook: a Notification with no notification_type still sends (an older CLI)" {
  # The field is new. A payload without it falls back to the message sniff on
  # the console side, which is the old behaviour and no worse — but the event
  # must still arrive, or an older CLI would go entirely silent.
  run bash -c "printf '%s' '$(payload Notification ',"message":"Claude needs your permission to use Bash"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"event":"Notification"'
  assert_contains "$body" '"notification_type":""'
}

# ---- REG-7: the drop's name, mode and tmp ---------------------------------------

@test "hook (REG-7): the inbox drop is written 0600 and named with a millisecond stamp" {
  CURL_STUB_EXIT=7 run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  f="$(inbox_files "$BATS_TEST_TMPDIR/sd/sessions/inbox")"
  [ -n "$f" ]
  # 0600 like every other record: the drop names the session, its cwd and its transcript.
  mode="$(stat -f '%Lp' "$f" 2>/dev/null || stat -c '%a' "$f")"
  [ "$mode" = "600" ]
  # The stamp is milliseconds — 13 digits today, never the 10 of `date +%s`.
  stamp="$(basename "$f" | cut -d- -f1)"
  [ "${#stamp}" -ge 13 ]
  case "$stamp" in *[!0-9]*) echo "not digits: $stamp"; false ;; esac
  # tmp+mv: no residue, and the trap that would take a killed hook's tmp with it is armed before the write.
  [ -z "$(ls "$BATS_TEST_TMPDIR/sd/sessions/inbox"/*.tmp.* 2>/dev/null || true)" ]
  grep -q "trap 'rm -f \"\$tmp\"" "$PE_SCRIPTS/session-hook.sh"
}

@test "hook (REG-7): two drops in the same instant both survive — the second gets a distinct name, never an overwrite" {
  # Freeze every clock the name is built from, so both drops ask for one stamp.
  cat > "$STUB/date" <<'STUB'
#!/bin/bash
case "$*" in
  *%s%3N*) printf '17000000003N\n' ;;   # macOS date prints the letters back — the fallback path
  *%s*) printf '1700000000\n' ;;
  *) printf '2026-01-01T00:00:00Z\n' ;;
esac
STUB
  cat > "$STUB/perl" <<'STUB'
#!/bin/bash
printf '1700000000123'
STUB
  chmod +x "$STUB/date" "$STUB/perl"
  CURL_STUB_EXIT=7 run bash -c "printf '%s' '$(payload Stop)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  CURL_STUB_EXIT=7 run bash -c "printf '%s' '$(payload Stop)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  files="$(inbox_files "$BATS_TEST_TMPDIR/sd/sessions/inbox")"
  [ "$(printf '%s\n' "$files" | wc -l | tr -d ' ')" = "2" ]
  names="$(printf '%s\n' "$files" | xargs -n1 basename | tr '\n' ' ')"
  case "$names" in *"1700000000123-s1-Stop.json"*) : ;; *) echo "no plain name in: $names"; false ;; esac
  case "$names" in *1700000000123-s1-Stop-[0-9]*.json*) : ;; *) echo "no tie-broken name in: $names"; false ;; esac
  # Both are complete records of the same event.
  for f in $files; do assert_contains "$(cat "$f")" '"event":"Stop"'; done
}

# ── S1-b — the peer sentence never named the check that answers it ───────────
# A session told "another session is live in this repository" has learned a
# fact it cannot act on: whether that session shares its WORKING TREE is a
# different question, and the read-only scan that answers it costs one command
# and looks across every plan (a working tree does not know which plan asked for
# it). Without the line, the answer a fresh session actually acted on was
# "somebody else is here, carry on" — which is how a hand session was told "safe
# to start" against a console lane that had been granted but not yet claimed
# (S1-a's other half).
@test "hook: a SessionStart that names peers also names the conflicts check (S1-b)" {
  export CURL_STUB_BODY='{"peers":"1 other session is live here: s2 (phase 4 of demo)."}'
  run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$output" "1 other session is live here"
  assert_contains "$output" "phase-lock.sh"
  assert_contains "$output" "conflicts"
}

@test "hook: a SessionStart with NO peers says nothing about conflicts (S1-b)" {
  # The line is advice about a situation. With nobody else here there is no
  # situation, and a hook that always says everything is a hook nobody reads.
  run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$output" "additionalContext"
  refute_contains "$output" "conflicts"
}

# ---------------------------------------------------------------------------
# The trace carrier (5.1.0): the presence record joins the drive that spawned
# the session. The hook is the one thing that fires for EVERY session, so this
# is where a person's terminal and a runner's lane become distinguishable by
# something better than cwd and clock.
# ---------------------------------------------------------------------------

@test "hook: the body carries trace and span from the session's environment" {
  export PHASE_CONSOLE_URL="http://127.0.0.1:4999"
  export PE_TRACE_ID=0123456789abcdef0123456789abcdef
  export PE_SPAN_ID=fedcba9876543210
  run bash -c "printf '%s' '$(payload SessionStart)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"trace":"0123456789abcdef0123456789abcdef"'
  assert_contains "$body" '"span":"fedcba9876543210"'
}

@test "hook: with no trace in the environment both keys are present and empty" {
  export PHASE_CONSOLE_URL="http://127.0.0.1:4999"
  unset PE_TRACE_ID PE_SPAN_ID
  run bash -c "printf '%s' '$(payload SessionStart)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"trace":""'
  assert_contains "$body" '"span":""'
}

# ---- read_only (steady-console phase 8, #459) --------------------------------
#
# The spawn door sets PE_READ_ONLY=1 for a session whose tools cannot write
# (the console's own chat and evaluator) and '' for every other; the hook says
# which, so the registry keeps the session listed and its scope holds nothing.

@test "hook (#459): PE_READ_ONLY=1 says read_only true in the body, a JSON boolean" {
  export PHASE_CONSOLE_URL="http://127.0.0.1:4999"
  PE_READ_ONLY=1 run bash -c "printf '%s' '$(payload SessionStart)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$(cat "$STUB/curl.body")" '"read_only":true'
}

@test "hook (#459): an empty or absent PE_READ_ONLY says read_only false — a person's terminal is never read-only" {
  export PHASE_CONSOLE_URL="http://127.0.0.1:4999"
  PE_READ_ONLY= run bash -c "printf '%s' '$(payload Stop)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$(cat "$STUB/curl.body")" '"read_only":false'
  run bash -c "printf '%s' '$(payload SessionStart)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$(cat "$STUB/curl.body")" '"read_only":false'
  PE_READ_ONLY=yes run bash -c "printf '%s' '$(payload SessionStart)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  assert_contains "$(cat "$STUB/curl.body")" '"read_only":false'
}

# ---- the messaging socket (5.1.0) --------------------------------------------
#
# The hook is the ONLY way the console can learn either value: the socket path
# is /tmp/cc-socks/<the CLI's own pid>.sock, which nothing outside the process
# knows, and the token is minted per session. Phase 1, arm S-B measured that
# both are already exported when SessionStart fires.

@test "hook: SessionStart forwards the CLI's inbox socket and its token" {
  export PHASE_CONSOLE_URL="http://127.0.0.1:4999"
  export CLAUDE_CODE_MESSAGING_SOCKET=/tmp/cc-socks/90400.sock
  export CLAUDE_CODE_MESSAGING_TOKEN=0123456789abcdef0123456789abcdef
  run bash -c "printf '%s' '$(payload SessionStart)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"messaging_socket":"/tmp/cc-socks/90400.sock"'
  assert_contains "$body" '"messaging_token":"0123456789abcdef0123456789abcdef"'
}

@test "hook: the token is NEVER in the additionalContext the session reads back" {
  # That line goes into the session's own transcript, which is replayed into a
  # browser and copied into bug reports. A secret there is a secret published.
  export PHASE_CONSOLE_URL="http://127.0.0.1:4999"
  export CLAUDE_CODE_MESSAGING_SOCKET=/tmp/cc-socks/90400.sock
  export CLAUDE_CODE_MESSAGING_TOKEN=sup3rs3cr3ttok3nsup3rs3cr3ttok3n
  run bash -c "printf '%s' '$(payload SessionStart)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  refute_contains "$output" 'sup3rs3cr3ttok3nsup3rs3cr3ttok3n'
  refute_contains "$output" '/tmp/cc-socks/90400.sock'
  # …while the POST body did carry it.
  assert_contains "$(cat "$STUB/curl.body")" 'sup3rs3cr3ttok3nsup3rs3cr3ttok3n'
}

@test "hook: only SessionStart carries them — a Stop or an End would teach a stale path" {
  export PHASE_CONSOLE_URL="http://127.0.0.1:4999"
  export CLAUDE_CODE_MESSAGING_SOCKET=/tmp/cc-socks/90400.sock
  export CLAUDE_CODE_MESSAGING_TOKEN=0123456789abcdef0123456789abcdef
  for event in Stop SessionEnd Notification; do
    run bash -c "printf '%s' '$(payload "$event")' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
    [ "$status" -eq 0 ]
    body="$(cat "$STUB/curl.body")"
    assert_contains "$body" '"messaging_socket":""'
    assert_contains "$body" '"messaging_token":""'
  done
}

@test "hook: with no socket in the environment both keys are present and empty" {
  # The body is a fixed-shape object every field of which the registry reads by
  # name — the same rule the trace keys follow.
  export PHASE_CONSOLE_URL="http://127.0.0.1:4999"
  unset CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN
  run bash -c "printf '%s' '$(payload SessionStart)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  body="$(cat "$STUB/curl.body")"
  assert_contains "$body" '"messaging_socket":""'
  assert_contains "$body" '"messaging_token":""'
}

# SS-4 (control-tower phase 82, #119): the console answers a hook event with
# `notice` when this session has started blocking a queued phase — once per
# run — and the hook shows it to the person in the session. A session in the
# root once froze a whole run and never knew.
@test "hook (SS-4): a Stop answered with a notice shows it to the person as a systemMessage" {
  export CURL_STUB_BODY='{"ok":true,"notice":"Phase Console: this session is holding alpha P2 (run 0f3a9c21) — release it from the queued phase on the Runs page."}'
  run bash -c "printf '%s' '$(payload Stop)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$output" '{"systemMessage":"Phase Console: this session is holding alpha P2 (run 0f3a9c21)'
  [ "$(printf '%s\n' "$output" | grep -c systemMessage)" -eq 1 ]
}

@test "hook (SS-4): no notice in the answer, nothing is printed on Stop" {
  export CURL_STUB_BODY='{"ok":true}'
  run bash -c "printf '%s' '$(payload Stop)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  refute_contains "$output" "systemMessage"
  [ -z "$output" ]
}

@test "hook (SS-4): at SessionStart the notice rides the same JSON as the session's context" {
  export CURL_STUB_BODY='{"ok":true,"notice":"Phase Console: this session is holding alpha P2 (run 0f3a9c21)."}'
  run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ "$(printf '%s\n' "$output" | grep -c .)" -eq 1 ]
  assert_contains "$output" '"systemMessage":"Phase Console: this session is holding alpha P2'
  assert_contains "$output" '"hookSpecificOutput":{"hookEventName":"SessionStart"'
}

# --- the brief (measured-console phase 4) ---------------------------------------
# A supervised session (PE_OUTCOME_FILE set) is told what it starts from at
# SessionStart: the engine's `--brief N`, stable content first, the presence
# line and the session id LAST, the whole context at most 10,000 characters.

brief_fixture() {
  cp "$PE_DIR/tests/fixtures/plans/linear.md" "$PROJ/docs/plans/demo.md"
  mkdir -p "$PROJ/docs/handoffs/demo" "$BATS_TEST_TMPDIR/runs/inst/demo"
  cat > "$PROJ/docs/handoffs/demo/phase-01-alpha.md" <<'EOF'
---
plan: docs/plans/demo.md
phase: 1
title: alpha
status: complete
---
# Phase 1 → next handoff: alpha

## Summary
Alpha built the package; beta starts from its dist folder.

## What this phase did
Shipped what the phase set out to.
EOF
  export BRIEF_OUTCOME="$BATS_TEST_TMPDIR/runs/inst/demo/run-r1-p2-outcome.json"
}

# The additionalContext, decoded (perl's core JSON::PP: node is stubbed here).
context_of() {
  printf '%s' "$1" | perl -MJSON::PP -0777 -ne 'binmode STDOUT, ":utf8"; print JSON::PP->new->utf8->decode($_)->{hookSpecificOutput}{additionalContext}'
}

@test "hook brief: under PE_OUTCOME_FILE the session is told the brief — mode file first, the id last, in order" {
  brief_fixture
  DOCS_ROOT="$PROJ" PE_OUTCOME_FILE="$BRIEF_OUTCOME" run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  ctx="$(context_of "$output")"
  first="$(printf '%s\n' "$ctx" | head -1)"
  last="$(printf '%s\n' "$ctx" | tail -1)"
  assert_contains "$first" 'references/mode-phase-start.md'
  assert_contains "$last" "this Claude session's id is s1"
  [ "$(printf '%s' "$ctx" | wc -c)" -le 10000 ]
  # the order: the section, the decisions, the scope and lock, the previous handoff's summary
  sec="$(printf '%s\n' "$ctx" | grep -n '^### Phase 2' | head -1 | cut -d: -f1)"
  dec="$(printf '%s\n' "$ctx" | grep -n '^## Decisions still open' | head -1 | cut -d: -f1)"
  scope="$(printf '%s\n' "$ctx" | grep -n '^## Scope and lock' | head -1 | cut -d: -f1)"
  hand="$(printf '%s\n' "$ctx" | grep -n '^## Phase 1 handed you' | head -1 | cut -d: -f1)"
  [ -n "$sec" ] && [ -n "$dec" ] && [ -n "$scope" ] && [ -n "$hand" ]
  [ "$sec" -lt "$dec" ] && [ "$dec" -lt "$scope" ] && [ "$scope" -lt "$hand" ]
  assert_contains "$ctx" 'Alpha built the package; beta starts from its dist folder.'
  # the brief is the engine's, byte for byte: everything before the presence line
  brief="$(printf '%s\n' "$ctx" | sed '$d')"
  [ "$brief" = "$(DOCS_ROOT="$PROJ" "$SYS_BASH" "$PE_SCRIPTS/phase-graph.sh" demo --brief 2)" ]
}

@test "hook brief: the cut keeps the whole context within 10,000 characters and the id on the last line" {
  brief_fixture
  mkdir -p "$PROJ/docs/memory/demo"
  line="$(printf 'm%.0s' $(seq 1 400))"
  for i in $(seq 1 40); do printf -- '- %s %s\n' "$i" "$line"; done > "$PROJ/docs/memory/demo/index.md"
  DOCS_ROOT="$PROJ" PE_OUTCOME_FILE="$BRIEF_OUTCOME" run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  ctx="$(context_of "$output")"
  [ "$(printf '%s' "$ctx" | wc -c)" -le 10000 ]
  assert_contains "$ctx" 'the brief stops here'
  assert_contains "$ctx" '## Memory (docs/memory/demo/index.md'
  assert_contains "$(printf '%s\n' "$ctx" | tail -1)" "this Claude session's id is s1"
}

@test "hook brief: without PE_OUTCOME_FILE, and on a resume, the session is told its presence alone" {
  brief_fixture
  DOCS_ROOT="$PROJ" run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  ctx="$(context_of "$output")"
  refute_contains "$ctx" 'mode-phase-start'
  assert_contains "$ctx" "this Claude session's id is s1"
  [ "$(printf '%s\n' "$ctx" | wc -l | tr -d ' ')" = 1 ]
  DOCS_ROOT="$PROJ" PE_OUTCOME_FILE="$BRIEF_OUTCOME" run bash -c "printf '%s' '$(payload SessionStart ',"source":"resume"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  refute_contains "$(context_of "$output")" 'mode-phase-start'
}

# Stop's two refusals (measured-console phase 9). A supervised session's exit is refused — at most
# twice — by the RUN's own HTTP Stop hook (`/hooks/stop`, `Service.decideStop`), never by this
# presence hook: whatever the console answers here, a Stop prints no `decision` and exits 0, and the
# event still reaches the console or, unanswered, the inbox.
@test "hook: a Stop the console answers with a block refuses nothing here — the refusal is the run's HTTP hook's" {
  export PE_OUTCOME_FILE="$BATS_TEST_TMPDIR/outcome.json"
  export CURL_STUB_BODY='{"decision":"block","reason":"Phase 2 is not done on the board and no outcome is declared — finish the closeout, or declare the wait."}'
  run bash -c "printf '%s' '$(payload Stop)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  refute_contains "$output" '"decision"'
  [ -z "$output" ]
  assert_contains "$(cat "$STUB/curl.body")" '"event":"Stop"'
}

@test "hook: the second refusal — a Stop with stop_hook_active, answered with a block again — still exits 0 and says nothing" {
  export PE_OUTCOME_FILE="$BATS_TEST_TMPDIR/outcome.json"
  export CURL_STUB_BODY='{"decision":"block","reason":"again"}'
  run bash -c "printf '%s' '$(payload Stop ',"stop_hook_active":true')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

@test "hook: a Stop no console answers lands in the inbox, exits 0 and prints nothing" {
  export CURL_STUB_EXIT=7
  run bash -c "printf '%s' '$(payload Stop)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  f="$(inbox_files "$BATS_TEST_TMPDIR/sd/sessions/inbox")"
  [ -n "$f" ]
  case "$(basename "$f")" in *-s1-Stop.json) : ;; *) echo "bad name: $f"; false ;; esac
  assert_contains "$(cat "$f")" '"event":"Stop"'
}

@test "hook (measured-console phase 10): the plugin's copy steps aside while the user's settings still carry the spliced entry" {
  plugin_root="$(cd "$PE_SCRIPTS/.." && pwd)"
  export CLAUDE_CONFIG_DIR="$BATS_TEST_TMPDIR/cfg"
  mkdir -p "$CLAUDE_CONFIG_DIR"
  printf '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"bash /x/scripts/session-hook.sh"}]}]}}\n' > "$CLAUDE_CONFIG_DIR/settings.json"
  CLAUDE_PLUGIN_ROOT="$plugin_root" run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ ! -f "$STUB/curl.log" ]
  # The console's word that the plugin's hooks are the only ones loaded: it answers.
  CLAUDE_PLUGIN_ROOT="$plugin_root" PE_PLUGIN_HOOKS=1 run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  grep -q "/hooks/session" "$STUB/curl.log"
  assert_contains "$output" '--session s1'
  # No spliced entry left: the plugin's copy is the presence hook.
  rm -f "$STUB/curl.log"
  printf '{}\n' > "$CLAUDE_CONFIG_DIR/settings.json"
  CLAUDE_PLUGIN_ROOT="$plugin_root" run bash -c "printf '%s' '$(payload Stop)' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  grep -q "/hooks/session" "$STUB/curl.log"
}

@test "hook (measured-console phase 12): a resumed SessionStart carries the CLI's resume cost as resume_cost, in JSON node can read" {
  CURL_STUB_EXIT=7 run bash -c "printf '%s' '$(payload SessionStart ',"source":"resume","seconds_since_last_response": 5400,"context_tokens":182340,"prompt_cache_likely_expired":true,"estimated_cache_write_usd":1.1396')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  f="$(inbox_files "$BATS_TEST_TMPDIR/sd/sessions/inbox")"
  [ -n "$f" ]
  assert_contains "$(cat "$f")" '"resume_cost":{"seconds_since_last_response":5400,"context_tokens":182340,"prompt_cache_likely_expired":true,"estimated_cache_write_usd":1.1396}'
  node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$f"
  # A start with none of the four carries no key at all.
  rm -f "$f"
  CURL_STUB_EXIT=7 run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  f="$(inbox_files "$BATS_TEST_TMPDIR/sd/sessions/inbox")"
  [[ "$(cat "$f")" != *resume_cost* ]] || false
  node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$f"
}

@test "hook: the session's terminal rides the record, and a session with none sends an empty one (N-25)" {
  cat > "$STUB/ps" <<'STUB'
#!/bin/bash
printf '%s\n' "${PS_STUB_TTY:-ttys003}"
STUB
  chmod +x "$STUB/ps"
  CLAUDE_PID=4711 run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  [ "$status" -eq 0 ]
  assert_contains "$(cat "$STUB/curl.body")" '"tty":"ttys003",'
  PS_STUB_TTY='??' CLAUDE_PID=4711 run bash -c "printf '%s' '$(payload SessionStart ',"source":"startup"')' | '$SYS_BASH' '$PE_SCRIPTS/session-hook.sh'"
  assert_contains "$(cat "$STUB/curl.body")" '"tty":"",'
}
