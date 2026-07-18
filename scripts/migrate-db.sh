#!/usr/bin/env bash
set -euo pipefail

if [[ -x /opt/migrations/bin/alembic ]]; then
  exec /opt/migrations/bin/alembic upgrade head
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STACK_SCRIPT="${ROOT}/../chatty-stack/scripts/migrate-db.sh"

if [[ ! -x "${STACK_SCRIPT}" ]]; then
  echo "ERROR: ${STACK_SCRIPT} not found. Clone chatty-stack beside chatty-rest." >&2
  exit 1
fi

exec bash "${STACK_SCRIPT}"
