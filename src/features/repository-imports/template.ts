import type { Prisma } from "@prisma/client";

export async function upsertImportedTemplate(db: Pick<Prisma.TransactionClient, "template">) {
  const template = {
    slug: "imported-web-app",
    name: "Imported Web App",
    description: "Existing GitHub app prepared for Azure App Service publishing.",
    version: "1.0.0",
    status: "ACTIVE" as const,
    inputSchema: {},
    hostingOptions: ["Azure App Service"],
  };
  return db.template.upsert({ where: { slug: template.slug }, update: template, create: template });
}
