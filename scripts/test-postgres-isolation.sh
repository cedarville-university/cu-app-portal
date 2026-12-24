#!/bin/sh
# Dedicated PG16 only. No environment-supplied database or network listener.
set -eu
cd "$(dirname "$0")/.."
postgres --version | grep -q ' 16\.'
dir=$(mktemp -d /tmp/launch-isolation.XXXXXXXX)
trap 'pg_ctl -D "$dir/data" -m fast -w stop >/dev/null 2>&1 || :; rm -rf "$dir"' EXIT
export LC_ALL=C
node --import tsx - "$dir/prisma7" <<'NODE'
const { buildSourceSnapshot } = require("./src/features/generation/build-source-snapshot");
const fs = require("node:fs");
const path = require("node:path");
const directory = process.argv[2];
buildSourceSnapshot({templateSlug: "web-app", appName: "Synthetic", description: "Synthetic",
  hostingTarget: "Azure App Service", databaseProvider: "postgresql", entraLogin: false
}).then(files => {
  for (const [name, text] of Object.entries(files)) {
    if (!name.startsWith("prisma")) continue;
    const file = path.join(directory, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, text);
  }
  const {dependencies, overrides} = JSON.parse(files["package.json"]);
  fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({
    private: true, type: "module", dependencies: {prisma: dependencies.prisma}, overrides,
  }));
});
NODE
npm install --prefix "$dir/prisma7" --no-fund --no-audit --ignore-scripts
initdb --no-locale --encoding UTF8 -U fixture -D "$dir/data" -A trust >/dev/null
printf 'local all fixture trust\nlocal all publisher trust\nlocal all all scram-sha-256\n' > "$dir/data/pg_hba.conf"
pg_ctl -D "$dir/data" -o "-k $dir -h '' -p 5432" -l "$dir/log" -w start
ISOLATION_TEST_SOCKET="$dir" npm test -- src/features/publishing/azure/postgres.integration.test.ts
