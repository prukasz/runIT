"""Keeps docs and tests in step with the code: the paths the docs name exist, and a code change comes with its docs and
its tests reviewed (the repo's git pre-commit hook).

  python tools/check_change.py          every doc's links and backticked paths exist (exit 1 when one does not)
  python tools/check_change.py --content
                                        every doc line that gives a firmware #define's value beside its name, or speaks
                                        of history (the hook holds the staged docs' added lines to the same rules)
  python tools/check_change.py --ack    the docs and tests of the staged changes were reviewed and need no edit:
                                        records it for these exact staged contents (staging another edit of those files
                                        needs a new --ack)
  python tools/check_change.py --pre-commit
                                        the git pre-commit hook (tools/git-hooks/pre-commit): fails while a doc names a
                                        missing path, while an added doc line breaks a --content rule, while an
                                        added unit-test line sleeps or waits on the clock, while a staged firmware
                                        file names a runIT option (a Kconfig.runit's) without including its
                                        component's kconfig/<component>.h, or while a staged
                                        unit has none of its docs staged, or none of its tests where it has a place for
                                        them, and no --ack for it

A unit is a firmware component (its folder holds CMakeLists.txt), an app area (runit-app/src/<area>), templates, a tool,
the firmware's build files. Its docs: the component's own *.MD and AGENTS.md; the app's nearest folder doc (ENGINE.md,
BACKEND.md) and runit-app/AGENTS.md; templates/AGENTS.md; a tool's mentions in CLAUDE.md and the skills; the runit-esp
skill's build.md. Its tests: a component's host/ (HOST_TESTS.MD), an app area's runit-app/tests/<area>/. Tests,
generated files and docs themselves are no unit.
"""
import glob
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOC = re.compile(r"\.(md|MD)$")
SKIP_DOCS = ("runit-app/node_modules/", "runit-app/generated/", "runit-app/dist/", "runit-app/release/", "graphify-out/",
             "build/", "managed_components/", ".venv/", "runit-esp/build", "runit-esp/managed_components/",
             "runit-esp/test_host/vendor/")
LINK = re.compile(r"\]\(([^)\s]+)\)")
TICK = re.compile(r"`([^`\s]+)`")
PATH_ROOTS = ("runit-esp/", "runit-app/", "templates/", "tools/", ".claude/", "src/", "tests/", "electron/", "design/",
              "components/", "main/", "test_host/")
NOT_A_UNIT = re.compile(r"(^|/)(tests?|host)/|\.test\.tsx?$|^runit-app/generated/|^graphify-out/|package-lock\.json$|"
                        r"\.(md|MD|drawio|svg|png|lock)$|^\.(gitignore|graphifyignore|mcp\.json)$|^\.claude/")


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, encoding="utf-8").stdout


def files(*args):
    return [line for line in git(*args).splitlines() if line]


# ---- paths the docs name ---------------------------------------------------------------------------------------------

def docs():
    return [p for p in files("ls-files", "-co", "--exclude-standard") if DOC.search(p) and not p.startswith(SKIP_DOCS)]


def exists(path):
    return os.path.exists(os.path.join(ROOT, path))


def project_of(doc):
    for project in ("runit-app/", "runit-esp/"):
        if doc.startswith(project):
            return project
    return ""


def broken_paths(doc):
    text = open(os.path.join(ROOT, doc), encoding="utf-8").read()
    text = re.sub(r"```.*?```", "", text, flags=re.S)  # code blocks are examples, not references
    here = os.path.dirname(doc)
    found = []
    for target in LINK.findall(re.sub(r"`[^`]*`", "", text)):
        target = target.split("#")[0]
        if not target or re.match(r"[a-z]+:", target):
            continue
        if not exists(os.path.normpath(os.path.join(here, target))):
            found.append(target)
    for token in TICK.findall(text):
        token = token.rstrip(".,:;)")
        if not token.startswith(PATH_ROOTS) or re.search(r"[*<>{}|$…]|\.\.\.", token):
            continue
        tries = [token, os.path.join(here, token), project_of(doc) + token, "runit-esp/" + token,
                "runit-app/" + token]
        if not any(exists(os.path.normpath(t)) for t in tries):
            found.append(token)
    return found


def check_paths():
    problems = {}
    for doc in docs():
        bad = broken_paths(doc)
        if bad:
            problems[doc] = bad
    return problems


# ---- what a doc line may not say -------------------------------------------------------------------------------------

