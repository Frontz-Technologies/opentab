import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  auditEvents,
  contactIdentifiers,
  fiscalPeriods,
  organisations,
  documentFlags,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import {
  createBillFromRecord,
  OrgLockTimeoutError,
  planBillFromRecord,
} from "@/lib/inbox";
import { seedBill } from "../helpers/purchase-view";
import { invoice, type InvoiceSpec } from "../helpers/mydata-sync-fixtures";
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
// Stands in for a sync that holds the turn: `before` runs where a call waits.
const { turn } = vi.hoisted(() => ({
  turn: { before: null as null | ((tx: Db) => Promise<void>) },
}));
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...real,
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      const run = turn.before;
      turn.before = null;
      await run?.(args[0]);
      return real.takeOrgTurn(...args);
    },
  };
});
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
    expect(await rowsAbout("ignore_inbox_item", row.id)).toMatchObject([
      { outcome: "ok", entityId: null },
    ]);
  });

  it("answers not_found on a second click", async () => {
    const row = await waiting();
    await ignore(row.id);

    expect(await ignore(row.id)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await rowsAbout("ignore_inbox_item", row.id)).toContainEqual(
      expect.objectContaining({ outcome: "not_found", entityId: null }),
    );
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
    // A mailed record is planned from the row itself; no reading is asked.
    await db
      .update(inboxItems)
      .set({ source: "mailbox" })
      .where(eq(inboxItems.id, id));
    const plan = await planBillFromRecord(ORG, id, vi.fn());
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

describe("a record without a date", () => {
  it("is drafted on the company's day, not the UTC one", async () => {
    const { id } = await waiting();
    await db
      .update(inboxItems)
      .set({ amount: "124.00", issueDate: null })
      .where(eq(inboxItems.id, id));
    await db
      .update(organisations)
      .set({ timeZone: "Europe/Athens" })
      .where(eq(organisations.id, ORG));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T23:30:00Z"));
    try {
      const plan = await prepareBillOfRow(await rowOf(id));
      expect(plan.bill.document.issueDate).toBe("2027-01-02");
    } finally {
      vi.useRealTimers();
    }
  });
});

const auditOf = (capability: string, targetId: string) =>
  db
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.capability, capability),
        eq(auditEvents.entityId, targetId),
      ),
    );

const rowsAbout = (capability: string, itemId: string) =>
  db
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.capability, capability),
        eq(auditEvents.causeInboxItemId, itemId),
      ),
    );

/** A waiting record of 124.00 from a supplier, with what was read of it. */
async function received(
  over: Partial<typeof inboxItems.$inferInsert> = {},
  spec: InvoiceSpec = {},
) {
  const { id } = await waiting();
  const [row] = await db
    .update(inboxItems)
    .set({
      amount: "124.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      rawPayloadJson: invoice(`400000000${n}`, { date: "2026-03-10", ...spec }),
      counterpartyName: "Fictional Supplier",
      counterpartyTaxId: "094014201",
      ...over,
    })
    .where(eq(inboxItems.id, id))
    .returning();
  return row;
}

const createFrom = (inboxItemId: string) =>
  execute("create_bill_from_record", { inboxItemId }, ctxFor(db));

