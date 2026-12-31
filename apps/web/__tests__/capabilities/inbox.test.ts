import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  auditEvents,
  documentFlags,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import { createBillFromRecord, planBillFromRecord } from "@/lib/inbox";
import { prepareBillOfRow } from "@/lib/inbox/settle-purchase";
import { seedOrg } from "../helpers/documents-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let db: Db;
let teardown: () => Promise<void>;
let other: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  other = await seedOrg(db as never, "inbox-cards-other");
});
afterAll(async () => {
  await teardown();
});

let n = 0;

async function waiting(orgId: string = ORG) {
  n += 1;
  const [row] = await db
    .insert(inboxItems)
    .values({
      orgId,
      direction: "purchase",
      kind: "bill",
      source: "mydata_received",
      externalRef: `inbox-card-${n}`,
    })
    .returning();
  return row;
}

/** An open card of the inbox over a waiting item. */
async function openFlag(orgId: string = ORG) {
  const item = await waiting(orgId);
  const [flag] = await db
    .insert(documentFlags)
    .values({ orgId, kind: "cancelled_in_source", inboxItemId: item.id })
    .returning();
  return { item, flag };
}

const rowOf = async (id: string) =>
  (await db.select().from(inboxItems).where(eq(inboxItems.id, id)))[0];
const flagOf = async (id: string) =>
  (await db.select().from(documentFlags).where(eq(documentFlags.id, id)))[0];

const ignore = (inboxItemId: string, role?: "accountant") =>
  execute("ignore_inbox_item", { inboxItemId }, ctxFor(db, { role }));
const resolve = (input: unknown) =>
  execute("resolve_inbox_flag", input, ctxFor(db));

describe("ignore_inbox_item", () => {
  it("takes the item off and names it in the audit row", async () => {
    const row = await waiting();

    const out = await ignore(row.id);

    expect(out).toMatchObject({ ok: true, data: { kind: "ignored" } });
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.IGNORED);
    expect(
      await db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.capability, "ignore_inbox_item"),
            eq(auditEvents.entityId, row.id),
          ),
        ),
    ).toHaveLength(1);
  });

  it("answers not_found on a second click", async () => {
    const row = await waiting();
    await ignore(row.id);

    expect(await ignore(row.id)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  it("is refused to a role without books.write and leaves the item", async () => {
    const row = await waiting();

    expect(await ignore(row.id, "accountant")).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });
});

describe("resolve_inbox_flag", () => {
  it("does not settle another organisation's card", async () => {
    const { flag } = await openFlag(other);

    expect(await resolve({ flagId: flag.id, action: "dismiss" })).toMatchObject(
      { ok: false, error: { code: "not_found" } },
    );
    expect((await flagOf(flag.id)).status).toBe("open");
  });

  it("dismisses a card once, then refuses a second answer", async () => {
    const { flag } = await openFlag();

    const first = await resolve({ flagId: flag.id, action: "dismiss" });
    const again = await resolve({ flagId: flag.id, action: "dismiss" });

    expect(first).toMatchObject({ ok: true, data: { kind: "dismissed" } });
    expect(again).toMatchObject({
      ok: false,
      error: {
        code: "invalid_state",
        issues: [{ path: "reason", message: "already_settled" }],
      },
    });
  });

  it("refuses use_source without the amounts that were shown", async () => {
    const { flag } = await openFlag();

    expect(
      await resolve({ flagId: flag.id, action: "use_source" }),
    ).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect((await flagOf(flag.id)).status).toBe("open");
  });
});

describe("confirm_no_vat", () => {
  it("answers not_found for a bill that does not exist", async () => {
    expect(
      await execute(
        "confirm_no_vat",
        { documentId: crypto.randomUUID() },
        ctxFor(db),
      ),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("create_bill_from_record", () => {
  it("books nothing when the record changed after it was planned", async () => {
    const { id } = await waiting();
    await db
      .update(inboxItems)
      .set({ amount: "124.00", issueDate: "2026-03-10" })
      .where(eq(inboxItems.id, id));
    const plan = await planBillFromRecord(ORG, id, prepareBillOfRow);
    await db
      .update(inboxItems)
      .set({ updatedAt: new Date(Date.now() + 1000) })
      .where(eq(inboxItems.id, id));

    const out = await db.transaction((tx) =>
      createBillFromRecord(tx, ORG, id, { plan }),
    );

    expect(out).toEqual({ kind: "changed" });
    expect((await rowOf(id)).documentId).toBeNull();
  });
});
