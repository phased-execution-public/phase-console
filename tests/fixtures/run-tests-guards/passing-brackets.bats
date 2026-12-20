# The other half of the bare-[[ guard's fixture (#752): every [[ ]] here can
# fail its test on every bash, or is no assertion at all, so the guard names
# none of them. Every assertion holds.

check_yes() {
  [[ "$1" == yes ]]
}

@test "a [[ ]] that ends in || false" {
  x=yes
  [[ "$x" == yes ]] || false
  [[ "$x" != *"a && b || c"* ]] || false
  [ -n "$x" ]; [[ "$x" == yes ]] || false
  true
}

@test "a [[ ]] as the test's last command, and a helper's" {
  x=yes
  check_yes "$x"
  [[ "$x" == yes ]]
}

@test "a last [[ ]] with a comment after it" {
  x=yes
  [[ "$x" == yes ]]
  # nothing runs after it
}

@test "a condition, a conditional, a comment, a string and a heredoc hold no assertion" {
  x=yes
  if [[ "$x" == yes ]]; then true; fi
  while [[ "$x" == no ]]; do false; done
  [[ "$x" == no ]] && false
  # [[ "$x" == no ]]
  y="$(if [[ "$x" == yes ]]; then echo ok; fi)"
  z='
  [[ "$x" == no ]]
  '
  cat > "$BATS_TEST_TMPDIR/s.sh" <<'SH'
[[ -n "$1" ]]
echo it's a script
SH
  [ "$y" = ok ]
  [ -n "$z" ]
}
