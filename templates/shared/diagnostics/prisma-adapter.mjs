import { PrismaClient } from "@prisma/client";
export async function connect(databaseUrl) {
  const url = new URL(databaseUrl);
  url.searchParams.set("connection_limit", "1");
  url.searchParams.set("connect_timeout", "3");
  url.searchParams.set("pool_timeout", "3");
  const db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  return {
    async query(command, args = []) {
      // Each query is a committed transaction. Each connect() has its own pool,
      // so persistence READ cannot reuse INSERT's transaction or connection.
      return db.$transaction(async tx => {
        await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '3000ms'");
        if (command === "PING") return tx.$queryRaw`SELECT 1 AS ok`;
        if (command === "INSERT") return tx.$executeRaw`INSERT INTO cu_launch_diagnostics (operation_id, value, expires_at) VALUES (${args[0]}::uuid, ${args[1]}, now() + interval '1 hour')`;
        if (command === "READ") return tx.$queryRaw`SELECT value FROM cu_launch_diagnostics WHERE operation_id = ${args[0]}::uuid`;
        if (command === "DELETE") return tx.$executeRaw`DELETE FROM cu_launch_diagnostics WHERE operation_id = ${args[0]}::uuid`;
        if (command === "EXPIRED") return tx.$executeRaw`DELETE FROM cu_launch_diagnostics WHERE operation_id IN (SELECT operation_id FROM cu_launch_diagnostics WHERE expires_at < now() ORDER BY expires_at LIMIT 100)`;
        throw new Error("Unsupported diagnostic command");
      }, { maxWait: 3000, timeout: 4000 });
    },
    close: () => db.$disconnect(),
  };
}
