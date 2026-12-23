import { ManagedIdentityCredential } from "@azure/identity";
import { ServiceBusClient } from "@azure/service-bus";
import { prisma } from "@/lib/db";
import { provisionPending } from "@/features/database-backups/provision";
import { runBackup, sweep } from "@/features/database-backups/worker";

async function main() {
  if (process.env.BACKUP_MODE === "provision") {
    try {
      await provisionPending();
      console.info("Backup provisioner completed");
    } finally {
      await prisma.$disconnect();
    }
    return;
  }
  const client = new ServiceBusClient(
    process.env.BACKUP_NAMESPACE!,
    new ManagedIdentityCredential({ clientId: process.env.BACKUP_CLIENT_ID }),
  );
  const queue = "database-backups";
  try {
    if (process.env.BACKUP_MODE === "scheduler") {
      const sender = client.createSender(queue);
      await sweep((id) => sender.sendMessages({ body: { id } }));
      console.info("Backup scheduler completed");
      return;
    }
    const receiver = client.createReceiver(queue);
    const [message] = await receiver.receiveMessages(1, {
      maxWaitTimeInMs: 15000,
    });
    if (!message) return;
    // The durable row and lease recover interrupted deliveries after settlement.
    await receiver.completeMessage(message);
    if (typeof message.body?.id === "string") await runBackup(message.body.id);
  } finally {
    await client.close();
    await prisma.$disconnect();
  }
}
main().catch(() => {
  console.error("Backup job failed");
  process.exitCode = 1;
});
