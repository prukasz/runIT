"""A board's state at a glance: every read the descriptors name, decoded, and the kept error history.

  python board_diag.py --port COM10
  python board_diag.py --port COM10 SYS WIFI        (only these modules)

Opens a client session (SYS_SESSION.MD), prints the board's hello (id, boot, build) and the kept error records
(LOG ERRORS, from the oldest), then runs every command whose read side takes no arguments, in every module the
descriptors list (contract_*.json), and prints each answer decoded by its descriptor: rows as a table, a struct as
name = value; a module not started answers with its error record. Nothing here is typed in: a new read command shows
up by itself, a renumbered one still works.
"""

from __future__ import annotations

import argparse
import sys

from router_link import Link, decode_record, defs

sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def table(rows: list[dict]) -> str:
    if not rows:
        return "    (none)"
    cols = list(rows[0])
    w = {c: max(len(c), *(len(str(r.get(c, ""))) for r in rows)) for c in cols}
    out = ["    " + "  ".join(c.ljust(w[c]) for c in cols)]
    out += ["    " + "  ".join(str(r.get(c, "")).ljust(w[c]) for c in cols) for r in rows]
    return "\n".join(out)


def show(value) -> str:
    if isinstance(value, list) and value and all(isinstance(r, dict) for r in value):
        return table(value)
    if isinstance(value, dict):
        return "\n".join(f"    {k} = {v}" for k, v in value.items())
    return f"    {value}"


def reads(only: list[str]) -> list[tuple[str, str, str]]:
    """(module, command, label) of every read side without arguments."""
    out = []
    for name, svc in sorted(defs.services().items(), key=lambda kv: int(kv[1]["router_key"])):
        if only and name not in only:
            continue
        for c in svc.get("commands", []):
            side = c.get("read")
            if side is not None and not (side.get("args") or {}).get("fields"):
                out.append((name, c["id"], c.get("label", "")))
    return out


def errors(link: Link) -> None:
    print("LOG ERRORS  (kept error records, oldest first)")
    i, total = 0, None
    while total is None or i < total:
        r = link.call("LOG", "ERRORS", bytes([i]))
        if not r or not r.ok or not r.data:
            print(f"    {r}" if r else "    (no answer)")
            return
        total = r.data[0]
        if len(r.data) > 1:
            rec = decode_record(r.data[1:])
            print(f"  [{i}] at {rec.time_ms} ms: {rec}")
        i += 1
    if not total:
        print("    (none)")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", required=True)
    ap.add_argument("modules", nargs="*", help="only these modules (as the descriptors name them: SYS, WIFI, ...)")
    a = ap.parse_args()
    only = [m.upper() for m in a.modules]

    with Link(a.port) as link:
        if not link.opened.is_set():
            sys.exit(f"no session on {a.port}: the board did not answer the hello")
        print(f"board {link.board_id:02x}  boot {link.boot_id:08x}  build {link.build_id:08x}\n")
        if not only or "LOG" in only:
            errors(link)  # first: a read refused below (a module not started) adds a record of its own
            print()
        for mod, cmd, label in reads(only):
            r = link.call(mod, cmd, dir=defs.sym("CMD_DIR_READ"))
            print(f"{mod} {cmd}  ({label})")
            if r is None:
                print("    (no answer)")
            elif not r.ok:
                print(f"    ERROR {r.record}")
            else:
                print(show(r.value))
            print()


if __name__ == "__main__":
    main()
