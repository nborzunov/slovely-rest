## syntax=docker/dockerfile:1.7
FROM python:3.11-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY pyproject.toml README.md alembic.ini ./
COPY alembic ./alembic
COPY src ./src

RUN --mount=type=cache,id=chatty-rest-pip-cache,target=/root/.cache/pip \
    pip install .

COPY prompts ./prompts
COPY locales ./locales
COPY eval ./eval

ENV PROMPTS_DIR=/app/prompts
ENV LOCALES_DIR=/app/locales

EXPOSE 8080
CMD ["python", "-m", "chatty_rest"]
