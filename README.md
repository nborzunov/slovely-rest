# chatty-rest

JSON HTTP API — sole owner of PostgreSQL, runtime config, and the LLM/STT/TTS pipeline.

## Setup

```bash
cp .env.example .env
pip install -e ".[dev]"
docker compose up db -d
python -m chatty_rest
```

Schema is managed by Alembic. On startup, `chatty_rest` runs `alembic upgrade head`.

Existing databases created by the monolith (inline SQL bootstrap) should be stamped once:

```bash
DATABASE_URL=postgresql://... alembic stamp head
```

Export OpenAPI snapshot to `chatty-spec`:

```bash
./scripts/export-openapi.sh
```

Health: `GET http://localhost:8080/health`

All `/v1/*` routes require `Authorization: Bearer $REST_API_TOKEN`.

## Sibling repos

- [chatty-stack](https://github.com/nborzunov/chatty-slovenian) — full-stack Docker Compose (start here for local dev)
- [chatty-spec](https://github.com/nborzunov/chatty-spec) — OpenSpec + API contract
- [chatty-telegram](https://github.com/nborzunov/chatty-telegram) — Telegram bot
- [chatty-admin](https://github.com/nborzunov/chatty-admin) — Admin UI

## Full stack

```bash
cd ../chatty-stack   # clone chatty-slovenian as chatty-stack
cp .env.example .env
docker compose up --build
```
