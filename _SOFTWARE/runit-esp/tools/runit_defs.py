"""The firmware's wire definitions for the board tools, from runit-app/generated/.

The first use regenerates runit-app/generated/ from the firmware's sources (templates/generate_*.py, about a second),
so the IDs, enums, errors, commands and their layouts are always the current firmware's, never typed in a tool.
Every tool and hardware test in `runit-esp/tools/` and the scripts of the runit-esp skill take their wire IDs from
here.
"""
from __future__ import annotations

import json
import struct
import subprocess
import sys
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GENERATED = ROOT / "runit-app" / "generated"
GENERATORS = ("generate_enums.py", "generate_limits.py", "generate_errors.py", "generate_bundle.py")


@lru_cache(maxsize=None)
def refresh() -> None:
    """Regenerates runit-app/generated/ once per run (the generators need only the standard library)."""
    for script in GENERATORS:
        r = subprocess.run([sys.executable, str(ROOT / "templates" / script)], cwd=ROOT, capture_output=True, text=True)
        if r.returncode:
            raise RuntimeError(f"templates/{script} failed:\n{r.stdout}{r.stderr}")


def _load_json(path: Path) -> dict:
    refresh()
    return json.loads(path.read_text(encoding="utf-8"))


@lru_cache(maxsize=None)
def _enums_by_symbol() -> dict[str, int]:
    doc = _load_json(GENERATED / "common" / "enums.json")
    out: dict[str, int] = {}
    for group in doc["enums"].values():
        for m in group["members"]:
            out[m["name"]] = int(m["value"])
    return out


@lru_cache(maxsize=None)
def _limits() -> dict[str, int]:
    doc = _load_json(GENERATED / "common" / "limits.json")
    return {name: int(entry["value"]) for name, entry in doc["limits"].items()}


@lru_cache(maxsize=None)
def _errors_by_name() -> dict[str, int]:
    doc = _load_json(GENERATED / "common" / "errors.json")
    out: dict[str, int] = {}
    for mod in doc["modules"]:
        for tag in mod["tags"]:
            out[tag["name"]] = int(tag["tag"])
    return out


@lru_cache(maxsize=None)
def _descriptors(folder: str) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for p in sorted((GENERATED / folder).glob("*.json")):
        doc = _load_json(p)
        out[doc["id"]] = doc
    return out


def sym(name: str) -> int:
    """Return integer value of any synced enum/#define/MODULE_ID_* symbol."""
    return _enums_by_symbol()[name]


def limit(name: str) -> int:
    """Return integer value of a synced Kconfig #@limit option."""
    return _limits()[name]


def err(name: str) -> int:
    """Return 32-bit error tag ((module << 16) | code) by ERR_* symbol name."""
    return _errors_by_name()[name]


def service(name: str) -> dict:
    return _descriptors("services")[name]


def service_key(name: str) -> int:
    return int(service(name)["router_key"])


def service_op(name: str, op_id: str) -> int:
    for cmd in service(name)["commands"]:
        if cmd["id"] == op_id:
            return int(cmd["op"])
    raise KeyError(f"service {name!r} has no command {op_id!r}")


def service_event(name: str, event_id: str) -> int:
    for ev in service(name).get("events", []):
        if ev["id"] == event_id:
            return int(ev["code"])
    raise KeyError(f"service {name!r} has no event {event_id!r}")


def contract(name: str) -> dict:
    return _descriptors("contracts")[name]


def contract_id(name: str) -> int:
    return int(contract(name)["contract_id"])


def contract_op(name: str, op_id: str) -> int:
    """Return full 16-bit device op: (contract_id << 8) | op."""
    doc = contract(name)
    cid = int(doc["contract_id"])
    for cmd in doc["commands"]:
        if cmd["id"] == op_id:
            return (cid << 8) | int(cmd["op"])
    raise KeyError(f"contract {name!r} has no command {op_id!r}")


def contract_local_op(name: str, raw_op: int) -> int:
    """Return full 16-bit device op for a LOCAL contract op omitted from JSON."""
    return (contract_id(name) << 8) | raw_op


def contract_event(name: str, event_id: str) -> int:
    """Return full 32-bit event tag: (contract_id << 16) | event."""
    for ev in contract(name).get("events", []):
        if ev["id"] == event_id:
            return int(ev["code"])
    raise KeyError(f"contract {name!r} has no event {event_id!r}")


def device(name: str) -> dict:
    return _descriptors("devices")[name]


def device_type(name: str) -> int:
    return int(device(name)["type_id"])


def device_own_op(name: str, op_id: str) -> int:
    """Return full 16-bit device own op: (SYS_DEVICE_CONTRACT_OWN << 8) | op."""
    own = sym("SYS_DEVICE_CONTRACT_OWN")
    for cmd in device(name).get("commands", []):
        if cmd["id"] == op_id:
            return (own << 8) | int(cmd["op"])
    raise KeyError(f"device {name!r} has no own command {op_id!r}")


# ---- The pin the session tools drive ----------------------------------------------------------------------------
# A simulated pin of a testdev the tool creates and removes, so no pin of the board is touched.

PIN_DEV = 29  # an ID no board device takes
PIN = 1       # one of its pins


