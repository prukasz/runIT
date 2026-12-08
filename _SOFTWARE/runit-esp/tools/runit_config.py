#!/usr/bin/env python3
"""The configuration of the runIT components: their Kconfig.runit options, apart from ESP-IDF's sdkconfig.

    python tools/runit_config.py gen <out_dir>   # runit.config and out_dir/kconfig/<component>.h (the build runs it)
    python tools/runit_config.py menuconfig      # edit runit.config (interactive)

Runs with ESP-IDF's Python (its esp_kconfiglib and menuconfig). The tree is Kconfig.runit beside this folder, which
sources each component's Kconfig.runit; the values are in runit.config (sdkconfig's format, not in git), made with the
Kconfig defaults when it is missing. A value marked `# default:` follows its Kconfig default when that changes; a value
the user set stays. `gen` writes one header per component, named after its folder, with its options only, and rewrites
a file only when its text changes: a changed option rebuilds only the files that include its component's header.
"""
import os
import subprocess
import sys
from pathlib import Path

ESP = Path(__file__).resolve().parent.parent  # runit-esp
KCONFIG = ESP / "Kconfig.runit"
CONFIG = ESP / "runit.config"
HEADER = "# The options of the runIT components (Kconfig.runit), made by tools/runit_config.py: edit with its menuconfig.\n"

os.environ["KCONFIG_DEFAULTS_POLICY"] = "kconfig"  # read by Kconfig(): a `# default:` value follows Kconfig


def define(sym):
    """The #define of one option: a bool is 1 or 0, always defined (`#if CONFIG_X`, `if (CONFIG_X)`), as on the host."""
    val = sym.str_value
    if sym.orig_type == BOOL:
        val = "1" if val == "y" else "0"
    elif sym.orig_type == STRING:
        val = '"' + val.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return f"#define CONFIG_{sym.name} {val}\n"


def write_if_changed(path, text):
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return
    path.write_text(text, encoding="utf-8", newline="\n")


def gen(out_dir):
    kconf = Kconfig(str(KCONFIG), warn=True)
    if CONFIG.exists():
        kconf.load_config(str(CONFIG))
    kconf.write_config(str(CONFIG), header=HEADER, save_old=False)

    by_comp = {}
    for sym in kconf.unique_defined_syms:
        comp = Path(sym.nodes[0].filename).parent.name
        by_comp.setdefault(comp, []).append(sym)

    hdr_dir = Path(out_dir) / "kconfig"
    hdr_dir.mkdir(parents=True, exist_ok=True)
    for comp, syms in by_comp.items():
        text = f"#pragma once\n/* The options of {comp} (its Kconfig.runit, values in runit.config): made by tools/runit_config.py. */\n"
        write_if_changed(hdr_dir / f"{comp}.h", text + "".join(define(s) for s in syms))
    for old in hdr_dir.glob("*.h"):  # a component whose options are gone
        if old.stem not in by_comp:
            old.unlink()
    (Path(out_dir) / "runit_config.stamp").write_text("", encoding="utf-8")


def menuconfig():
    env = dict(os.environ, KCONFIG_CONFIG=str(CONFIG))
    return subprocess.call([sys.executable, "-m", "menuconfig", str(KCONFIG)], cwd=ESP, env=env)


if __name__ == "__main__":
    from esp_kconfiglib.core import BOOL, STRING, Kconfig

    if len(sys.argv) == 3 and sys.argv[1] == "gen":
        gen(sys.argv[2])
    elif len(sys.argv) == 2 and sys.argv[1] == "menuconfig":
        sys.exit(menuconfig())
    else:
        sys.exit(__doc__)
