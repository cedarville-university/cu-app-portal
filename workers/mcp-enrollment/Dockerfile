FROM node:24.21.0-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6 AS build
WORKDIR /workspace
RUN apt-get update && apt-get install -y --no-install-recommends apt libapt-pkg6.0 openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
RUN npx prisma generate && npm run build:mcp-enrollment
WORKDIR /runtime
COPY workers/publish/package.json workers/publish/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:24.21.0-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6
# Refresh runtime libraries from Debian security, including PAM, zstd and zlib
# inherited from the digest-pinned base (CVE-2025-6020, CVE-2026-124851,
# CVE-2026-85091). Also refresh glibc and util-linux for CVE-2026-136270
# and CVE-2026-53613, and login and passwd for CVE-2026-150246.
# Updating the package index alone does not upgrade those packages.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        apt libapt-pkg6.0 openssl ca-certificates libpcre2-8-0 perl-base git python3 \
        libpam-modules libpam-modules-bin libpam-runtime libpam0g libzstd1 zlib1g \
        libc-bin libc6 bsdutils libblkid1 libmount1 libsmartcols1 libuuid1 mount util-linux util-linux-extra login passwd \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
COPY --from=build /runtime/node_modules ./node_modules
COPY --from=build /workspace/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /workspace/workers/mcp-enrollment/dist ./dist
USER node
ENTRYPOINT ["node","dist/main.mjs"]