DEFINE = re.compile(r"^\s*#define\s+([A-Z][A-Z0-9_]+)\s+\(?\s*(0x[0-9A-Fa-f]+|\d+)[uUlL]*\s*\)?\s*(?://.*|/\*.*)?$")
X_ROW = re.compile(r"\bX\(\s*(?:[A-Za-z_]\w*\s*,\s*)?([A-Z][A-Z0-9_]+)\s*,\s*(0x[0-9A-Fa-f]+|\d+)\b")
NUMBER = re.compile(r"\b(0x[0-9A-Fa-f]+|\d+)\b")
NAME = re.compile(r"\b[A-Z][A-Z0-9_]{2,}\b")
# a value right beside a name: `NAME` (512), `NAME` = 5, | `NAME` | 2 |, `0xFE` `NAME`
AFTER = re.compile(r"[`*\s]*(?:\(|=|\||:)\s*[`(*]*\s*(?:default\s+)?(0x[0-9A-Fa-f]+|\d+)\b")
BEFORE = re.compile(r"\b(0x[0-9A-Fa-f]+|\d+)[`*\s]*(?:=|\(|:)?[`*\s]*$")
HISTORY = re.compile(r"\b(legacy|formerly|previously|deprecated|used to be|ported from|moved from|renamed from|was renamed|"
                     r"the old (firmware|app|format|frame|version|code|name|api)|anymore)\b", re.I)
_defines = None


def number(text):
    return int(text, 16) if text.lower().startswith("0x") else int(text)


def defines():
    """{NAME: value} of the firmware's numeric #defines and X-table rows (an error's code, an op's number)."""
    global _defines
    if _defines is None:
        _defines = {}
        for path in glob.glob(os.path.join(ROOT, "runit-esp", "components", "**", "*.[ch]"), recursive=True):
            for line in open(path, encoding="utf-8", errors="ignore"):
                m = DEFINE.match(line) or X_ROW.search(line)
                if m:
                    _defines[m.group(1)] = number(m.group(2))
    return _defines


def line_problems(line):
    found = []
    text = re.sub(r"^\s*(\d+\.|[-*])\s+", "", line)  # a list item's number is no value
    for m in NAME.finditer(text):
        value = defines().get(m.group(0))
        if value is None or value < 2:
            continue
        after = AFTER.match(text, m.end())
        before = BEFORE.search(text[:m.start()])
        if any(n and number(n.group(1)) == value for n in (after, before)):
            found.append(f"gives the value of {m.group(0)} ({value}): name it only")
    m = HISTORY.search(line)
    if m:
        found.append(f'speaks of history ("{m.group(0)}"): describe the current state only')
    return sorted(set(found))


def fenced(lines):
    """The 1-based numbers of the lines inside ``` code blocks (examples, not prose)."""
    inside, out = False, set()
    for n, line in enumerate(lines, 1):
        if line.lstrip().startswith("```"):
            inside = not inside
        elif inside:
            out.add(n)
    return out


def added_doc_lines():
    """(doc, line number, text) of every prose line the staged docs add (code blocks left out)."""
    out, doc, at, skip = [], None, 0, set()
    for line in git("diff", "--cached", "-U0", "--relative", "--no-color").splitlines():
        if line.startswith("+++ "):
            doc = line[6:] if line.startswith("+++ b/") and DOC.search(line) else None
            skip = fenced(git("show", ":./" + doc).splitlines()) if doc else set()
        elif line.startswith("@@"):
            at = int(re.search(r"\+(\d+)", line).group(1))
        elif doc and line.startswith("+"):
            if at not in skip:
                out.append((doc, at, line[1:]))
            at += 1
    return out


# A unit test (FIRST: fast, independent, repeatable) never sleeps, waits on the clock or starts a thread: a firmware
# host test runs the tasks with host_idle / host_ms (HOST_TESTS.MD), an app test uses vitest's fake timers. The board's
# suites (runit-app/tests/hardware, tests/browser) are not unit tests.
UNIT_TEST = re.compile(r"^runit-esp/components/.*/host/.*\.[ch]$|^runit-app/tests/(?!hardware/|browser/).*\.(ts|tsx|mjs)$")
SLEEP = re.compile(r"\b(vTaskDelay|vTaskDelayUntil|usleep|nanosleep|Sleep|sleep|pthread_create|setTimeout|setInterval)\s*\(")


