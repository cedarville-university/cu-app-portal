export function connect(databaseUrl: string): Promise<{
  query(command: "PING" | "INSERT" | "READ" | "DELETE" | "EXPIRED", args?: string[]): Promise<unknown>;
  close(): Promise<void>;
}>;
