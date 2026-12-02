# SerpVet web app. No runtime dependencies; the gateway token is mounted read-only at /run/secrets/app.token.
FROM node:24-slim
ENV NODE_ENV=production PORT=8792 BIND=0.0.0.0
WORKDIR /app
COPY package.json server.mjs grid.mjs site.mjs ./
COPY public ./public
RUN chmod -R a+rX /app
USER node
EXPOSE 8792
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8792/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
