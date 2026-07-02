#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/../chatty-spec/api/openapi.yaml}"
cd "$ROOT"
PYTHONPATH=src python3 scripts/export_openapi.py "$OUT"
