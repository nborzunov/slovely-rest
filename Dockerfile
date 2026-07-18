# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json eslint.config.js .prettierrc.json ./
COPY typescript ./typescript
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv \
  && python3 -m venv /opt/migrations \
  && /opt/migrations/bin/pip install --no-cache-dir alembic==1.16.5 sqlalchemy==2.0.43 'psycopg[binary]==3.2.10' \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY .env.defaults ./
COPY scripts ./scripts
COPY prompts ./prompts
COPY locales ./locales
COPY eval ./eval
COPY alembic.ini ./
COPY alembic ./alembic
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
