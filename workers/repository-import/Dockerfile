FROM node:24.21.0-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6 AS build

WORKDIR /workspace
RUN apt-get update && apt-get install -y --no-install-recommends apt libapt-pkg6.0 openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsup.repository-import.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN npx prisma generate && npm run build:repository-import-worker

WORKDIR /runtime
COPY workers/repository-import/package.json workers/repository-import/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:24.21.0-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6

# Refresh inherited Debian runtime packages, including PAM, zstd, and zlib.
# Refresh glibc and util-linux for CVE-2026-136270 and CVE-2026-53613.
# Refresh login and passwd from Debian security for CVE-2026-150246.
# Updating the package index alone leaves the base image versions in place.
RUN apt-get update \
    && apt-get install -y --no-install-recommends apt libapt-pkg6.0 git ca-certificates libpcre2-8-0 perl-base \
        libpam-modules libpam-modules-bin libpam-runtime libpam0g libzstd1 zlib1g \
        libc-bin libc6 bsdutils libblkid1 libmount1 libsmartcols1 libuuid1 mount util-linux util-linux-extra login passwd \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
COPY --from=build /runtime/node_modules ./node_modules
COPY --from=build /workspace/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /workspace/workers/repository-import/dist ./dist
RUN mkdir -p /tmp/repository-import && chown node:node /tmp/repository-import

ENV NODE_ENV=production
ENV TMPDIR=/tmp/repository-import
USER node
ENTRYPOINT ["node", "dist/main.js"]