def pin_dev_create() -> bytes:
    """The command that creates it: [key][dir][id][op u16][type u16][flags u8][pins, channels, uart mode, baud u32]."""
    op = contract_op("DEVICE", "CREATE").to_bytes(2, "little")
    cfg = bytes([16, 4, 1]) + (115200).to_bytes(4, "little")
    head = bytes([sym("MODULE_ID_SYS_DEVICE"), sym("CMD_DIR_WRITE"), PIN_DEV]) + op
    return head + device_type("testdev").to_bytes(2, "little") + bytes([0]) + cfg


def pin_dev_remove() -> bytes:
    op = contract_op("DEVICE", "REMOVE").to_bytes(2, "little")
    return bytes([sym("MODULE_ID_SYS_DEVICE"), sym("CMD_DIR_WRITE"), PIN_DEV]) + op



# ---- Names and layouts for the tools: every value from the descriptors -------------------------------------------

@lru_cache(maxsize=None)
def modules() -> dict[str, int]:
    """Module name without MODULE_ID_ -> its number: the router keys and the PUSH streams' keys."""
    doc = _load_json(GENERATED / "common" / "enums.json")
    return {m["name"][len("MODULE_ID_"):]: int(m["value"]) for m in doc["enums"]["module_id"]["members"]}


@lru_cache(maxsize=None)
def error_tags() -> dict[int, tuple[str, int]]:
    """Error tag -> (name, severity)."""
    doc = _load_json(GENERATED / "common" / "errors.json")
    return {int(t["tag"]): (t["name"], int(t["severity"])) for mod in doc["modules"] for t in mod["tags"]}


@lru_cache(maxsize=None)
def severity_names() -> list[str]:
    doc = _load_json(GENERATED / "common" / "errors.json")
    return [n[len("ERR_SEV_"):] for n, _ in sorted(doc["severities"].items(), key=lambda kv: kv[1])]


@lru_cache(maxsize=None)
def enum_members(enum: str) -> dict[int, str]:
    doc = _load_json(GENERATED / "common" / "enums.json")
    group = doc["enums"].get(enum)
    return {int(m["value"]): m.get("alias") or m["name"] for m in group["members"]} if group else {}


def services() -> dict[str, dict]:
    return _descriptors("services")


def service_by_key(key: int) -> dict | None:
    return next((s for s in services().values() if int(s["router_key"]) == key), None)


def device_command(op16: int) -> dict | None:
    """A device router op ((contract << 8) | op, or a device's own) -> its command, from the contracts and devices."""
    own = sym("SYS_DEVICE_CONTRACT_OWN")
    if op16 >> 8 == own:
        for d in _descriptors("devices").values():
            for c in d.get("commands", []):
                if int(c["op"]) == op16 & 0xFF:
                    return c
        return None
    for c in _descriptors("contracts").values():
        if int(c["contract_id"]) == op16 >> 8:
            return next((x for x in c.get("commands", []) if int(x["op"]) == op16 & 0xFF), None)
    return None


INT_TYPES = {"u8": "<B", "u16": "<H", "u32": "<I", "u64": "<Q", "i8": "<b", "i16": "<h", "i32": "<i", "i64": "<q"}


def _value(f: dict, raw: bytes):
    rt = f.get("raw_type") or f.get("type")
    if rt == "string":
        return raw.split(b"\0", 1)[0].decode("utf-8", "replace")
    if rt not in INT_TYPES:
        return raw.hex(" ")
    width = struct.calcsize(INT_TYPES[rt])
    vals = [struct.unpack_from(INT_TYPES[rt], raw, i)[0] for i in range(0, len(raw) - width + 1, width)]
    out = []
    for v in vals:
        if f.get("type") == "boolean":
            v = bool(v)
        elif f.get("type") == "enum" and f.get("enum"):
            v = enum_members(f["enum"]).get(v, v)
        elif f.get("type") == "choice" and f.get("options"):
            v = next((o["label"] for o in f["options"] if o["value"] == v), v)
        elif f.get("scale"):
            v = v / f["scale"]
        out.append(v)
    return out[0] if len(out) == 1 else out


def _struct(fields: list[dict], data: bytes) -> dict:
    out = {}
    for f in fields:
        if "offset" not in f:
            continue
        size = f.get("size") or (len(data) - f["offset"])
        out[f["id"]] = _value(f, data[f["offset"]: f["offset"] + size])
    return out


def decode(returns: dict | None, data: bytes):
    """An answer's bytes as the descriptor's `returns` lays them out: a dict (a struct), a list (rows, with their lead
    count dropped), a value, or the bytes in hex where the descriptor gives no layout."""
    if not returns or not data:
        return data.hex(" ") if data else None
    lead = returns.get("lead")
    at = struct.calcsize(INT_TYPES[lead["raw_type"]]) if lead else 0
    if "fields" in returns:
        fields = [f for f in returns["fields"] if "offset" in f]
        if not returns.get("array"):
            return _struct(fields, data)
        row = max((f["offset"] + f.get("size", 0) for f in fields), default=0)
        return [_struct(fields, data[i: i + row]) for i in range(at, len(data) - row + 1, row)] if row else []
    if returns.get("type") in INT_TYPES:
        return _value(returns, data[at:])
    return data.hex(" ")
