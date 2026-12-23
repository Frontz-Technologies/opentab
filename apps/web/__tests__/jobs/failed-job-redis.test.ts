// Runs a failing job on a real Redis and reads back everything BullMQ stored.
// Skipped unless REDIS_URL is reachable.

import { afterAll, describe, expect, it, vi } from "vitest";
import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return holder.db;
  },
}));

const url = process.env.REDIS_URL;

async function reachable(): Promise<boolean> {
  if (!url) return false;
  const probe = new IORedis(url, {
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
    lazyConnect: true,
  });
  probe.on("error", () => undefined);
  try {
    await probe.connect();
    return (await probe.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const available = await reachable();

const NAME = "Zephyrine Quokka Holdings";
const ORG = "11111111-1111-4111-8111-111111111111";

/** Every value under the queue's keys, as one string. */
async function dump(redis: IORedis, queue: string): Promise<string> {
  const parts: string[] = [];
  for (const key of await redis.keys(`bull:${queue}:*`)) {
    const type = await redis.type(key);
    if (type === "string") parts.push((await redis.get(key)) ?? "");
    if (type === "hash") parts.push(JSON.stringify(await redis.hgetall(key)));
    if (type === "list") parts.push((await redis.lrange(key, 0, -1)).join());
    if (type === "zset") parts.push((await redis.zrange(key, 0, -1)).join());
    if (type === "set") parts.push((await redis.smembers(key)).join());
    if (type === "stream") {
      parts.push(JSON.stringify(await redis.xrange(key, "-", "+")));
    }
  }
  return parts.join("\n");
}

describe.skipIf(!available)("a failed job on a real Redis", () => {
  const connection = new IORedis(url!, { maxRetriesPerRequest: null });
  const queueName = `failed-job-${process.pid}`;
  const queue = new Queue(queueName, { connection });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    connection.disconnect();
  });

  it("keeps the code and constraint, not the query text", async () => {
    const { createTestDb } = await import("@opentab/db/test-utils");
    const { activities } = await import("@opentab/db/schema");
    const { defineOrgJob, orgPayloadSchema } =
      await import("@/lib/jobs/define-job");
    const test = await createTestDb();
    holder.db = test.db;
    const processor = defineOrgJob(queueName, orgPayloadSchema, async () => {
      await test.db.insert(activities).values({
        orgId: ORG,
        entityType: "invoice",
        entityId: ORG,
        type: "invoice.sent",
        payload: { label: NAME },
      });
    });
    const worker = new Worker(queueName, processor, { connection });
    const failed = new Promise<void>((resolve) =>
      worker.on("failed", () => resolve()),
    );
    const job = await queue.add("go", { orgId: ORG }, { attempts: 1 });
    await failed;
    await worker.close();
    await test.teardown();

    const stored = await queue.getJob(job.id!);
    expect(stored?.failedReason).toContain("23503");
    expect(stored?.failedReason).toContain(
      "activities_org_id_organisation_id_fk",
    );
    const everything = await dump(connection, queueName);
    expect(everything).toContain("23503");
    expect(everything).not.toContain(NAME);
  });
});
