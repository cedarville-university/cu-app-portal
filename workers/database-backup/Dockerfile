FROM node:24.21.0-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6 AS build
WORKDIR /workspace
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps
COPY tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
RUN npx prisma generate && npm run build:database-backup
WORKDIR /runtime
COPY workers/database-backup/package*.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM postgres:16-bookworm
# The job starts directly as postgres and never uses the server privilege switcher.
RUN rm /usr/local/bin/gosu
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends age ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY workers/database-backup/check-other-database.sql ./workers/database-backup/check-other-database.sql
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /runtime/node_modules ./node_modules
COPY --from=build /workspace/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /workspace/workers/database-backup/dist ./dist
ENV NODE_ENV=production
USER postgres
ENTRYPOINT ["node","dist/main.js"]
CMD []
