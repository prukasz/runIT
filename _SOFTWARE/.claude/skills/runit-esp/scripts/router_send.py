"""Send router requests by hand and show what comes back.

  python router_send.py --port COM10 "SYS TASKS" "LOG CONFIG" "u SYS PING"
  python router_send.py --port COM10 "LOG ERRORS 00" "WIFI STATUS"
  python router_send.py --port COM10 "26 00 09"
  python router_send.py --port socket://localhost:5555 "SYS SAFE"

Each argument is one request:
  by name  "<MODULE> <COMMAND> [payload hex]": the module and command as the descriptors name them (contract_*.json);
           a command with both sides is read without a payload and written with one; a service with a contract_id
           (PROVIDER) addresses id 0xFF (none, as LIST takes): another id goes in hex
  in hex   "[key][dir][op...][args]" as the router takes it (spaces optional), sent as typed
Prefix "u " for the urgent flag. The link opens a client session (SYS_SESSION.MD). Prints the request, the answer
decoded by its descriptor (an error answer as its record), and every PUSH and log line that arrived meanwhile.
Names and numbers come from runit_defs (the current descriptors): `--list` prints the modules and their commands.
"""

from __future__ import annotations

import argparse
import time

from router_link import FLAG_URGENT, STREAM_ERRORS, STREAM_LOGS, STREAM_NAMES, Link, by_name, command, decode_record
from router_link import defs

READ, WRITE = defs.sym("CMD_DIR_READ"), defs.sym("CMD_DIR_WRITE")


def parse(arg: str) -> tuple[bool, bytes]:
    """(urgent, [key][dir][op...][args]) of one argument."""
    words = arg.split()
    urgent = bool(words) and words[0] == "u"
    words = words[1:] if urgent else words
    if len(words) >= 2 and words[0].upper() in defs.services():
        keys = by_name(words[0].upper(), words[1].upper())
        payload = bytes.fromhex("".join(words[2:]))
        c = command(keys) or {}
        r, w = "read" in c, "write" in c
        dir = WRITE if (w and (payload or not r)) else READ
        return urgent, keys[:1] + bytes([dir]) + keys[1:] + payload
    return urgent, bytes.fromhex("".join(words))


def show_stream(stream: int, payload: bytes) -> str:
    name = STREAM_NAMES.get(stream, f"0x{stream:02x}")
    if stream == STREAM_ERRORS:
        return f"  << {name}: {decode_record(payload)}"
    if stream == STREAM_LOGS:
        return f"  << {name}: {payload.decode(errors='replace').rstrip()}"
    return f"  << {name}: {payload.hex(' ')}"


def list_commands() -> None:
    for name, svc in sorted(defs.services().items(), key=lambda kv: int(kv[1]["router_key"])):
        for c in svc.get("commands", []):
            sides = "/".join(s for s in ("read", "write") if s in c)
            print(f"{name:<14} {c['id']:<20} {sides:<11} {c.get('label', '')}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port")
    ap.add_argument("--wait", type=float, default=0.4, help="seconds to keep listening after the answer")
    ap.add_argument("--list", action="store_true", help="print the modules and their commands, then exit")
    ap.add_argument("packets", nargs="*")
    a = ap.parse_args()
    if a.list:
        list_commands()
        return
    if not a.port or not a.packets:
        ap.error("--port and at least one request are needed")

    with Link(a.port) as link:
        for arg in a.packets:
            urgent, body = parse(arg)
            t0 = link.mark()
            seq = link.next_seq()
            print(f">> seq {seq} {body.hex(' ')}" + ("   (urgent)" if urgent else ""))
            link.send_raw(seq, FLAG_URGENT if urgent else 0, body)
            resp = link.wait_response(seq, 2.0)
            if not resp:
                print("  << (no answer)")
            elif resp.ok and resp.returns:
                print(f"  << OK [{(resp.t - t0) * 1000:.0f} ms] {resp.value}")
            else:
                print(f"  << {resp}  [{(resp.t - t0) * 1000:.0f} ms]")
            time.sleep(a.wait)
            for ts, s, p in list(link.streams):
                if ts >= t0 and s != STREAM_LOGS:
                    print(show_stream(s, p))
            for l in link.logs_since(t0):
                print("  |", l)
            print()


if __name__ == "__main__":
    main()
