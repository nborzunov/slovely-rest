FROM python:3.11-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY pyproject.toml README.md alembic.ini ./
COPY alembic ./alembic
COPY src ./src
COPY prompts ./prompts
COPY locales ./locales

ARG STT_LOCAL_ENABLED=0
RUN if [ "$STT_LOCAL_ENABLED" = "1" ]; then \
      pip install --no-cache-dir ".[stt-local]"; \
    else \
      pip install --no-cache-dir .; \
    fi

ENV PROMPTS_DIR=/app/prompts
ENV LOCALES_DIR=/app/locales

EXPOSE 8080
CMD ["python", "-m", "chatty_rest"]
