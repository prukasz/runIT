#!/usr/bin/env python3
"""Reports which functions the vendored FreeRTOS headers declare that no stub defines.

Usage: tools/api-coverage.py [config-dir]     (default config: config/FreeRTOSConfig.h)

Run it with the default (full) configuration. With a reduced one the headers still declare the disabled APIs, as the
real kernel does, but the gated stubs correctly do not define them, so the report would list them as missing.

The declarations come from the real kernel headers (gcc -aux-info), so the list follows the configuration: an API the
config hides is not expected. Functions that belong to the kernel internals, the port layer, co-routines or the
application are listed in tools/api-skip.txt with a reason; everything else must be defined by a stub or this exits 1.
"""
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HEADERS = ["FreeRTOS.h", "task.h", "queue.h", "semphr.h", "timers.h", "event_groups.h", "message_buffer.h", "croutine.h"]


def declared(include_dirs, tmp):
    src = os.path.join(tmp, "all.c")
    with open(src, "w") as f:
        f.write("#include <stddef.h>\n" + "".join('#include "%s"\n' % h for h in HEADERS))
    aux = os.path.join(tmp, "aux.txt")
    cmd = ["cc", "-std=c11", "-fsyntax-only", "-aux-info", aux] + ["-I" + d for d in include_dirs] + [src]
    subprocess.run(cmd, check=True, capture_output=True)
    names = set()
    for line in open(aux):
        m = re.match(r"/\* (.+?):\d+:[A-Z]+ \*/ extern (.*)", line)
        if not m or not os.path.abspath(m.group(1)).startswith(os.path.join(ROOT, "freertos") + os.sep):
            continue
        head = m.group(2).split(" (")[0]
        n = re.search(r"([A-Za-z_]\w*)\s*$", head)
        if n:
            names.add(n.group(1))
    return names


def defined(include_dirs, tmp):
    names = set()
    for stub in sorted(os.listdir(os.path.join(ROOT, "stubs"))):
        if not stub.endswith(".c"):
            continue
        obj = os.path.join(tmp, stub + ".o")
        cmd = ["cc", "-std=c11", "-c", "-o", obj] + ["-I" + d for d in include_dirs] + [os.path.join(ROOT, "stubs", stub)]
        subprocess.run(cmd, check=True, capture_output=True)
        out = subprocess.run(["nm", "--defined-only", obj], check=True, capture_output=True, text=True).stdout
        names |= {l.split()[-1] for l in out.splitlines() if l.split()[-2:-1] and l.split()[-2] in "TtWw"}
    return names


def skipped():
    skip = {}
    with open(os.path.join(ROOT, "tools", "api-skip.txt")) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#"):
                name, _, why = line.partition(" ")
                skip[name] = why.strip()
    return skip


def main():
    dirs = [os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, "config"), os.path.join(ROOT, "freertos")]
    with tempfile.TemporaryDirectory() as tmp:
        want = declared(dirs, tmp)
        have = defined(dirs, tmp)
    skip = skipped()
    missing = sorted(want - have - set(skip))
    stale = sorted(n for n in skip if n in have)
    print("declared by the headers: %d, defined by stubs: %d, skipped on purpose: %d" % (len(want), len(want & have), len(want & set(skip))))
    for n in missing:
        print("  MISSING  " + n)
    for n in stale:
        print("  note: %s is in api-skip.txt but a stub defines it" % n)
    return 1 if missing else 0


sys.exit(main())
