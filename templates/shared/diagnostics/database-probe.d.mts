export type DiagnosticConnection = {
  query(command: "PING" | "INSERT" | "READ" | "DELETE" | "EXPIRED", args?: string[]): Promise<unknown>;
  close(): Promise<void>;
};
export function createDatabaseProbeHandler(options: {
  connect: (databaseUrl: string) => Promise<DiagnosticConnection>;
  capability: unknown;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
}): (request: Request) => Promise<Response>;
export function cleanupExpiredDiagnostics(connect: (databaseUrl: string) => Promise<DiagnosticConnection>, databaseUrl: string): Promise<void>;
