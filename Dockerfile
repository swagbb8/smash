# SMASH app + worker image. One image, two commands:
#   web:    npm start                      (default)
#   worker: npm run worker   (docker run ... smash npm run worker)
# Build:  docker build -t smash .
# NOT built or run by the author of this file (no Docker daemon was available); see docs/deploy/DEPLOY.md.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate

FROM deps AS build
WORKDIR /app
COPY . .
# NEXT_PUBLIC_* values are baked into the browser bundle at build time: pass them as build args.
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_BRAND_NAME
ARG NEXT_PUBLIC_BRAND_LOGO
ARG NEXT_PUBLIC_BRAND_TAGLINE
ARG NEXT_PUBLIC_BRAND_PRIMARY
ARG NEXT_PUBLIC_BRAND_ACCENT
ARG NEXT_PUBLIC_SUPPORT_EMAIL
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-bookworm-slim AS run
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates curl postgresql-client && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 smash
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000
# The worker runs TypeScript with tsx and imports from src/, so the full dependency tree and sources ship in the image.
COPY --from=build --chown=smash:smash /app/node_modules ./node_modules
COPY --from=build --chown=smash:smash /app/.next ./.next
COPY --from=build --chown=smash:smash /app/public ./public
COPY --from=build --chown=smash:smash /app/src ./src
COPY --from=build --chown=smash:smash /app/scripts ./scripts
COPY --from=build --chown=smash:smash /app/prisma ./prisma
COPY --from=build --chown=smash:smash /app/package.json /app/next.config.ts /app/tsconfig.json ./
USER smash
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD curl -fsS http://localhost:3000/api/health || exit 1
CMD ["npm", "start"]
