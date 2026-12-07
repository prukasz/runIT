"""The board's LVGL symbols for the app: the list of LV_SYMBOL_* of LVGL's lv_symbol_def.h as
runit-app/src/app/screens/lvglSymbols.ts, and the FontAwesome glyphs LVGL's built-in fonts carry for them, cut out of
LVGL's FontAwesome5 font, as runit-app/src/app/screens/lvgl-symbols.woff (the Screens view draws a label's symbols
with it). Run again after the LVGL component changes; needs fontTools (pip install fonttools).

    python tools/gen_lvgl_symbols.py
"""
import re
import sys
from pathlib import Path

from fontTools import subset

ROOT = Path(__file__).resolve().parent.parent
LVGL = ROOT / 'runit-esp' / 'managed_components' / 'lvgl__lvgl'
OUT = ROOT / 'runit-app' / 'src' / 'app' / 'screens'


def symbols() -> list[tuple[str, int]]:
    """Each FontAwesome LV_SYMBOL_<NAME> and its code point, in the header's order."""
    text = (LVGL / 'src' / 'font' / 'lv_symbol_def.h').read_text(encoding='utf-8')
    out = []
    for name, code in re.findall(r'#define LV_SYMBOL_(\w+)\s+"[^"]*"\s*/\*\d+, 0x([0-9A-Fa-f]+)\*/', text):
        if int(code, 16) >= 0xF000:  # the FontAwesome ones; BULLET is Montserrat's own
            out.append((name, int(code, 16)))
    return out


def main() -> int:
    syms = symbols()
    if not syms:
        print('no LV_SYMBOL_ found', file=sys.stderr)
        return 1
    font = LVGL / 'scripts' / 'built_in_font' / 'FontAwesome5-Solid+Brands+Regular.woff'
    options = subset.Options()
    options.flavor = 'woff'
    options.layout_features = []
    options.name_IDs = ['*']
    options.notdef_outline = False
    face = subset.load_font(str(font), options)
    sub = subset.Subsetter(options)
    sub.populate(unicodes=[code for _, code in syms])
    sub.subset(face)
    subset.save_font(face, str(OUT / 'lvgl-symbols.woff'), options)

    words = lambda name: name.replace('_', ' ').lower().capitalize()
    rows = '\n'.join(f"  {{ name: '{words(n)}', char: '\\u{{{c:04X}}}' }}," for n, c in syms)
    (OUT / 'lvglSymbols.ts').write_text(
        '// Written by tools/gen_lvgl_symbols.py from LVGL\'s lv_symbol_def.h: do not edit.\n\n'
        '/** The symbols the board\'s fonts have (`LV_SYMBOL_*`), each its name and its character. */\n'
        'export const LVGL_SYMBOLS: readonly { readonly name: string; readonly char: string }[] = [\n'
        f'{rows}\n]\n',
        encoding='utf-8', newline='\n')
    print(f'{len(syms)} symbols')
    return 0


if __name__ == '__main__':
    sys.exit(main())
