"""Claude Code hooks (.claude/settings.json) that steer an agent to the code tools of this repo before a text search.

  python tools/agent_hint.py --session-start   the tool guide, printed into the session's context
  python tools/agent_hint.py                   PreToolUse of Grep, Glob and Bash: a search for a bare C name in the
                                               firmware (Grep, or grep / rg in a shell) is stopped once and pointed to
                                               the clangd MCP tools and graphify; the same search again goes through
                                               (a text search is sometimes what is wanted). Other searches get a short
                                               reminder that the graph exists.
"""
import json
import os
import re
import shlex
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
C_NAME = re.compile(r"^(\\b)?([A-Za-z_][A-Za-z0-9_]{2,})(\\b)?(\\\(|\()?$")
FIRMWARE = re.compile(r"runit-esp|components|\.c\b|\.h\b|\*\.\[ch\]|\{c,h\}")

GUIDE = """CODE TOOLS (use them before grep):
- One firmware C symbol (where it is defined, every caller, what it calls, its type): the clangd MCP server.
  mcp__clangd__find_workspace_symbols (find the symbol by name), mcp__clangd__find_definition,
  mcp__clangd__find_references, mcp__clangd__prepare_call_hierarchy + get_incoming_calls / get_outgoing_calls,
  mcp__clangd__get_hover, mcp__clangd__get_diagnostics. Macros are expanded (X tables, P_OPERATIONS).
- Structure across firmware and app (how modules connect, what a change affects, a path between two things):
  graphify (graphify-out/, {graph}): `graphify query "..."`, `graphify explain "X"`, `graphify path "A" "B"`,
  `graphify affected "X"`; hubs in graphify-out/GRAPH_REPORT.md.
- Grep / grep only for exact text: a string, a log line, a comment, a file name.
A Grep for a bare C name in the firmware is stopped once and pointed here; the same search again goes through."""


def graph_age():
    report = os.path.join(ROOT, "graphify-out", "GRAPH_REPORT.md")
    if not os.path.exists(report):
        return "no graph yet: run tools/graphify_pp.py"
    return "built " + time.strftime("%Y-%m-%d %H:%M", time.localtime(os.path.getmtime(report)))


def searched_c_name(tool, data):
    """The bare C name a firmware search looks for, or None."""
    if tool == "Grep":
        pattern = data.get("pattern", "")
        scope = " ".join(str(data.get(k, "")) for k in ("path", "glob", "type"))
        m = C_NAME.match(pattern)
        if m and (FIRMWARE.search(scope) or data.get("type") == "c" or ("_" in m.group(2) and not scope.strip())):
            return m.group(2)
        return None
    if tool == "Bash":
        command = data.get("command", "")
        for part in re.split(r"&&|\|\||;|\|", command):
            try:
                words = shlex.split(part)
            except ValueError:
                continue
            if not words or words[0] not in ("grep", "rg"):
                continue
            args = [w for w in words[1:] if not w.startswith("-")]
            if len(args) >= 2 and FIRMWARE.search(" ".join(args[1:])):
                m = C_NAME.match(args[0])
                if m:
                    return m.group(2)
    return None


def seen_before(session, name):
    """True when this search was stopped once already in this session (then it goes through)."""
    path = os.path.join(tempfile.gettempdir(), f"runit-agent-hint-{session or 'none'}.json")
    try:
        seen = set(json.load(open(path)))
    except (OSError, ValueError):
        seen = set()
    if name in seen:
        return True
    seen.add(name)
    json.dump(sorted(seen), open(path, "w"))
    return False


def out(payload):
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", **payload}}))


def main():
    if "--session-start" in sys.argv:
        print(GUIDE.format(graph=graph_age()))
        return 0
    event = json.load(sys.stdin)
    tool = event.get("tool_name", "")
    name = searched_c_name(tool, event.get("tool_input") or {})
    if name and not seen_before(event.get("session_id"), name):
        out({"permissionDecision": "deny", "permissionDecisionReason": (
            f"`{name}` is a C name in the firmware: ask clangd, not grep. mcp__clangd__find_workspace_symbols "
            f"(query \"{name}\") finds it; then mcp__clangd__find_definition / find_references (file_path, "
            f"symbol_name \"{name}\") or prepare_call_hierarchy + get_incoming_calls / get_outgoing_calls. For how it "
            f"fits the rest: `graphify explain \"{name}\"` or `graphify affected \"{name}\"`. If you want its text "
            f"(a comment, a string, a log line), run the same search again: it goes through.")})
        return 0
    if tool in ("Grep", "Glob") and os.path.exists(os.path.join(ROOT, "graphify-out", "graph.json")):
        out({"additionalContext": "For structure (who calls X, how modules connect, impact of a change) use "
             "`graphify query/explain/path/affected` first; for one C symbol the mcp__clangd__ tools. Grep is for "
             "exact text."})
    return 0


if __name__ == "__main__":
    sys.exit(main())
