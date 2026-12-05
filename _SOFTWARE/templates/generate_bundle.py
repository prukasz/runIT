"""Copies the descriptors that live next to the code in runit-esp/components/ into runit-app/generated/, where the app reads them.

  runit-app/generated/devices/    device_*.json                          (runit-esp/components/devices/**/device_*/)
  runit-app/generated/contracts/  contract_*.json with scope "device"    (runit-esp/components/sys/*/ and others)
  runit-app/generated/services/   contract_*.json with scope "system"
  runit-app/generated/providers/  provider_*.json                        (runit-esp/components/providers/*/)
  runit-app/generated/blocks/     block_*.json                           (runit-esp/components/vm/vm_blocks/**/, when present)
  runit-app/generated/common/     errors.json, optional board*.json (enums.json and limits.json are written there directly)
  runit-app/generated/manuals/<id>/  manual.md and its pictures            (runit-esp/components/devices/**/device_*/manual/)
  runit-app/generated/sources/<id>/  the device's own .c and .h            (runit-esp/components/devices/**/device_*/)

A copy is the same JSON with its `$schema` pointing at templates/ from the new place. Copies of descriptors that no longer
exist are deleted from the five folders. A block's copy also gets `wire_id` and `state_len`, read from its C definition
(_blocks.py); the descriptor next to the code holds neither. The manual and the source copies are byte-for-byte, keyed by the device's `id`; the
pictures are the manual folder's image files. Nothing in runit-app/generated/ is edited by hand.

Usage: python templates/generate_bundle.py [--check]
"""
import json
import re

from _blocks import block_numbers, state_lengths
from _common import BOARDS_DIR, CHECK, COMPONENTS_DIR, GENERATED, fail, read, render, rel, sources, sync_file

IMAGES = (".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp")

ERRORS = COMPONENTS_DIR / "core" / "errors" / "errors.json"
BOARD = BOARDS_DIR / "board.json"
BOARD_DEVKIT = BOARDS_DIR / "board_devkit.json"  # ESP32-S3 devkit profile
BOARD_ESP32_DEVKIT = BOARDS_DIR / "board_esp32_devkit.json"  # classic ESP32 WROOM devkit profile
BOARD_WROVER_KIT = BOARDS_DIR / "board_wrover_kit.json"  # ESP-WROVER-KIT v4.1 profile, its LCD a board device
MANAGED = ("devices", "contracts", "services", "providers", "blocks")  # folders whose every .json is owned by this script


def plan():
    """{path under runit-app/generated/: (source file, schema file)} of every copy."""
    files = {}
    for path in sources(".json"):
        if path.name.startswith("device_"):
            target, schema = f"devices/{path.name}", "device.schema.json"
        elif path.name.startswith("contract_"):
            scope = json.loads(read(path)).get("scope", "device")
            target, schema = f"{'services' if scope == 'system' else 'contracts'}/{path.name}", "contract.schema.json"
        elif path.name.startswith("provider_"):
            target, schema = f"providers/{path.name}", "provider.schema.json"
        elif path.name.startswith("block_"):
            target, schema = f"blocks/{path.name}", "vm-block.schema.json"
        else:
            continue
        if target in files:
            fail(f"{rel(path)} and {rel(files[target][0])} would both become runit-app/generated/{target}")
        files[target] = (path, schema)
    files["common/errors.json"] = (ERRORS, "errors.schema.json")
    if BOARD.exists():
        files["common/board.json"] = (BOARD, "board.schema.json")
    if BOARD_DEVKIT.exists():
        files["common/board_devkit.json"] = (BOARD_DEVKIT, "board.schema.json")
    if BOARD_ESP32_DEVKIT.exists():
        files["common/board_esp32_devkit.json"] = (BOARD_ESP32_DEVKIT, "board.schema.json")
    if BOARD_WROVER_KIT.exists():
        files["common/board_wrover_kit.json"] = (BOARD_WROVER_KIT, "board.schema.json")
    return files


def copy_of(source, schema, target):
    """The descriptor with `$schema` first, pointing at templates/ from runit-app/generated/<target>."""
    if not source.exists():
        fail(f"{rel(source)} not found (expected for runit-app/generated/{target})")
    document = json.loads(read(source))
    document.pop("$schema", None)
    depth = target.count("/") + 1  # runit-app/generated/<folder>/<file>: three levels up reach _SOFTWARE
    if schema == "vm-block.schema.json":
        document = with_block_type(source, document)
    return {"$schema": "../" * (depth + 1) + f"templates/{schema}", **document}


