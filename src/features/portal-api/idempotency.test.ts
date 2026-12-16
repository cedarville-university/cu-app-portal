import { describe, expect, it, vi } from "vitest";
import { PortalApiError } from "./errors";
import {
  executeIdempotentMutation,
  executeIdempotentMutationWithMetadata,
  type PortalApiOperationRecord,
  type PortalApiOperationStore,
} from "./idempotency";
import { sha256StableJson } from "./stable-json";

const key = "53b6240b-2f6f-4ab8-bf70-3458b861bf3f";

class InMemoryOperationStore implements PortalApiOperationStore {
  private readonly records = new Map<string, PortalApiOperationRecord>();

  async deleteExpired(now: Date) {
    for (const [recordKey, record] of this.records) {
      if (record.expiresAt <= now) this.records.delete(recordKey);
    }
  }

  async find(actorUserId: string, operation: string, idempotencyKey: string) {
    return this.records.get(`${actorUserId}:${operation}:${idempotencyKey}`) ?? null;
  }

  async create(record: Omit<PortalApiOperationRecord, "id" | "createdAt" | "updatedAt">) {
    const recordKey = `${record.actorUserId}:${record.operation}:${record.idempotencyKey}`;
    if (this.records.has(recordKey)) {
      const error = new Error("unique violation") as Error & { code: string };
      error.code = "P2002";
      throw error;
    }

    const now = new Date();
    const created = { ...record, id: `op-${this.records.size + 1}`, createdAt: now, updatedAt: now };
    this.records.set(recordKey, created);
    return created;
  }

  async update(id: string, update: Pick<PortalApiOperationRecord, "state" | "safeResult" | "errorCode">) {
    const record = [...this.records.values()].find((candidate) => candidate.id === id);
    if (!record) throw new Error("missing record");
    Object.assign(record, update, { updatedAt: new Date() });
    return record;
  }

  async insertExpired(record: PortalApiOperationRecord) {
    this.records.set(`${record.actorUserId}:${record.operation}:${record.idempotencyKey}`, record);
  }

  all() {
    return [...this.records.values()];
  }
}

class SimultaneousCreateStore extends InMemoryOperationStore {
  createCalls = 0;
  uniqueViolations = 0;
  private secondCreateArrived: (() => void) | undefined;
  private firstCreateStored: (() => void) | undefined;
  private readonly secondCreateArrivedPromise = new Promise<void>((resolve) => {
    this.secondCreateArrived = resolve;
  });
  private readonly firstCreateStoredPromise = new Promise<void>((resolve) => {
    this.firstCreateStored = resolve;
  });

  override async create(record: Omit<PortalApiOperationRecord, "id" | "createdAt" | "updatedAt">) {
    this.createCalls += 1;
    if (this.createCalls === 1) {
      await this.secondCreateArrivedPromise;
      const created = await super.create(record);
      this.firstCreateStored?.();
      return created;
    }

    this.secondCreateArrived?.();
    await this.firstCreateStoredPromise;
    try {
      return await super.create(record);
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
        this.uniqueViolations += 1;
      }
      throw error;
    }
  }
}

class SuccessFinalizationFailureStore extends InMemoryOperationStore {
  readonly updateStates: PortalApiOperationRecord["state"][] = [];

  override async update(
    id: string,
    update: Pick<PortalApiOperationRecord, "state" | "safeResult" | "errorCode">,
  ) {
    this.updateStates.push(update.state);
    if (update.state === "SUCCEEDED") {
      throw new Error("success persistence unavailable");
    }
    return super.update(id, update);
  }
}

function mutationOptions(store: PortalApiOperationStore, overrides: Record<string, unknown> = {}) {
  return {
    actorUserId: "user-1",
    operation: "create_app",
    idempotencyKey: key,
    input: { appName: "Test" },
    expiresInSeconds: 604800,
    claimRateLimit: vi.fn(),
    execute: vi.fn().mockResolvedValue({ requestId: "req-1" }),
    store,
    ...overrides,
  };
}

describe("stable portal API input JSON", () => {
  it("hashes equivalent objects with different property order identically", async () => {
    await expect(sha256StableJson({ b: ["first", "second"], a: 1 })).resolves.toBe(
      await sha256StableJson({ a: 1, b: ["first", "second"] }),
    );
  });

  it("keeps JSON __proto__ keys as own input fields", async () => {
    const protoInput = JSON.parse('{"__proto__":{"changed":true}}');

    await expect(sha256StableJson(protoInput)).resolves.not.toBe(await sha256StableJson({}));
  });

  it("rejects values JSON cannot safely represent", async () => {
    await expect(sha256StableJson({ value: undefined })).rejects.toThrow("undefined");
    await expect(sha256StableJson({ value: Number.POSITIVE_INFINITY })).rejects.toThrow(
      "finite",
    );
  });
});

