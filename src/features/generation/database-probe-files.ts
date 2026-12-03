import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CreateAppRequestInput } from "@/features/app-requests/types";

export async function buildDatabaseProbeFiles(input: CreateAppRequestInput): Promise<Record<string, string>> {
  if (input.databaseProvider !== "postgresql") return {};
  const read = (name: string) => readFile(path.join(process.cwd(), "templates/shared/diagnostics", name), "utf8");
  if (input.templateSlug === "python-fastapi") return {
    "cu_launch_diagnostics.py": await read("cu_launch_diagnostics.py"),
    "app-portal/diagnostics-migration.sql": await read("migration.sql"),
    "app-portal/migrate-diagnostics.py": `# Run deliberately before enabling syntheticPersistence in the manifest.\nimport os\nfrom pathlib import Path\nimport psycopg\nwith psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=3, options="-c statement_timeout=5000") as connection:\n    connection.execute(Path(__file__).with_name("diagnostics-migration.sql").read_text())\n`,
  };
  return {
    "src/lib/cu-launch-diagnostics.mjs": await read("database-probe.mjs"),
    "src/lib/cu-launch-diagnostics.d.mts": await read("database-probe.d.mts"),
    "src/lib/cu-launch-diagnostics-prisma.mjs": await read("prisma-adapter.mjs"),
    "src/lib/cu-launch-diagnostics-prisma.d.mts": await read("prisma-adapter.d.mts"),
    "src/app/api/cu-launch/diagnostics/database/route.ts": `import manifest from "../../../../../../app-portal/deployment-manifest.json";\nimport { createDatabaseProbeHandler } from "@/lib/cu-launch-diagnostics.mjs";\nimport { connect } from "@/lib/cu-launch-diagnostics-prisma.mjs";\nexport const runtime = "nodejs";\nexport const dynamic = "force-dynamic";\nexport const POST = createDatabaseProbeHandler({ connect, capability: manifest.diagnostics?.database });\n`,
    "prisma/migrations/00000000000001_diagnostics/migration.sql": await read("migration.sql"),
  };
}
