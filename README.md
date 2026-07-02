# chatty-rest

JSON HTTP API — sole owner of PostgreSQL, runtime config, and the LLM/STT/TTS pipeline.

## Setup

```bash
cp .env.example .env
pip install -e ".[dev]"
docker compose up db -d
python -m chatty_rest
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
