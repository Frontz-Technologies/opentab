import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { systemRoleDb } from "../helpers/system-role-db";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { jobOutbox } from "@opentab/db/schema";
import { seedOrg } from "../helpers/documents-fixtures";

const { dbHolder, h } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  h: {
    jobs: new Map<string, unknown>(),
    opts: new Map<string, unknown>(),
    runs: 0,
    behaviour: "ok" as "ok" | "down" | "lostAck",
    failMarker: "",
  },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => systemRoleDb(dbHolder.current),
}));
// Fake queue that honours jobId like BullMQ: an add with an existing id is ignored.
vi.mock("@/lib/jobs/queues", () => ({
  enqueue: vi.fn(
    async (_queue: string, payload: unknown, opts?: { jobId?: string }) => {
      if (
        h.failMarker &&
        (payload as { ownerId?: string }).ownerId === h.failMarker
      ) {
        throw new Error("poison");
      }
      if (h.behaviour === "down") throw new Error("Job queue is unavailable");
      const id = opts?.jobId ?? crypto.randomUUID();
      if (!h.jobs.has(id)) {
        h.jobs.set(id, payload);
        h.opts.set(id, opts);
        h.runs++;
      }
      if (h.behaviour === "lostAck") throw new Error("ack lost");
      return { id };
    },
  ),
}));

import { enqueueInTx, drainOutbox } from "@/lib/jobs/outbox";

let teardown: () => Promise<void> | void;
let orgA = "";
let orgB = "";

const makeDue = (id?: string) => {
  const q = dbHolder.current
    .update(jobOutbox)
    .set({ nextAttemptAt: new Date(Date.now() - 1000) });
  return id ? q.where(eq(jobOutbox.id, id)) : q;
};

const insertRow = (orgId: string, ownerId = "e1") =>
  dbHolder.current.transaction((tx) =>
    enqueueInTx(tx as never, orgId, "delete-stored-files", {
      orgId,
      ownerId,
      filePaths: [`${orgId}/expenses/a.pdf`],
    }),
  );

const rowById = async (id: string) =>
  (
    await dbHolder.current.select().from(jobOutbox).where(eq(jobOutbox.id, id))
  )[0];

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
  orgA = await seedOrg(ctx.db, "outbox-a");
  orgB = await seedOrg(ctx.db, "outbox-b");
});

afterAll(async () => {
  await teardown?.();
});

beforeEach(async () => {
  h.jobs.clear();
  h.opts.clear();
  h.runs = 0;
  h.behaviour = "ok";
  h.failMarker = "";
  await dbHolder.current.delete(jobOutbox);
});

