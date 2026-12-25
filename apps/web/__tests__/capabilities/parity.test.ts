import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { asc } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { auditEvents } from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  approvedAfterDryRun,
  ctxFor,
  setupDb,
} from "../helpers/capability-fixtures";

const execute = createExecutor(registry);
let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());

const input = {
  type: "client",
  classification: "business",
  company: "Parity Ltd",
};

describe("create_contact from the web and from an agent", () => {
  it("gives the same result and the same audit row", async () => {
    const web = await execute("create_contact", input, ctxFor(db));
    const agent = await execute(
      "create_contact",
      input,
      await approvedAfterDryRun(
        execute,
        db,
        "create_contact",
        ctxFor(db, {
          channel: "agent",
          actor: { kind: "agent", threadId: null },
          idempotencyKey: "agent:t1:call_1",
        }),
        input,
      ),
    );
    expect(web.ok && agent.ok).toBe(true);
    const [a, b] = await db
      .select()
      .from(auditEvents)
      .orderBy(asc(auditEvents.occurredAt));
    expect(a?.inputHash).toMatch(/^[0-9a-f]{64}$/);
    const same = (r: typeof a) => ({
      ...r,
      id: null,
      entityId: null,
      actorKind: null,
      channel: null,
      idempotencyKey: null,
      approvalId: null,
      occurredAt: null,
      traceId: null,
    });
    expect(same(b)).toEqual(same(a));
    expect(a).toMatchObject({ channel: "web", actorKind: "user" });
    expect(b).toMatchObject({
      channel: "agent",
      actorKind: "agent",
      approvalId: expect.any(String),
    });
  });
});
