# Slovely — REST API

The backend for Slovely, an AI-powered Slovenian language tutor. It provides the web, Telegram and operator clients with a shared account, conversation history, learner preferences and language-practice services.

## Features

- Conversational practice and language corrections through a text-generation pipeline.
- Speech-to-text and text-to-speech integration.
- Learner state, conversation context and daily phrase generation.
- Administrative endpoints for service monitoring and evaluation.

## Architecture

A Fastify JSON API written in strict TypeScript. The service owns PostgreSQL storage, learning and conversation logic, and integrations with AI and speech providers. Domain and application logic are separated from infrastructure adapters and HTTP routes.

| Directory | Responsibility |
| --- | --- |
| [typescript/src/domain](typescript/src/domain) | Domain logic and prompt definitions |
| [typescript/src/application](typescript/src/application) | Application use cases |
| [typescript/src/infrastructure](typescript/src/infrastructure) | Database and provider integrations |
| [typescript/src/presentation](typescript/src/presentation) | HTTP routes |
| [typescript/tests](typescript/tests) | Automated tests |

**Stack:** Node.js 22, TypeScript, Fastify, PostgreSQL, Drizzle ORM, Zod and Vitest.

## Local development

Requires Node.js 22 or later, PostgreSQL and the credentials for configured AI and speech providers.

```bash
cp .env.example .env
npm ci
docker compose up -d db
```

The example and safe default environment files list the available configuration. Set your own secrets and provider credentials. Text generation uses OpenRouter; the speech pipeline supports configurable transcription providers and OpenAI speech synthesis.

**Public checkout limitation:** the current migration and full-stack setup scripts depend on a separately maintained repository that is not included here. A compatible migrated PostgreSQL database is required before starting the API. Once the database and environment are configured, run `npm run dev`. The API health endpoint is `GET http://localhost:8080/health`.

The service checks the existing migration state instead of altering the database schema automatically on startup. Historical Alembic migrations are retained; Drizzle Kit is used for new migration authoring.

## Verification

```bash
npm run check
npm run db:check
```

The check command runs formatting, lint, type checking, tests, build and a checked-in API contract check. Contract generation requires the separately maintained API specification.

## Related repositories

- [slovely-web](https://github.com/nborzunov/slovely-web) — learner-facing web app
- [slovely-telegram](https://github.com/nborzunov/slovely-telegram) — Telegram client
- [slovely-admin](https://github.com/nborzunov/slovely-admin) — operator dashboard

## License

The software is licensed under the [MIT License](LICENSE). Third-party materials remain subject to their respective rights and licenses.
