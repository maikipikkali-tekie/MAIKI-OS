# Maiki OS: one image with the API and the built web apps. See DEPLOY.md.
#   docker build -t maiki-os .
# Runs one Node process (the app keeps live-update streams, timers and rate limits in memory: run one copy).

# ---- build: install everything, type-check and build the web apps, then drop dev-only packages
FROM node:22-alpine AS build
WORKDIR /app
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json package-lock.json ./
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci
COPY client client
COPY server server
RUN npm run build && npm prune --omit=dev

# ---- run: only what the server needs, as a normal user
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=4000 \
    MAIKI_CLIENT_DIST=/app/client/dist \
    MAIKI_UPLOADS_DIR=/data/uploads \
    MAIKI_MEDIA_DIR=/data/media \
    MAIKI_DEV_KEY_FILE=/data/keys/dev-key \
    MAIKI_VAPID_FILE=/data/keys/vapid.json
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/server server
COPY --from=build /app/client/dist client/dist
RUN rm -rf server/test server/scripts/make-demo-media.js \
 && mkdir -p /data/uploads /data/media /data/keys \
 && chown -R node:node /data
USER node
WORKDIR /app/server
EXPOSE 4000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD wget -qO- http://127.0.0.1:4000/v1/health >/dev/null || exit 1
CMD ["node", "--no-warnings", "server.js"]
