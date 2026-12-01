#!/usr/bin/env bash
# Self-check, no consumer project needed:
#   1. the vendored kernel headers are byte-for-byte what tools/vendor.sh recorded (nobody edited them by hand)
#   2. every header compiles on its own after FreeRTOS.h with -Werror (the kernel itself requires FreeRTOS.h first)
#   3. every stub compiles with -Werror against the default configuration AND a minimal one (tests/config_min), because
#      stubs are built with the configuration of the project under test
#   4. tools/api-coverage.py: every public function the headers declare is defined by a stub or listed in tools/api-skip.txt
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CC="${CC:-cc}"
FAIL=0
FLAGS=(-std=c11 -Wall -Wextra -Werror)

echo "== vendored headers match freertos/VENDORED =="
if ! (cd "$ROOT/freertos" && grep -v '^#' VENDORED | sha256sum --quiet -c -); then
	echo "FAILED: a vendored header differs from the recorded checksum; re-run tools/vendor.sh instead of editing" >&2
	FAIL=1
fi

# Vendored headers that cannot stand alone on a host: MPU port only, need a specific C library (newlib/picolibc), or
# the deprecated alias of stack_macros.h that #warns on inclusion.
NOT_STANDALONE=" mpu_prototypes.h newlib-freertos.h picolibc-freertos.h StackMacros.h "

echo "== headers (freertos/) =="
while IFS= read -r -d '' hdr; do
	name="$(basename "$hdr")"
	[ "$name" = FreeRTOS.h ] && continue
	case "$NOT_STANDALONE" in *" $name "*) continue ;; esac
	echo "  $name"
	if ! printf '#include <stddef.h>\n#include "FreeRTOS.h"\n#include "%s"\n' "$name" \
		| "$CC" "${FLAGS[@]}" -I "$ROOT/config" -I "$ROOT/freertos" -fsyntax-only -x c -; then
		echo "FAILED: $hdr" >&2
		FAIL=1
	fi
done < <(find "$ROOT/freertos" -name '*.h' -print0)
echo "  FreeRTOS.h"
printf '#include <stddef.h>\n#include "FreeRTOS.h"\n' | "$CC" "${FLAGS[@]}" -I "$ROOT/config" -I "$ROOT/freertos" -fsyntax-only -x c - || FAIL=1

echo "== stubs (stubs/), default and minimal configuration =="
while IFS= read -r -d '' src; do
	for cfg in "$ROOT/config" "$ROOT/tests/config_min"; do
		echo "  $(basename "$src") [$(basename "$cfg")]"
		if ! "$CC" "${FLAGS[@]}" -I "$cfg" -I "$ROOT/freertos" -c "$src" -o /dev/null; then
			echo "FAILED: $src with $cfg" >&2
			FAIL=1
		fi
	done
done < <(find "$ROOT/stubs" -name '*.c' -print0)

echo "== API coverage =="
python3 -I "$ROOT/tools/api-coverage.py" || FAIL=1

if [ "$FAIL" -ne 0 ]; then
	echo "check.sh: FAILED" >&2
	exit 1
fi
echo "check.sh: OK"
