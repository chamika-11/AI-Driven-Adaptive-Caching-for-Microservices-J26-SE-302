FROM node:24-bookworm-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5 AS build
WORKDIR /opt/adaptive-cache
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
COPY test ./test
RUN npm run build

FROM node:24-bookworm-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5 AS runtime
WORKDIR /opt/adaptive-cache
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /opt/adaptive-cache/dist/src ./dist/src
# Retain script-compatible entry points, e.g. --entrypoint /load.
RUN set -eu; for name in app sidecar workflow data load validate smoke; do \
    printf '#!/bin/sh\nexec node /opt/adaptive-cache/dist/src/main.js %s "$@"\n' "$name" > "/$name"; \
    chmod +x "/$name"; done
RUN mkdir -p /opt/adaptive-cache/results && chown node:node /opt/adaptive-cache/results
USER node
ENTRYPOINT ["/app"]
