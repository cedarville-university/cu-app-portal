import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CreateAppRequestInput } from "@/features/app-requests/types";

const prismaVersion = "7.10.1";

export const prismaPackages = {
  dependencies: {
    "@prisma/adapter-pg": prismaVersion,
    "@prisma/client": prismaVersion,
    prisma: prismaVersion,
  },
  // Prisma 7.10.1 pins Effect 3.20.0. Remove when Prisma ships a fixed version.
  overrides: { "@prisma/config": { effect: "3.22.6" } },
};

export async function buildGeneratedDatabaseFiles(input: CreateAppRequestInput): Promise<Record<string, string>> {
  if (input.databaseProvider !== "postgresql") return {};
  const read = (name: string) => readFile(path.join(process.cwd(), "templates/shared", name), "utf8");
  if (input.templateSlug === "python-fastapi") return {
    "cu_launch_diagnostics.py": await read("diagnostics/cu_launch_diagnostics.py"),
    "app-portal/diagnostics-migration.sql": await read("diagnostics/migration.sql"),
    "app-portal/migrate-diagnostics.py": `# Run deliberately before enabling syntheticPersistence in the manifest.\nimport os\nfrom pathlib import Path\nimport psycopg\nwith psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=3, options="-c statement_timeout=5000") as connection:\n    connection.execute(Path(__file__).with_name("diagnostics-migration.sql").read_text())\n`,
  };
  return {
    "prisma.config.ts": await read("prisma/prisma.config.ts.template"),
    "prisma/schema.prisma": await read("prisma/schema.prisma"),
    "src/lib/db.ts": await read("prisma/db.ts.template"),
    "src/lib/cu-launch-diagnostics.mjs": await read("diagnostics/database-probe.mjs"),
    "src/lib/cu-launch-diagnostics.d.mts": await read("diagnostics/database-probe.d.mts"),
    "src/lib/cu-launch-diagnostics-prisma.ts": await read("prisma/diagnostics-adapter.ts.template"),
    "src/app/api/cu-launch/diagnostics/database/route.ts": `import manifest from "../../../../../../app-portal/deployment-manifest.json";\nimport { createDatabaseProbeHandler } from "@/lib/cu-launch-diagnostics.mjs";\nimport { connect } from "@/lib/cu-launch-diagnostics-prisma";\nexport const runtime = "nodejs";\nexport const dynamic = "force-dynamic";\nexport const POST = createDatabaseProbeHandler({ connect, capability: manifest.diagnostics?.database });\n`,
    "prisma/migrations/00000000000001_diagnostics/migration.sql": await read("diagnostics/migration.sql"),
  };
}