def with_block_type(source, document):
    """The block descriptor with the number and the state size of its C definition (VM_BLK_<ID>)."""
    written = sorted({"wire_id", "state_len"} & set(document))
    if written:
        fail(f"{rel(source)}: {', '.join(written)} come from the C definition: remove them")
    numbers, limit = block_numbers()
    lengths, problems = state_lengths()
    macro = f"VM_BLK_{document['id'].upper()}"
    if problems:
        fail("; ".join(problems))
    if macro not in numbers:
        fail(f"{rel(source)}: {macro} is defined by no block (VM_BLOCK_TYPE_DEFINE)")
    if numbers[macro] >= limit:
        fail(f"{rel(source)}: {macro} is {numbers[macro]}, not below VM_BLOCK_TYPES_MAX ({limit})")
    head = {key: document[key] for key in ("schemaVersion", "kind", "id") if key in document}
    return {**head, "wire_id": numbers[macro], "state_len": lengths[macro], **document}


def docs_plan():
    """{path under runit-app/generated/: source file} of every device's manual and of its code copy (runit-app/generated/manuals/<id>/, runit-app/generated/sources/<id>/)."""
    files = {}
    for descriptor in sources(".json"):
        if not descriptor.name.startswith("device_"):
            continue
        ident = json.loads(read(descriptor))["id"]
        folder = descriptor.parent
        for code in sorted(folder.glob("device_*.[ch]")):
            files[f"sources/{ident}/{code.name}"] = code
        manual = folder / "manual"
        # manual.md is English; manual.<lang>.md (manual.pl.md) is the same page in another language.
        for text in sorted(manual.glob("manual*.md")) if manual.is_dir() else []:
            if re.fullmatch(r"manual(\.[a-z]{2})?\.md", text.name):
                files[f"manuals/{ident}/{text.name}"] = text
        for picture in sorted(p for p in manual.glob("*") if p.suffix.lower() in IMAGES) if manual.is_dir() else []:
            files[f"manuals/{ident}/{picture.name}"] = picture
    return files


def sync_bytes(out, data):
    """Makes `out` hold `data`; with --check nothing is written. True when `out` was not up to date."""
    if out.exists() and out.read_bytes() == data:
        return False
    if not CHECK:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(data)
    return True


def main():
    files = plan()
    docs = docs_plan()
    stale_docs = [p for root in ("manuals", "sources") for p in sorted((GENERATED / root).rglob("*")) if p.is_file() and p.relative_to(GENERATED).as_posix() not in docs]
    stale = [p for folder in MANAGED for p in sorted((GENERATED / folder).glob("*.json")) if f"{folder}/{p.name}" not in files]
    stale += [p for p in sorted((GENERATED / "common").glob("*.json")) if p.name not in {"enums.json", "limits.json"} and f"common/{p.name}" not in files]
    changed = [target for target, (source, schema) in sorted(files.items()) if sync_file(GENERATED / target, render(copy_of(source, schema, target)))]
    changed += [target for target, source in sorted(docs.items()) if (sync_bytes(GENERATED / target, source.read_bytes()) if source.suffix.lower() in IMAGES else sync_file(GENERATED / target, read(source)))]
    for path in stale_docs:
        changed.append(f"{rel(path)} (stale)")
        if not CHECK:
            path.unlink()
    if not CHECK:
        for root in ("manuals", "sources"):
            base = GENERATED / root
            if base.is_dir():
                for d in sorted((p for p in base.rglob("*") if p.is_dir()), reverse=True):
                    if not any(d.iterdir()):
                        d.rmdir()
    for path in stale:
        changed.append(f"{rel(path)} (stale)")
        if not CHECK:
            path.unlink()
    if CHECK and changed:
        fail(f"runit-app/generated/ is out of date ({len(changed)}: {', '.join(changed[:5])}{' ...' if len(changed) > 5 else ''}): run python templates/generate_bundle.py")
    print(f"runit-app/generated/ is up to date ({len(files) + len(docs)} copies)" if CHECK else f"runit-app/generated/: {len(files) + len(docs)} copies, {len(changed)} changed, {len(stale) + len(stale_docs)} stale removed")


if __name__ == "__main__":
    main()
