import { z } from "zod/v3";
import { repositoryImportInputError } from "./errors";

export const importChoicesSchema = z.object({
  appName: z.string().trim().min(2, "Enter at least 2 characters.").max(80, "Use at most 80 characters."),
  description: z.string().trim().max(500, "Use at most 500 characters."),
  databaseProvider: z.enum(["none", "postgresql"]),
  entraLogin: z.boolean(),
  publicAcknowledgement: z.literal(true).optional(),
});

export const repositoryUrlSchema = z.string().trim().url("Enter a GitHub repository URL.").max(300);

export function requireAudienceConfirmation(input: z.infer<typeof importChoicesSchema>) {
  if (!input.entraLogin && !input.publicAcknowledgement) {
    throw repositoryImportInputError("Acknowledge that anyone with the address can use this public app.");
  }
}

export function parseImportForm(data: FormData) {
  const login = data.get("entraLogin");
  const input = importChoicesSchema.parse({
    appName: data.get("appName"),
    description: data.get("description") ?? "",
    databaseProvider: data.get("databaseProvider"),
    entraLogin: login === "true" ? true : login === "false" ? false : undefined,
    ...(data.get("publicAcknowledgement") === "true" ? { publicAcknowledgement: true } : {}),
  });
  requireAudienceConfirmation(input);
  return input;
}
