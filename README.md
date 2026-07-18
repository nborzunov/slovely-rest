# chatty-rest

JSON HTTP API — sole owner of PostgreSQL, runtime config, and the LLM/STT/TTS pipeline.

## Setup

```bash
cp .env.example .env
# Safe defaults are committed in .env.defaults; keep only secrets and overrides in .env.
npm install
npm run db:up
npm run db:migrate
npm run dev
```

The production runtime is strict TypeScript, Fastify, Drizzle, and Node.js 22. Historical Alembic migrations remain in `alembic/` as the record of the deployed schema; Drizzle Kit is the sole migration authoring tool after the accepted cutover. The service validates the existing migration state and never changes the schema on startup.

Health: `GET http://localhost:8080/health`

Before deployment run `npm run check && npm run db:check`.

All `/v1/*` routes require `Authorization: Bearer $REST_API_TOKEN`.

## Text generation

All conversation, correction, phrase-generation, and evaluation text requests use OpenRouter. Set `OPENROUTER_API_KEY` and `JWT_SECRET` (a random value of at least 16 characters). Safe model, provider, retry, and privacy defaults live in `.env.defaults`; environment variables override them. Prompt and response logging is disabled by default.

OpenRouter is text-only. Speech providers are configured separately. The default production STT chain needs an ElevenLabs key (`ELEVEN_API_KEY`, retained for compatibility, or `ELEVENLABS_API_KEY`) and `GEMINI_API_KEY`.

## Speech-to-text (STT)

Default STT is the restored quality-routed chain: **ElevenLabs Scribe v2 first**, then **Gemini 3.1 Pro Preview with high thinking** only when Scribe's word confidence is suspicious or the primary request fails. Gemini receives the Slovenian prompt and previous assistant context.

| Variable | Default | Purpose |
|----------|---------|---------|
| `STT_PROVIDER` | `chain` | `chain`, `openai`, `deepgram`, `elevenlabs`, or `gemini` |
| `STT_MODEL` | `scribe_v2->fallback->gemini-3.1-pro-preview@high` | Speech transcription model or chain |
| `STT_PROMPT` | built-in prompt | Prompt used to guide transcription |

The admin STT evaluator runs selected models against `eval/stt_samples`, stores every transcription and raw provider response, and calculates WER, CER, semantic score, and latency. Retesting one result does not run the whole corpus.

## Usage reporting

The admin **Costs** page currently reports internal usage and completed practice-turn counts. It does not claim provider billing totals or require billing-provider environment variables.

## Sibling repos

- [chatty-stack](https://github.com/nborzunov/chatty-slovenian) — full-stack Docker Compose (start here for local dev)
- [chatty-spec](https://github.com/nborzunov/chatty-spec) — OpenSpec + API contract
- [chatty-telegram](https://github.com/nborzunov/chatty-telegram) — Telegram bot
- [chatty-admin](https://github.com/nborzunov/chatty-admin) — Admin UI

## Full stack

```bash
cd ../chatty-stack   # clone chatty-slovenian as chatty-stack
cp .env.example .env
./scripts/dev-up.sh
./scripts/migrate-db.sh
```