def added_test_sleeps():
    """(file, line number, what) of every line the staged unit tests add that sleeps, waits on the clock or makes a
    thread."""
    out, path, at = [], None, 0
    for line in git("diff", "--cached", "-U0", "--relative", "--no-color").splitlines():
        if line.startswith("+++ "):
            path = line[6:] if line.startswith("+++ b/") and UNIT_TEST.search(line[6:]) else None
        elif line.startswith("@@"):
            at = int(re.search(r"\+(\d+)", line).group(1))
        elif path and line.startswith("+"):
            m = SLEEP.search(line[1:])
            if m:
                out.append(f"  {path}:{at}: {m.group(1)}")
            at += 1
    return out


def content_problems(lines):
    return [f"  {doc}:{n}: {problem}" for doc, n, text in lines for problem in line_problems(text)]


# A firmware file that names an option of a runIT component (its Kconfig.runit) includes that component's
# kconfig/<component>.h (runit-esp/tools/runit_config.py): without it `#if CONFIG_X` reads 0 and builds.
FIRMWARE_CODE = re.compile(r"^runit-esp/(components|main)/(?!.*/host/).*\.[ch]$")
COMMENT = re.compile(r"/\*.*?\*/|//[^\n]*|\"(?:\\.|[^\"\\\n])*\"", re.S)


def option_owners():
    """{CONFIG_NAME: the folder of the component whose Kconfig.runit has it}."""
    out = {}
    for k in glob.glob(os.path.join(ROOT, "runit-esp", "components", "**", "Kconfig.runit"), recursive=True):
        comp = os.path.basename(os.path.dirname(k))
        for name in re.findall(r"^\s*config\s+(\w+)", open(k, encoding="utf-8").read(), re.M):
            out["CONFIG_" + name] = comp
    return out


def missing_option_includes(paths):
    owners, out = option_owners(), []
    for path in filter(FIRMWARE_CODE.search, paths):
        text = git("show", f":{path}")
        code = COMMENT.sub("", text)
        for comp in sorted({owners[s] for s in re.findall(r"\bCONFIG_\w+", code) if s in owners}):
            if f'#include "kconfig/{comp}.h"' not in text:
                out.append(f"  {path}: kconfig/{comp}.h")
    return out


# ---- the docs of a change --------------------------------------------------------------------------------------------

def tests_of(unit):
    """Where a unit's tests are (a folder prefix), or None when it has no place for tests."""
    if unit.startswith("runit-esp/components/"):
        return unit + "/host/"
    if unit.startswith("runit-app/src/"):
        return "runit-app/tests/" + unit.split("/")[2] + "/"
    return None


def unit_of(path):
    """(unit name, its docs) for a changed file, or None when it is no unit."""
    if NOT_A_UNIT.search(path):
        return None
    if path.startswith("runit-esp/components/"):
        folder = os.path.dirname(path)
        while folder.count("/") > 2 and not exists(folder + "/CMakeLists.txt"):
            folder = os.path.dirname(folder)
        own = [f"{folder}/{n}" for n in sorted(os.listdir(os.path.join(ROOT, folder))) if DOC.search(n)] \
            if exists(folder) else []
        return folder, own or [".claude/skills/runit-esp/SKILL.md"]
    if path.startswith("runit-esp/test_host/"):
        return "runit-esp/test_host", ["runit-esp/test_host/HOST_TESTS.MD"]
    if path.startswith("runit-esp/"):
        return "runit-esp build", [".claude/skills/runit-esp/build.md"]
    if path.startswith("runit-app/src/"):
        folder, near = os.path.dirname(path), []
        while folder != "runit-app" and not near:
            if exists(folder):
                near = [f"{folder}/{n}" for n in sorted(os.listdir(os.path.join(ROOT, folder))) if DOC.search(n)]
            folder = os.path.dirname(folder)
        area = "/".join(path.split("/")[:4]) if path.count("/") > 3 else os.path.dirname(path)
        return area, near + ["runit-app/AGENTS.md"]
    if path.startswith("runit-app/"):
        return "runit-app", ["runit-app/AGENTS.md"]
    if path.startswith("templates/"):
        return "templates", ["templates/AGENTS.md", ".claude/skills/runit-templates/SKILL.md"]
    if path.startswith("tools/"):
        name = os.path.basename(path)
        mention = [d for d in ["CLAUDE.md", *files("ls-files", ".claude/skills")]
                   if DOC.search(d) and exists(d) and name in open(os.path.join(ROOT, d), encoding="utf-8").read()]
        return path, mention or ["CLAUDE.md"]
    return None


def staged():
    """The staged files, paths from _SOFTWARE (outside it: none)."""
    return files("diff", "--cached", "--name-only", "--relative")


