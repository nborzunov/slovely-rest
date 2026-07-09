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

## Speech-to-text (STT)

Default STT is **OpenAI** (`STT_PROVIDER=openai`). Local Whisper is optional and heavy (torch + model download).

| Variable | Default | Purpose |
|----------|---------|---------|
| `STT_PROVIDER` | `openai` | `openai` or `local` |
| `STT_LOCAL_ENABLED` | `false` | Must be `true` to use `STT_PROVIDER=local` |
| `STT_LOCAL_MODEL` | `samolego/whisper-small-slovenian` | Hugging Face model id for local STT |

Local STT locally:

```bash
pip install -e ".[stt-local]"
STT_LOCAL_ENABLED=1 STT_PROVIDER=local python -m chatty_rest
```

Docker image with local STT (slower build):

```bash
docker build --build-arg STT_LOCAL_ENABLED=1 -t chatty-rest .
```

In `chatty-stack`, set `STT_LOCAL_ENABLED=1` in `.env` and rebuild `rest` so the build arg installs `[stt-local]`.

## Cost reporting

The admin **Costs** page uses provider-reported billing data only; it does not estimate token spend from usage events.

| Source | Configuration | Notes |
|--------|---------------|-------|
| OpenAI | `OPENAI_ADMIN_API_KEY` | Reads the organization costs API. If this is empty, `OPENAI_API_KEY` is tried, but org billing usually requires an admin key. |
| Gemini / Google | `GOOGLE_BILLING_PROJECT_ID`, `GOOGLE_BILLING_DATASET`, `GOOGLE_BILLING_TABLE`, `GOOGLE_BILLING_ACCESS_TOKEN` | Reads Google Cloud Billing export rows from BigQuery and filters `service.description` by `GOOGLE_BILLING_SERVICE_FILTER` (`Generative AI` by default). |
| Railway | `RAILWAY_BILLING_API_TOKEN`, `RAILWAY_BILLING_GRAPHQL_QUERY` | Shown as unavailable until a stable exact billing query/source is confirmed. |

The report also shows cost per active user and per billable user. Active users are users with any recent activity; billable users are users with message or voice-message events in the selected window.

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
