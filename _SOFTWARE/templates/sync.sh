#!/bin/sh
# Runs templates/sync.py (regenerate the descriptors into runit-app/generated/ and validate them; --check: only fail when
# one is out of date) with the Python of the repository's .venv (Windows or POSIX layout), else `python`;
# PYTHON=<interpreter> overrides. The validator needs the jsonschema package in that Python.
set -e
cd "$(dirname "$0")/.."
if [ -n "$PYTHON" ]; then PY="$PYTHON"
elif [ -x .venv/Scripts/python.exe ]; then PY=.venv/Scripts/python.exe
elif [ -x .venv/bin/python ]; then PY=.venv/bin/python
else PY=python
fi
exec "$PY" templates/sync.py "$@"
