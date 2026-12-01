#!/usr/bin/env bash
# Copies the public headers of the FreeRTOS kernel into freertos/ unchanged, and records the version and a checksum of
# every file in freertos/VENDORED (tools/check.sh verifies it, so a hand edit of a vendored header is caught).
#
#   tools/vendor.sh            latest released tag (V<major>.<minor>.<patch>)
#   tools/vendor.sh V11.3.3    a specific tag
#
# After updating, run tools/check.sh, tools/selftest.sh and tools/api-coverage.py: a changed prototype shows up as a
# compile error in a stub, a new public function as MISSING in the coverage report.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
URL="${FREERTOS_KERNEL_URL:-https://github.com/FreeRTOS/FreeRTOS-Kernel.git}"
OWN="portmacro.h fake_freertos.h fff.h" # our files in freertos/, never overwritten or listed as vendored

TAG="${1:-}"
if [ -z "$TAG" ]; then
	TAG="$(git ls-remote --tags "$URL" 'V[0-9]*' | grep -v '\^{}' | sed 's#.*refs/tags/##' \
		| grep -E '^V[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)"
fi
echo "vendoring FreeRTOS kernel $TAG"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
git clone -q --depth 1 --branch "$TAG" "$URL" "$TMP/kernel" 2>/dev/null
COMMIT="$(git -C "$TMP/kernel" rev-parse HEAD)"

# drop the previously vendored files (those listed in VENDORED), then copy the new set
if [ -f "$ROOT/freertos/VENDORED" ]; then
	grep -v '^#' "$ROOT/freertos/VENDORED" | awk '{print $2}' | while read -r f; do rm -f "$ROOT/freertos/$f"; done
fi
for h in "$TMP"/kernel/include/*.h; do
	name="$(basename "$h")"
	case " $OWN " in *" $name "*) echo "refusing to overwrite our own $name" >&2; exit 1 ;; esac
	cp "$h" "$ROOT/freertos/$name"
done
cp "$TMP/kernel/LICENSE.md" "$ROOT/LICENSE-FreeRTOS.md"

{
	echo "# Unmodified headers of the FreeRTOS kernel (MIT, see ../LICENSE-FreeRTOS.md). Written by tools/vendor.sh."
	echo "# kernel: $TAG"
	echo "# commit: $COMMIT"
	echo "# source: $URL"
	(cd "$ROOT/freertos" && for h in $(cd "$TMP/kernel/include" && ls *.h); do sha256sum "$h"; done)
} > "$ROOT/freertos/VENDORED"
echo "done: $(grep -vc '^#' "$ROOT/freertos/VENDORED") headers from $TAG ($COMMIT)"
