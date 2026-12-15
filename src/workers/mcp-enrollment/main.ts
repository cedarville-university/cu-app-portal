import { ManagedIdentityCredential } from "@azure/identity";
import { PrismaClient } from "@prisma/client";
import { setTimeout as sleep } from "node:timers/promises";
import { tick } from "./process";

const db = new PrismaClient();
const credential = new ManagedIdentityCredential();
async function run() {
  for (;;) {
    try {
      if (
        !(await tick(
          db,
          async () => (await credential.getToken("https://graph.microsoft.com/.default")).token,
        ))
      )
        await sleep(1000);
    } catch {
      console.error("Enrollment worker unavailable");
      await sleep(5000);
    }
  }
}
void run();
