"""The Claude Code SessionStart hook (.claude/settings.json) that puts the guide to this repo's code tools (clangd,
graphify) into a session's context.

  python tools/agent_hint.py --session-start
"""
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

GUIDE = """CODE TOOLS (use them before grep):
- One firmware C symbol (where it is defined, every caller, what it calls, its type): the clangd MCP server.
  mcp__clangd__find_workspace_symbols (find the symbol by name), mcp__clangd__find_definition,
  mcp__clangd__find_references, mcp__clangd__prepare_call_hierarchy + get_incoming_calls / get_outgoing_calls,
  mcp__clangd__get_hover, mcp__clangd__get_diagnostics. Macros are expanded (X tables, P_OPERATIONS).
- Structure across firmware and app (how modules connect, what a change affects, a path between two things):
  graphify (graphify-out/, {graph}): `graphify query "..."`, `graphify explain "X"`, `graphify path "A" "B"`,
  `graphify affected "X"`; hubs in graphify-out/GRAPH_REPORT.md.
- Grep / grep only for exact text: a string, a log line, a comment, a file name."""


def graph_age():
    report = os.path.join(ROOT, "graphify-out", "GRAPH_REPORT.md")
    if not os.path.exists(report):
        return "no graph yet: run tools/graphify_pp.py"
    return "built " + time.strftime("%Y-%m-%d %H:%M", time.localtime(os.path.getmtime(report)))


def main():
    print(GUIDE.format(graph=graph_age()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
