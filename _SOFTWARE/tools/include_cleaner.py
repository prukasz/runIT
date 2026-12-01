"""Unused and missing #includes in the firmware's own C files (runit-esp/components, runit-esp/main).

Runs clang-tidy's misc-include-cleaner from ESP-IDF's esp-clang over runit-esp/build/compile_commands.json
(build the firmware first). The GCC-only flags are dropped and the system includes are taken from the
toolchain's gcc (its C library only), as clangd does with --query-driver.

Usage: python tools/include_cleaner.py [--missing] [--fix] [path filter ...]
  path filter   only files whose path contains it, e.g. sys/sys_render or vm_core
  --missing     also report symbols whose declaring header is not included directly (strict, many hits: the code
                relies on component headers that include what they need)
  --fix         apply the fixes (removes the unused includes; with --missing also adds the missing ones)
FreeRTOS.h (must come before the other FreeRTOS headers) and lvgl.h (umbrella header) are never reported.
"""
import glob
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ESP = os.path.join(ROOT, "runit-esp")
CDB = os.path.join(ESP, "build", "compile_commands.json")
OWN = re.compile(r"runit-esp[/\\](components|main)[/\\]")
DROP = {"-mlongcalls", "-mdisable-hardware-atomics", "-mno-target-align", "-fno-shrink-wrap",
        "-fstrict-volatile-bitfields", "-fno-tree-switch-conversion", "-fzero-init-padding-bits=all",
        "-fno-malloc-dce", "-fdiagnostics-color=always"}
DROP_PREFIX = ("-specs=", "-W", "-fmacro-prefix-map=")
IGNORE = r"FreeRTOS\.h;lvgl\.h"
WARNING = re.compile(r"^(.*?):(\d+):\d+: warning: (.*) \[misc-include-cleaner\]$")
ERROR = re.compile(r"^(.*?):(\d+):\d+: error: (.*)$")


def clang_tidy():
    found = sorted(glob.glob("C:/Espressif/tools/esp-clang/*/esp-clang/bin/clang-tidy.exe"))
    if not found:
        sys.exit("clang-tidy from esp-clang not found under C:/Espressif/tools/esp-clang")
    return found[-1]


def system_includes(argv):
    """The C library's include dirs as gcc reports them, with the command's -specs (picolibc)."""
    specs = [a for a in argv if a.startswith("-specs=")]
    out = subprocess.run([argv[0], *specs, "-E", "-v", "-x", "c", "-"], input="", capture_output=True, text=True).stderr
    lines = out.split("#include <...> search starts here:")[1].split("End of search list.")[0]
    paths = [os.path.normpath(line.strip()) for line in lines.splitlines() if line.strip()]
    return [p for p in paths if "lib" + os.sep + "gcc" not in p]  # clang brings its own compiler headers


def split(command):
    """The command's arguments, @response files expanded; Windows backslashes become slashes, escaped quotes stay."""
    args = []
    for arg in shlex.split(re.sub(r'\\(?!")', "/", command)):
        args += split(open(arg[1:]).read().replace("\n", " ")) if arg.startswith("@") else [arg]
    return args


def clang_args(argv, isystem):
    args, skip = [argv[0], "--target=xtensa-esp32s3-elf"], False
    for arg in argv[1:]:
        if skip:
            skip = False
        elif arg == "-o":
            skip = True
        elif arg not in DROP and not arg.startswith(DROP_PREFIX):
            args.append(arg)
    for path in isystem:
        args += ["-isystem", path]
    return args


def main():
    flags = [a for a in sys.argv[1:] if a.startswith("--")]
    filters = [a.replace("\\", "/") for a in sys.argv[1:] if not a.startswith("--")]
    if not os.path.exists(CDB):
        sys.exit("no runit-esp/build/compile_commands.json: build the firmware first (runit-esp/build.ps1)")

    entries = [e for e in json.load(open(CDB)) if OWN.search(e["file"])]
    entries = [e for e in entries if not filters or any(f in e["file"].replace("\\", "/") for f in filters)]
    if not entries:
        sys.exit("no files match")

    isystem = system_includes(split(entries[0]["command"]))

    tidy = clang_tidy()
    missing = "true" if "--missing" in flags else "false"
    options = "{CheckOptions: {misc-include-cleaner.MissingIncludes: %s, misc-include-cleaner.IgnoreHeaders: '%s'}}" % (
        missing, IGNORE)
    with tempfile.TemporaryDirectory() as tmp:
        db = [{"directory": e["directory"], "file": e["file"],
               "arguments": clang_args(split(e["command"]), isystem)} for e in entries]
        json.dump(db, open(os.path.join(tmp, "compile_commands.json"), "w"))

        def run(entry):
            cmd = [tidy, "-p", tmp, "--quiet", "--checks=-*,misc-include-cleaner", "--config=" + options, entry["file"]]
            if "--fix" in flags:
                cmd.append("--fix")
            return subprocess.run(cmd, capture_output=True, text=True).stdout

        with ThreadPoolExecutor(os.cpu_count()) as pool:
            outputs = list(pool.map(run, entries))

    found, errors = {}, set()
    for out in outputs:
        for line in out.splitlines():
            m = WARNING.match(line)
            e = ERROR.match(line)
            if e:
                errors.add(f"{os.path.relpath(e.group(1), ESP)}:{e.group(2)}: {e.group(3)}".replace("\\", "/"))
            if m:
                path = os.path.relpath(m.group(1), ESP).replace("\\", "/")
                found.setdefault(path, set()).add((int(m.group(2)), m.group(3)))
    for path in sorted(found):
        print(path)
        for line, text in sorted(found[path]):
            print(f"  {line}: {text}")
    for error in sorted(errors):
        print("error: " + error)
    total = sum(len(v) for v in found.values())
    print(f"{len(entries)} files checked, {total} include issues in {len(found)} files" + (", fixed" if "--fix" in flags else ""))


if __name__ == "__main__":
    main()
