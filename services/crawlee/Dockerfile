# crawlee-service: Crawlee (CheerioCrawler) site/inventory crawler behind a token-protected HTTP API.
FROM node:22-bookworm-slim AS build
# Crawlee's autoscaler reads memory via `ps`; slim images lack it.
RUN apt-get update && apt-get install -y --no-install-recommends procps && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY test ./test
# Service tests run inside the build: an image that fails them is never produced.
# (test/gateway-tools.test.mjs needs ../../gateway and runs in CI instead.)
RUN node --test test/service.test.mjs test/firecrawl.test.mjs

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends procps && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production CRAWL_BIND=0.0.0.0 CRAWL_PORT=8794 CRAWLEE_PERSIST_STORAGE=false CRAWLEE_STORAGE_DIR=/tmp/crawlee
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json NOTICES.md ./
COPY src ./src
USER node
EXPOSE 8794
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:8794/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.mjs"]
