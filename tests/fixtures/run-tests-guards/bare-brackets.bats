# A fixture for tests/run-tests.sh's bare-[[ guard (#752), copied into a
# scratch tree by tests/unit/gates.bats and never run where it stands. Every
# assertion here holds, so bats is green on any bash; each line marked
# `refused` is one the guard must name, and it names no other.

check_yes() {
  [[ "$1" == yes ]]  # refused: a helper's line that does not end it
  true
}

@test "a [[ ]] on a line of its own, mid-test" {
  x=yes
  [[ "$x" == yes ]]  # refused
  true
}

@test "a [[ ]] after another command on its line" {
  x=yes
  [ -n "$x" ]; [[ "$x" == yes ]]  # refused
  true
}

@test "a [[ ]] that ends an || list, mid-test" {
  x=yes
  [ -z "$x" ] || [[ "$x" == yes ]]  # refused
  true
}

@test "a (( )) mid-test" {
  n=2
  (( n == 2 ))  # refused
  true
}

@test "a [[ ]] in a loop, a group and an if body" {
  for x in yes; do
    [[ "$x" == yes ]]  # refused
  done
  { [[ "$x" == yes ]]; }  # refused
  if true; then
    [[ "$x" == yes ]]  # refused
  fi
  check_yes yes
}
