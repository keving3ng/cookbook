#!/usr/bin/env bash
# Runs the Python and JavaScript tests. Fails if either suite fails.
# Needs uv (https://docs.astral.sh/uv/) and Node.js 22 or newer.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

status=0

echo "== Python tests =="
uv run --isolated --no-project --python 3.11 --with-requirements requirements-dev.txt \
    -- python -m pytest tests || status=1

echo "== JavaScript tests =="
npm test || status=1

if [ "$status" -ne 0 ]; then
    echo "Tests failed." >&2
fi
exit "$status"