describe("what an inbox answer leaves stored", () => {
  it("books a record and names the bill and its cause in the audit row", async () => {
    const row = await received({ counterpartyTaxId: "998877665" });

    const out = await createFrom(row.id);

    expect(out).toMatchObject({ ok: true, data: { kind: "created" } });
    const booked = (await rowOf(row.id)).documentId!;
    expect(await auditOf("create_bill_from_record", booked)).toMatchObject([
      { entity: "bill", causeInboxItemId: row.id, causeJob: null },
    ]);
  });

  it("keeps the card it raised for a record with another total than its bill", async () => {
    await seedBill(db as never, ORG, {
      contactVatNumber: "111222333",
      total: "130.00",
      taxAmount: "24.00",
      supplierInvoiceNumber: "CARD-1",
    });
    const row = await received({
      counterpartyTaxId: "111222333",
      documentNumber: "CARD-1",
      documentNumberNormalized: "CARD1",
    });

    const out = await createFrom(row.id);

    expect(out).toMatchObject({
      ok: true,
      data: { kind: "carded", reason: "amount_mismatch" },
    });
    expect(
      await db
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.inboxItemId, row.id)),
    ).toMatchObject([{ status: "open", kind: "amount_mismatch" }]);
    expect(
      await db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.capability, "create_bill_from_record")),
    ).toContainEqual(expect.objectContaining({ entityId: null }));
  });

  it("keeps the reason of a record that waits for a supplier", async () => {
    const row = await received(
      { counterpartyName: null, counterpartyTaxId: null },
      { issuerVat: null, paymentTypes: ["5"] },
    );

    const out = await createFrom(row.id);

    expect(out).toMatchObject({ ok: true, data: { kind: "needs_supplier" } });
    expect((await rowOf(row.id)).buildFailure).toBe("supplier_required");
  });

  it("answers busy and changes nothing when the turn does not come", async () => {
    const row = await received();
    turn.before = async () => {
      throw new OrgLockTimeoutError();
    };

    const out = await ignore(row.id);

    expect(out).toMatchObject({ ok: true, data: { kind: "busy" } });
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("leaves no contact behind a booking the books refuse", async () => {
    await db.insert(fiscalPeriods).values({
      orgId: ORG,
      startsOn: "2025-01-01",
      endsOn: "2025-01-31",
      closedAt: new Date(),
    });
    const row = await received(
      { issueDate: "2025-01-10", counterpartyTaxId: "123456783" },
      { date: "2025-01-10", issuerVat: "123456783" },
    );

    const out = await createFrom(row.id);

    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect(out).not.toMatchObject({ data: { kind: "created" } });
    expect(
      await db
        .select()
        .from(contactIdentifiers)
        .where(eq(contactIdentifiers.value, "123456783")),
    ).toEqual([]);
  });

  it("answers busy to Keep supplier while the turn is taken", async () => {
    const bill = await seedBill(db as never, ORG);
    turn.before = async () => {
      throw new OrgLockTimeoutError();
    };

    const out = await execute(
      "keep_expense_supplier",
      { documentId: bill.id },
      ctxFor(db),
    );

    expect(out).toMatchObject({
      ok: false,
      error: { code: "conflict", issues: [{ message: "busy" }] },
    });
  });

  it("does not ignore a record a sync put a card on while it waited", async () => {
    const row = await received();
    turn.before = async (tx) => {
      await tx.insert(documentFlags).values({
        orgId: ORG,
        kind: "cancelled_in_source",
        inboxItemId: row.id,
      });
    };

    const out = await ignore(row.id);

    expect(out).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("records a card answer in the audit", async () => {
    const { flag } = await openFlag();

    await resolve({ flagId: flag.id, action: "dismiss" });

    expect(
      await rowsAbout("resolve_inbox_flag", flag.inboxItemId!),
    ).toMatchObject([{ entity: "inbox_flag", entityId: flag.id }]);
  });

  it.each([
    ["same_document", "relatedDocumentId"],
    ["different", "documentId"],
  ] as const)("names the bill that stays after %s", async (action, stays) => {
    const older = await seedBill(db as never, ORG, {});
    const newer = await seedBill(db as never, ORG, {});
    const [card] = await db
      .insert(documentFlags)
      .values({
        orgId: ORG,
        kind: "suggested_match",
        documentId: newer.id,
        relatedDocumentId: older.id,
      })
      .returning();

    const out = await resolve({ flagId: card.id, action });

    expect(out).toMatchObject({ ok: true });
    expect(await auditOf("resolve_inbox_flag", card[stays]!)).toMatchObject([
      { entity: "bill" },
    ]);
  });

  it("confirms a bill without VAT and records it in the audit", async () => {
    const bill = await seedBill(db as never, ORG, { taxAmount: "0.00" });

    const out = await execute(
      "confirm_no_vat",
      { documentId: bill.id },
      ctxFor(db),
    );

    expect(out).toMatchObject({ ok: true, data: { kind: "confirmed" } });
    expect(await auditOf("confirm_no_vat", bill.id)).toHaveLength(1);
  });
});

describe("the audit row of a card answer", () => {
  /** A card between a bill and a record of 124.00, one supplier each test. */
  async function card(kind: "amount_mismatch" | "possible_duplicate") {
    const taxId = `70000000${++suppliers}`;
    const bill = await seedBill(db as never, ORG, {
      contactVatNumber: taxId,
    });
    const row = await received({ counterpartyTaxId: taxId });
    const [flag] = await db
      .insert(documentFlags)
      .values({
        orgId: ORG,
        kind,
        documentId: bill.id,
        inboxItemId: row.id,
        detailJson: { reason: "values_differ" },
      })
      .returning();
    return { bill, row, flag };
  }
  let suppliers = 0;
  const shown = {
    expenseTotal: "124.00",
    expenseVat: "24.00",
    recordTotal: "124.00",
    recordVat: "24.00",
  };

  it.each([
    ["amount_mismatch", "keep"],
    ["amount_mismatch", "use_source"],
    ["possible_duplicate", "duplicate"],
  ] as const)("names the card's bill (%s, %s)", async (kind, action) => {
    const { bill, row, flag } = await card(kind);

    await resolve({ flagId: flag.id, action, shown });

    expect(await rowsAbout("resolve_inbox_flag", row.id)).toMatchObject([
      { outcome: "ok", entity: "bill", entityId: bill.id },
    ]);
  });

  it("names the new bill after not_duplicate", async () => {
    const { bill, row, flag } = await card("possible_duplicate");

    await resolve({ flagId: flag.id, action: "not_duplicate" });

    const made = (await rowOf(row.id)).documentId!;
    expect(made).not.toBe(bill.id);
    expect(await rowsAbout("resolve_inbox_flag", row.id)).toMatchObject([
      { entity: "bill", entityId: made },
    ]);
  });

  it("names the card when it was answered before", async () => {
    const { flag } = await openFlag();
    await resolve({ flagId: flag.id, action: "dismiss" });

    await resolve({ flagId: flag.id, action: "dismiss" });

    const rows = await auditOf("resolve_inbox_flag", flag.id);
    expect(rows.map((r) => [r.entity, r.outcome])).toEqual([
      ["inbox_flag", "ok"],
      ["inbox_flag", "invalid_state"],
    ]);
  });

  it("names the card, not its document, when marked as done", async () => {
    const bill = await seedBill(db as never, ORG, {});
    const row = await waiting();
    const [flag] = await db
      .insert(documentFlags)
      .values({
        orgId: ORG,
        kind: "cancelled_in_source",
        documentId: bill.id,
        inboxItemId: row.id,
      })
      .returning();

    await resolve({ flagId: flag.id, action: "dismiss" });

    expect(await rowsAbout("resolve_inbox_flag", row.id)).toMatchObject([
      { entity: "inbox_flag", entityId: flag.id },
    ]);
  });
});