describe("executeIdempotentMutation", () => {
  it("reports fresh execution separately from replay while preserving original completion time", async () => {
    const store = new InMemoryOperationStore();
    const options = mutationOptions(store);
    const first = await executeIdempotentMutationWithMetadata(options);
    const replay = await executeIdempotentMutationWithMetadata(options);
    expect(first.value).toEqual({ requestId: "req-1" });
    expect(first.operation).toMatchObject({ id: "op-1", execution: "EXECUTED", completedAt: expect.any(String) });
    expect(replay).toEqual({ value: first.value, operation: { ...first.operation, execution: "REPLAYED" } });
    expect(options.execute).toHaveBeenCalledOnce();
    expect(store.all()[0].safeResult).toEqual({ requestId: "req-1" });
    expect(store.all()[0].safeResult).not.toHaveProperty("operation");
  });

  it("returns legacy cached values with replay metadata without inventing an outcome", async () => {
    const store = new InMemoryOperationStore();
    const options = mutationOptions(store, { execute: vi.fn().mockResolvedValue({ status: "READY" }) });
    await executeIdempotentMutation(options);
    expect(await executeIdempotentMutationWithMetadata(options)).toMatchObject({
      value: { status: "READY" }, operation: { execution: "REPLAYED" } });
  });

  it("replays a succeeded result for an identical key and canonical input", async () => {
    const store = new InMemoryOperationStore();
    const execute = vi.fn().mockResolvedValue({ requestId: "req-1" });
    const first = mutationOptions(store, { input: { b: "value", a: "Test" }, execute });

    await expect(executeIdempotentMutation(first)).resolves.toEqual({ requestId: "req-1" });
    await expect(
      executeIdempotentMutation({ ...first, input: { a: "Test", b: "value" } }),
    ).resolves.toEqual({ requestId: "req-1" });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(first.claimRateLimit).toHaveBeenCalledTimes(1);
  });

  it("rejects changed input under a reused key after consuming a mutation allowance", async () => {
    const store = new InMemoryOperationStore();
    await executeIdempotentMutation(mutationOptions(store));
    const changed = mutationOptions(store, { input: { appName: "Changed" } });

    await expect(executeIdempotentMutation(changed)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(changed.claimRateLimit).toHaveBeenCalledTimes(1);
    expect(changed.execute).not.toHaveBeenCalled();
  });

  it("keeps a pending claim with its first caller and rejects a duplicate", async () => {
    const store = new InMemoryOperationStore();
    let releaseFirst: ((result: { requestId: string }) => void) | undefined;
    const execute = vi.fn(
      () => new Promise<{ requestId: string }>((resolve) => { releaseFirst = resolve; }),
    );
    const first = mutationOptions(store, { execute });
    const firstRun = executeIdempotentMutation(first);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));

    const duplicate = mutationOptions(store);
    await expect(executeIdempotentMutation(duplicate)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(duplicate.claimRateLimit).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);

    releaseFirst?.({ requestId: "req-1" });
    await expect(firstRun).resolves.toEqual({ requestId: "req-1" });
  });

  it("executes only once when simultaneous claims race at the unique pending insert", async () => {
    const store = new SimultaneousCreateStore();
    const execute = vi.fn().mockResolvedValue({ requestId: "req-1" });
    const first = mutationOptions(store, { execute });
    const second = mutationOptions(store, { execute });

    await expect(Promise.all([executeIdempotentMutation(first), executeIdempotentMutation(second)]))
      .resolves.toEqual([{ requestId: "req-1" }, { requestId: "req-1" }]);

    expect(store.createCalls).toBe(2);
    expect(store.uniqueViolations).toBe(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(first.claimRateLimit).toHaveBeenCalledTimes(1);
    expect(second.claimRateLimit).toHaveBeenCalledTimes(1);
  });

  it("persists and safely replays a failure", async () => {
    const store = new InMemoryOperationStore();
    const execute = vi.fn().mockRejectedValue(
      new PortalApiError("ACTION_REQUIRED", "Complete setup before publishing."),
    );
    const first = mutationOptions(store, { execute });

    await expect(executeIdempotentMutation(first)).rejects.toMatchObject({
      code: "ACTION_REQUIRED",
      message: "Complete setup before publishing.",
    });
    expect(store.all()[0]).toMatchObject({
      state: "FAILED",
      safeResult: {
        code: "ACTION_REQUIRED",
        message: "Complete setup before publishing.",
        retryAfterSeconds: null,
      },
    });

    await expect(executeIdempotentMutation({ ...first, execute: vi.fn() })).rejects.toMatchObject({
      code: "ACTION_REQUIRED",
      message: "Complete setup before publishing.",
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("keeps a completed mutation pending when persisting its success result fails", async () => {
    const store = new SuccessFinalizationFailureStore();
    const execute = vi.fn().mockResolvedValue({ requestId: "req-1" });

    await expect(
      executeIdempotentMutation(mutationOptions(store, { execute })),
    ).rejects.toThrow("success persistence unavailable");

    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.updateStates).toEqual(["SUCCEEDED"]);
    expect(store.all()[0]).toMatchObject({
      state: "PENDING",
      safeResult: null,
      errorCode: null,
    });
  });

  it("reconstructs a lost receipt from the durable operation link without repeating provider work", async () => {
    const store = new InMemoryOperationStore();
    vi.spyOn(store, "update").mockRejectedValueOnce(new Error("receipt unavailable"));
    const execute = vi.fn(async (operationId: string) => ({ attemptId: operationId + "-attempt" }));
    const reconcile = vi.fn(async (operationId: string) => ({ attemptId: operationId + "-attempt" }));
    const options = { ...mutationOptions(store), operation: "retry_publish", execute, reconcile,
      resultReferences: ({ attemptId }: { attemptId: string }) => ({ appRequestId: "app", publishAttemptId: attemptId }) };
    await expect(executeIdempotentMutationWithMetadata(options)).rejects.toThrow("receipt unavailable");
    await expect(executeIdempotentMutationWithMetadata({ ...options, input: { appName: "different" } })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(reconcile).not.toHaveBeenCalled();
    const replay = await executeIdempotentMutationWithMetadata(options);
    expect(replay).toMatchObject({ value: { attemptId: "op-1-attempt" }, operation: { id: "op-1", execution: "REPLAYED" } });
    expect(store.all()[0]).toMatchObject({ state: "SUCCEEDED", publishAttemptId: "op-1-attempt" });
    expect(reconcile).toHaveBeenCalledExactlyOnceWith("op-1");
    expect(execute).toHaveBeenCalledExactlyOnceWith("op-1");
  });

  it("persists app and publish references from a successful mutation", async () => {
    const store = new InMemoryOperationStore();
    const result = { requestId: "req-1", attemptId: "attempt-1" };

    await expect(
      executeIdempotentMutation(
        mutationOptions(store, {
          execute: vi.fn().mockResolvedValue(result),
          resultReferences: (value: typeof result) => ({
            appRequestId: value.requestId,
            publishAttemptId: value.attemptId,
          }),
        }),
      ),
    ).resolves.toEqual(result);

    expect(store.all()[0]).toMatchObject({
      state: "SUCCEEDED",
      appRequestId: "req-1",
      publishAttemptId: "attempt-1",
    });
  });

  it("allows a key to be reused after its stored operation expires", async () => {
    const store = new InMemoryOperationStore();
    await store.insertExpired({
      id: "expired-op",
      actorUserId: "user-1",
      operation: "create_app",
      idempotencyKey: key,
      inputDigest: "old-digest",
      state: "SUCCEEDED",
      safeResult: { requestId: "old" },
      errorCode: null,
      expiresAt: new Date("2020-01-01T00:00:00.000Z"),
      createdAt: new Date("2020-01-01T00:00:00.000Z"),
      updatedAt: new Date("2020-01-01T00:00:00.000Z"),
    });

    await expect(executeIdempotentMutation(mutationOptions(store))).resolves.toEqual({ requestId: "req-1" });
  });

  it("rejects an invalid idempotency key before mutation work", async () => {
    const store = new InMemoryOperationStore();
    const mutation = mutationOptions(store, { idempotencyKey: "not-a-uuid" });

    await expect(executeIdempotentMutation(mutation)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(mutation.claimRateLimit).not.toHaveBeenCalled();
    expect(mutation.execute).not.toHaveBeenCalled();
  });
});
