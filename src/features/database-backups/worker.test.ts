// @vitest-environment node
import { it, expect } from "vitest";
import { verifyBytes } from "./storage";
import { limited } from "./export";
import { Readable } from "node:stream";

it("rejects corrupt archives and truncated uploads", async () => {
  await expect(
    verifyBytes(new Response("bad"), 3, "0".repeat(64)),
  ).rejects.toThrow();
  await expect(
    verifyBytes(new Response("short"), 6, "0".repeat(64)),
  ).rejects.toThrow();
});
it("stops an oversized export", async () => {
  await expect(limited(Readable.from([Buffer.alloc(4)]), 3)).rejects.toThrow();
});
