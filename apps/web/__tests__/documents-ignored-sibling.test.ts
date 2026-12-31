import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb } from "@opentab/db/test-utils";
import { inboxItems, INBOX_ITEM_STATUS } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { hasIgnoredSibling } from "@/lib/inbox/ignore-row";

describe("hasIgnoredSibling", () => {
  let teardown: () => Promise<void>;
  let counter = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  async function seedSibling(
    orgId: string,
    overrides: Partial<typeof inboxItems.$inferInsert> = {},
  ) {
    counter += 1;
    await dbHolder.current.insert(inboxItems).values({
      orgId,
      source: "mydata_received",
      direction: "purchase",
      kind: "bill",
      externalRef: `IGN-${counter}`,
      sourceUid: "U",
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: "user_ignored",
      ...overrides,
    });
  }

  const arriving = () => ({ id: randomUUID(), sourceUid: "U" });

  it("is false when nothing is stored", async () => {
    const org = await seedOrg(dbHolder.current, "ign-none");
    expect(await hasIgnoredSibling(dbHolder.current, org, arriving())).toBe(
      false,
    );
  });

  it.each(["user_ignored", "user_deleted"])(
    "is true for a sibling ignored as %s",
    async (reason) => {
      const org = await seedOrg(dbHolder.current, `ign-${reason}`);
      await seedSibling(org, { ignoreReason: reason });
      expect(await hasIgnoredSibling(dbHolder.current, org, arriving())).toBe(
        true,
      );
    },
  );

  it("is true for an ignored sibling without a reason", async () => {
    const org = await seedOrg(dbHolder.current, "ign-null-reason");
    await seedSibling(org, { ignoreReason: null });
    expect(await hasIgnoredSibling(dbHolder.current, org, arriving())).toBe(
      true,
    );
  });

  it("is false for a sibling cancelled in the source", async () => {
    const org = await seedOrg(dbHolder.current, "ign-cancelled");
    await seedSibling(org, { ignoreReason: "cancelled_in_source" });
    expect(await hasIgnoredSibling(dbHolder.current, org, arriving())).toBe(
      false,
    );
  });

  it("is false for a sibling of another organisation", async () => {
    const org = await seedOrg(dbHolder.current, "ign-org");
    const other = await seedOrg(dbHolder.current, "ign-org-other");
    await seedSibling(other);
    expect(await hasIgnoredSibling(dbHolder.current, org, arriving())).toBe(
      false,
    );
  });

  it("is false for a sibling with another UID", async () => {
    const org = await seedOrg(dbHolder.current, "ign-uid");
    await seedSibling(org, { sourceUid: "OTHER" });
    expect(await hasIgnoredSibling(dbHolder.current, org, arriving())).toBe(
      false,
    );
  });

  it("is false for a matched sibling", async () => {
    const org = await seedOrg(dbHolder.current, "ign-matched");
    await seedSibling(org, {
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: (await seedBill(dbHolder.current, org)).id,
      ignoreReason: null,
    });
    expect(await hasIgnoredSibling(dbHolder.current, org, arriving())).toBe(
      false,
    );
  });

  it("is false without a query when the row has no UID", async () => {
    const org = await seedOrg(dbHolder.current, "ign-null-uid");
    await seedSibling(org);
    const spy = vi.spyOn(dbHolder.current, "select");
    expect(
      await hasIgnoredSibling(dbHolder.current, org, {
        id: randomUUID(),
        sourceUid: null,
      }),
    ).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("queries when the row has a UID", async () => {
    const org = await seedOrg(dbHolder.current, "ign-uid-control");
    const spy = vi.spyOn(dbHolder.current, "select");
    await hasIgnoredSibling(dbHolder.current, org, arriving());
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("is false for the row itself", async () => {
    const org = await seedOrg(dbHolder.current, "ign-self");
    const id = randomUUID();
    await seedSibling(org, { id });
    expect(
      await hasIgnoredSibling(dbHolder.current, org, { id, sourceUid: "U" }),
    ).toBe(false);
  });
});
