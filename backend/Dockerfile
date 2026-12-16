FROM node:24.15.0-alpine3.23 AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24.15.0-alpine3.23
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /opt/yarn*
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json board.js server.js ./
USER node
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=4s --retries=5 CMD wget -qO- http://127.0.0.1:${PORT:-8000}/api/health || exit 1
CMD ["node","server.js"]