def staged_blob(path):
    entry = git("ls-files", "-s", "--", path).split()
    return entry[1] if entry else "deleted"


def stamp_file():
    return os.path.join(ROOT, git("rev-parse", "--git-path", "docs-reviewed").strip())


def unreviewed(paths):
    """{unit: (docs to review or [], tests folder to look at or None, its changed files)} for the units with no doc,
    or no test where they have a place for tests, among `paths`, and no --ack of these contents."""
    try:
        acked = json.load(open(stamp_file()))
    except (OSError, ValueError):
        acked = {}
    units = {}
    for path in paths:
        unit = unit_of(path)
        if unit:
            units.setdefault(unit[0], (unit[1], []))[1].append(path)
    out = {}
    for unit, (unit_docs, changed_files) in units.items():
        if all(acked.get(p) == staged_blob(p) for p in changed_files):
            continue
        tests = tests_of(unit)
        need_docs = [] if set(unit_docs) & set(paths) else unit_docs
        need_tests = tests if tests and not any(p.startswith(tests) for p in paths) else None
        if need_docs or need_tests:
            out[unit] = (need_docs, need_tests, changed_files)
    return out


# ---- entry points ----------------------------------------------------------------------------------------------------

def report_paths(problems):
    return "\n".join(f"  {doc}: " + ", ".join(bad) for doc, bad in sorted(problems.items()))


def pre_commit():
    message = []
    problems = check_paths()
    if problems:
        message.append("Docs name paths that do not exist (fix the doc or the path):\n" + report_paths(problems))
    content = content_problems(added_doc_lines())
    if content:
        message.append("Added doc lines break the docs' rules:\n" + "\n".join(content))
    sleeps = added_test_sleeps()
    if sleeps:
        message.append("A unit test sleeps, waits on the clock or makes a thread (FIRST, CLAUDE.md): run the firmware's "
                       "tasks with host_idle / host_ms (HOST_TESTS.MD), use fake timers in an app test:\n"
                       + "\n".join(sleeps))
    options = missing_option_includes(staged())
    if options:
        message.append("A firmware file names a runIT option without its component's header (an `#if` on it would "
                       "read 0): add the #include:\n" + "\n".join(options))
    pending = unreviewed(staged())
    if pending:
        lines = []
        for unit, (need_docs, need_tests, changed_files) in sorted(pending.items()):
            shown = ", ".join(changed_files[:4]) + (f" (+{len(changed_files) - 4})" if len(changed_files) > 4 else "")
            lines.append(f"  {unit}: changed {shown}")
            if need_docs:
                lines.append("    docs: " + ", ".join(need_docs))
            if need_tests:
                there = "" if exists(need_tests) else " (none yet)"
                lines.append(f"    tests: {need_tests}{there}")
        message.append("Code staged without its docs or tests. Read each doc below against the change and edit what it "
                       "makes stale; add or change the tests that the change calls for (a new behaviour, a fixed bug; "
                       "host tests never sleep or wait: HOST_TESTS.MD). Stage them too. If nothing needs it, run "
                       "`python tools/check_change.py --ack` and commit again:\n" + "\n".join(lines))
    if message:
        print("Commit stopped by tools/check_change.py.\n" + "\n\n".join(message), file=sys.stderr)
        return 1
    return 0


def main():
    if "--pre-commit" in sys.argv:
        return pre_commit()
    if "--content" in sys.argv:
        lines = []
        for d in docs():
            text = open(os.path.join(ROOT, d), encoding="utf-8").read().splitlines()
            skip = fenced(text)
            lines += [(d, n, t) for n, t in enumerate(text, 1) if n not in skip]
        found = content_problems(lines)
        print("\n".join(found) + f"\n{len(found)} lines break the docs' rules" if found else "every doc line keeps the rules")
        return 1 if found else 0
    if "--ack" in sys.argv:
        paths = staged()
        if not paths:
            print("nothing staged: stage the change first, then --ack")
            return 1
        json.dump({p: staged_blob(p) for p in paths}, open(stamp_file(), "w"), indent=0)
        print(f"reviewed: the docs and tests of {len({u[0] for p in paths if (u := unit_of(p))})} units, "
              f"{len(paths)} staged files")
        return 0
    problems = check_paths()
    if problems:
        print("Docs name paths that do not exist:\n" + report_paths(problems))
        return 1
    print(f"{len(docs())} docs: every path they name exists")
    return 0


if __name__ == "__main__":
    sys.exit(main())