describe("outbox", () => {
  it("T-30: a send-document job keeps its retries for over two hours, the others keep the queue default", async () => {
    const [{ id: other }] = await dbHolder.current
      .insert(jobOutbox)
      .values({ orgId: orgA, queue: "backup", payload: {} })
      .returning({ id: jobOutbox.id });
    const task = (t: string) =>
      dbHolder.current.transaction((tx) =>
        enqueueInTx(tx as never, orgA, "send-document", {
          orgId: orgA,
          documentId: crypto.randomUUID(),
          userId: null,
          task: t as "send",
        }),
      );
    const send = await task("send");
    const cancel = await task("cancel");
    await drainOutbox();
    expect(h.opts.get(other)).toEqual({ jobId: other });
    for (const id of [send, cancel]) {
      expect(h.opts.get(id)).toEqual({
        jobId: id,
        attempts: 8,
        backoff: { type: "exponential", delay: 60_000 },
      });
    }
  });

  it("waits out a storage outage and keeps a delete that still failed", async () => {
    const id = await insertRow(orgA);
    await drainOutbox();
    expect(h.opts.get(id)).toEqual({
      jobId: id,
      attempts: 8,
      backoff: { type: "exponential", delay: 60_000 },
      removeOnFail: false,
    });
  });

  it("saves a row with the org id inside the transaction", async () => {
    const id = await insertRow(orgA);
    const row = await rowById(id);
    expect(row).toBeDefined();
    expect(row.orgId).toBe(orgA);
    expect(row.attempts).toBe(0);
    expect(row.failedAt).toBeNull();

    await dbHolder.current
      .transaction(async (tx) => {
        await enqueueInTx(tx as never, orgA, "delete-stored-files", {
          orgId: orgA,
          ownerId: "e2",
          filePaths: [`${orgA}/expenses/b.pdf`],
        });
        throw new Error("boom");
      })
      .catch(() => {});

    const rows = await dbHolder.current.select().from(jobOutbox);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(id);
  });

  it("Redis down: the row stays, backs off, and a later drain sends it and removes it", async () => {
    const id = await insertRow(orgA);
    h.behaviour = "down";

    expect(await drainOutbox()).toEqual({ sent: 0, failed: 1, dead: 0 });
    const row = await rowById(id);
    expect(row.attempts).toBe(1);
    expect(row.lastError).toBe("Job queue is unavailable");
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    expect(await drainOutbox()).toEqual({ sent: 0, failed: 0, dead: 0 });
    expect((await rowById(id)).attempts).toBe(1);

    h.behaviour = "ok";
    await makeDue(id);
    expect(await drainOutbox()).toEqual({ sent: 1, failed: 0, dead: 0 });
    expect(await rowById(id)).toBeUndefined();
    expect([...h.jobs.keys()]).toEqual([id]);
  });

  it("the same row sent twice runs once (lost acknowledgement)", async () => {
    const id = await insertRow(orgA);
    h.behaviour = "lostAck";
    expect(await drainOutbox()).toEqual({ sent: 0, failed: 1, dead: 0 });
    expect(await rowById(id)).toBeDefined();

    await makeDue(id);
    h.behaviour = "ok";
    expect(await drainOutbox()).toEqual({ sent: 1, failed: 0, dead: 0 });
    expect(await rowById(id)).toBeUndefined();
    expect(h.runs).toBe(1);
    expect(h.jobs.size).toBe(1);
  });

  it("a row that always fails does not block a good row", async () => {
    const badId = await insertRow(orgA, "bad");
    const goodId = await insertRow(orgA, "good");
    h.failMarker = "bad";

    expect(await drainOutbox()).toEqual({ sent: 1, failed: 1, dead: 0 });
    expect(await rowById(goodId)).toBeUndefined();
    expect(await rowById(badId)).toBeDefined();

    let last = { sent: 0, failed: 0, dead: 0 };
    for (let i = 0; i < 9; i++) {
      await makeDue(badId);
      last = await drainOutbox();
    }
    expect(last).toEqual({ sent: 0, failed: 0, dead: 1 });
    const dead = await rowById(badId);
    expect(dead.attempts).toBe(10);
    expect(dead.failedAt).not.toBeNull();

    await makeDue(badId);
    expect(await drainOutbox()).toEqual({ sent: 0, failed: 0, dead: 0 });
    expect((await rowById(badId)).attempts).toBe(10);
  });

  it("unknown queue name is kept and counted as failed", async () => {
    const [row] = await dbHolder.current
      .insert(jobOutbox)
      .values({ orgId: orgA, queue: "nope", payload: {} })
      .returning({ id: jobOutbox.id });

    expect(await drainOutbox()).toEqual({ sent: 0, failed: 1, dead: 0 });
    expect((await rowById(row.id)).lastError).toBe("unknown queue");
  });

  it("does not touch rows of another org that are not due", async () => {
    const idA = await insertRow(orgA);
    const [rowB] = await dbHolder.current
      .insert(jobOutbox)
      .values({
        orgId: orgB,
        queue: "delete-stored-files",
        payload: {
          orgId: orgB,
          ownerId: "e9",
          filePaths: [`${orgB}/expenses/a.pdf`],
        },
        nextAttemptAt: new Date(Date.now() + 60 * 60 * 1000),
      })
      .returning({ id: jobOutbox.id });

    expect(await drainOutbox()).toEqual({ sent: 1, failed: 0, dead: 0 });
    expect(await rowById(idA)).toBeUndefined();
    const b = await rowById(rowB.id);
    expect(b.attempts).toBe(0);
    expect(b.lastError).toBeNull();

    await insertRow(orgA, "boom");
    h.failMarker = "boom";
    expect(await drainOutbox()).toEqual({ sent: 0, failed: 1, dead: 0 });
    const b2 = await rowById(rowB.id);
    expect(b2.attempts).toBe(0);
    expect(b2.lastError).toBeNull();
  });

  it("does not depend on the result shape of db.execute (postgres-js returns a bare array)", async () => {
    const id = await insertRow(orgA);
    const exec = vi
      .spyOn(dbHolder.current, "execute")
      .mockResolvedValue([] as never);
    try {
      expect(await drainOutbox()).toEqual({ sent: 1, failed: 0, dead: 0 });
      expect(exec).not.toHaveBeenCalled();
    } finally {
      exec.mockRestore();
    }
    expect(await rowById(id)).toBeUndefined();
    expect([...h.jobs.keys()]).toEqual([id]);
  });

  it("keeps a row back until its notBefore time", async () => {
    const notBefore = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const id = await dbHolder.current.transaction((tx) =>
      enqueueInTx(
        tx as never,
        orgA,
        "delete-stored-files",
        {
          orgId: orgA,
          ownerId: "e1",
          filePaths: [`${orgA}/expenses/a.pdf`],
        },
        { notBefore },
      ),
    );

    expect(await drainOutbox()).toEqual({ sent: 0, failed: 0, dead: 0 });

    const row = await rowById(id);
    expect(row.nextAttemptAt.getTime()).toBe(notBefore.getTime());
    expect(h.jobs.size).toBe(0);
  });
});
