"""Is the code graph (graphify-out/graph.json) complete and current for the firmware?

Checks, against the last firmware build (runit-esp/build/):
  1. no firmware .c or .h file changed after the graph was built,
  2. every firmware .c file is in compile_commands.json (a file the build does not know is not in the graph),
  3. every function the build compiled (nm of each object file) is a node of the graph; compiler clones
     (name$part$0, name$constprop$0) and functions not written in the unit itself (a header's static inline, one a
     macro makes) are not counted.
Prints what is missing and exits 1 when something is. tools/graphify_pp.py runs it after every rebuild.

    python tools/check_graph.py
"""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GRAPH = ROOT / 'graphify-out' / 'graph.json'
CC = ROOT / 'runit-esp' / 'build' / 'compile_commands.json'
PREFIXES = ('runit-esp/components/', 'runit-esp/main/')


def rel(p):
    try:
        return Path(p).resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return ''


def main():
    if not GRAPH.exists() or not CC.exists():
        sys.exit('no graph or no build: run the firmware build, then tools/graphify_pp.py')
    graph = json.loads(GRAPH.read_text(encoding='utf-8'))
    in_graph = {n['label'][:-2] for n in graph['nodes']
                if str(n.get('source_file') or '').startswith(PREFIXES) and n['label'].endswith('()')}
    sources = [p for d in PREFIXES for p in (ROOT / d).rglob('*')
               if p.suffix in ('.c', '.h') and '/host/' not in p.as_posix()]
    problems = 0

    built = GRAPH.stat().st_mtime
    newer = sorted(rel(p) for p in sources if p.stat().st_mtime > built)
    if newer:
        problems += len(newer)
        print(f'changed after the graph was built ({len(newer)}):', *newer[:10], sep='\n  ')

    entries = json.loads(CC.read_text(encoding='utf-8'))
    units = {rel(Path(e['directory'], e['file'])): e for e in entries}
    unbuilt = sorted(rel(p) for p in sources if p.suffix == '.c' and rel(p) not in units)
    if unbuilt:
        problems += len(unbuilt)
        print(f'not in compile_commands.json, so not in the graph; build first ({len(unbuilt)}):',
              *unbuilt, sep='\n  ')

    nm = re.sub(r'gcc(\.exe)?$', r'nm\1', entries[0]['command'].split()[0])
    missing = {}
    for f, e in sorted(units.items()):
        obj = Path(e['directory'], e['output'])
        if not f.startswith(PREFIXES) or not obj.exists():
            continue
        text = (ROOT / f).read_text(encoding='utf-8', errors='replace')
        out = subprocess.run([nm, '--defined-only', str(obj)], capture_output=True, text=True).stdout
        for line in out.splitlines():
            part = line.split()
            if len(part) != 3 or part[1] not in 'Tt' or '$' in part[2] or '.' in part[2]:
                continue
            name = part[2]
            # only functions written in this file: a header's static inline or a macro-made one is not counted
            if name not in in_graph and re.search(rf'\b{name}\s*\([^;{{]*\)\s*\{{', text):
                missing.setdefault(f, []).append(name)
    count = sum(len(v) for v in missing.values())
    if count:
        problems += count
        print(f'functions in the build but not in the graph ({count}):')
        for f, names in missing.items():
            print(f'  {f}: {", ".join(names)}')

    print(f'graph check: {len(in_graph)} firmware functions in the graph, '
          + ('complete and current' if not problems else f'{problems} problem(s)'))
    sys.exit(1 if problems else 0)


if __name__ == '__main__':
    main()
