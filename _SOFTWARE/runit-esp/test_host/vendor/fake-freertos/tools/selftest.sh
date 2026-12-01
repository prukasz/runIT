#!/usr/bin/env bash
# Builds the tests/ programs against every stub and runs them: the behaviour of the models (selftest.c) and that
# an fff fake overrides a weak default (fff_override.c), not just that everything compiles.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
for t in selftest fff_override; do
	"${CC:-cc}" -std=c11 -Wall -Wextra -Werror -I "$ROOT/config" -I "$ROOT/freertos" "$ROOT/tests/$t.c" "$ROOT"/stubs/*.c -o "$OUT/$t"
	"$OUT/$t"
done
