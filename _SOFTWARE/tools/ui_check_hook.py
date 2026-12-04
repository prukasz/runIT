"""Claude Code hook: a change to the app's UI is not finished until it was seen in the desktop app.

--edit (PostToolUse, Edit|Write|MultiEdit): an edit of a .tsx or .css file under runit-app/src marks the session's UI as
changed (a file in the system's temp folder, named by the session).
--stop (Stop): while the UI changed after the last screenshot (`npm run shot` in runit-app, runit-app/tools/shot.mjs),
the turn does not end: the agent is told to look at the change in the app first. Told once: the next stop goes through
(the app may not be running), and the agent then says it did not check the screen.
"""
import json
import os
import sys
import tempfile

TEMP = tempfile.gettempdir()
SHOT = os.path.join(TEMP, "runit-shot.png")


def mark_of(session):
    return os.path.join(TEMP, f"runit-ui-edit-{session}")


def is_ui(path):
    p = path.replace("\\", "/")
    return "/runit-app/src/" in p and p.endswith((".tsx", ".css"))


def main():
    data = json.load(sys.stdin)
    mark = mark_of(data.get("session_id", "none"))
    if sys.argv[1] == "--edit":
        if is_ui(data.get("tool_input", {}).get("file_path", "")):
            with open(mark, "w") as f:
                f.write("")
        return
    if not os.path.exists(mark):
        return
    if os.path.exists(SHOT) and os.path.getmtime(SHOT) > os.path.getmtime(mark):
        os.remove(mark)
        return
    if data.get("stop_hook_active"):
        os.remove(mark)
        return
    print(json.dumps({"decision": "block", "reason":
        "The app's UI changed (runit-app/src .tsx/.css) and nobody looked at it. Open the changed screen in the desktop "
        "app and look at it before saying it is done: in runit-app `npm run shot -- --eval \"<js that opens the screen>\"` "
        "(the app runs with `npm run app -- --remote-debugging-port=9345`), then Read the PNG it prints and check every "
        "state the change touches. If the app cannot be run, say plainly that the screen was not checked."}))


main()
