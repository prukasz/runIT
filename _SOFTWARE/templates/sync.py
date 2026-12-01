"""Regenerates enums.json, limits.json and errors.json, copies the descriptors into runit-app/generated/, then checks all
against their schemas and the references between them (crosscheck.py).
  python templates/sync.py            regenerate and validate
  python templates/sync.py --check    only fail when a generated file is out of date (CI), then validate
Run it with the Python of the repository's .venv (it needs the jsonschema package): templates/sync.sh and the app's
`npm run sync` pick that one.
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
STEPS = [("generate_enums.py", True), ("generate_limits.py", True), ("generate_errors.py", True),
         ("generate_bundle.py", True), ("validate_schemas.py", False), ("crosscheck.py", False)]

for script, takes_args in STEPS:
    args = sys.argv[1:] if takes_args else []
    if subprocess.run([sys.executable, os.path.join(HERE, script), *args], cwd=os.path.dirname(HERE)).returncode:
        sys.exit(1)
