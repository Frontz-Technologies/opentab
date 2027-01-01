import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { purchasesOf } from "./helpers/purchase-view";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  DOCUMENT_FLAG_KIND,
  documentFlags,
  inboxItems,
  documents,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice } from "./helpers/mydata-sync-fixtures";

// The provider prepares the expense (nothing written); the documents engine
// writes it under the key of the source record, one expense per UID.

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

const { createFlag } = await import("@/lib/inbox/create-flag");
const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { planSourceBill } = await import("@/lib/inbox/source-bill");
const { prepareReceived, payloadAsInvoice } = await import(
  `${base}/received-builder`
);
const { toSourceRecord } = await import(`${base}/mapper`);
const { ingestSourceRecord, resumeSourceRecord, draftKeyFor } =
  await import("@/lib/inbox");
const { createBillFromRecord } = await import("./helpers/inbox-writers");

describe("prepareReceived through the documents engine", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "prepare-received");
  });
  afterAll(async () => teardown());

  async function park(
    mark: string,
    spec: Parameters<typeof invoice>[1] = {},
    uid = "UID-1",
  ): Promise<InboxItem> {
    const doc = { ...invoice(mark, spec), uid };
    await ingestSourceRecord(orgId, toSourceRecord(doc, "received"), {
      manualOnly: true,
    });
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.externalRef, mark));
    return row;
  }
  const parsed = (row: InboxItem) => payloadAsInvoice(row.rawPayloadJson);
  const prepare = (row: InboxItem) => prepareReceived(row, parsed(row));
  /** Settles a parked row like a sync does: booked, linked to the expense of its UID, or flagged. */
  async function book(
    row: InboxItem,
  ): Promise<{ expenseId: string; replayed?: true } | { flagIds: string[] }> {
    const out = await resumeSourceRecord(orgId, row.id, {
      prepare,
    });
    if (!out) throw new Error("row is no longer unmatched");
    if (out.kind === "created") return { expenseId: out.expenseId };
    if (out.kind === "linked" && out.expenseId) {
      return { expenseId: out.expenseId, replayed: true };
    }
    if (out.kind === "flagged") return { flagIds: out.flagIds };
    throw new Error(`unexpected outcome ${out.kind}`);
  }

  it("prepares a trusted plan and writes nothing", async () => {
    const row = await park("500000000000001", {}, "UID-P");
    const before = await purchasesOf(dbHolder.current, orgId);
    const read = await prepareReceived(row, parsed(row));
    const plan = await planSourceBill(row, read!);
    expect(plan.trusted).toBe(true);
    expect(plan.bill.document.content).toMatchObject({
      mode: "recorded",
      lines: [{ netAmount: "100.00" }],
    });
    expect(await purchasesOf(dbHolder.current, orgId)).toHaveLength(
      before.length,
    );
  });

  /** The contact of the bill that booking this record makes. */
  async function bookedContact(row: InboxItem) {
    const out = await book(row);
    if (!("expenseId" in out)) throw new Error("not booked");
    const bills = await purchasesOf(dbHolder.current, orgId);
    return bills.find((b) => b.id === out.expenseId)!.contactId;
  }

  it("a booking the books refuse leaves no contact", async () => {
    const closed = await seedOrg(dbHolder.current, "prepare-closed");
    const doc = invoice("500000000000097", { issuerVat: "833333333" });
    await ingestSourceRecord(closed, toSourceRecord(doc, "received"), {
      manualOnly: true,
    });
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, closed));
    const { closePeriod } = await import("./books/writer-fixtures");
    await closePeriod(dbHolder.current, closed, "2026-01-01", "2026-12-31");
    const out = await resumeSourceRecord(closed, row.id, { prepare });
    expect(out?.kind).toBe("unmatched");
    expect(
      await dbHolder.current
        .select()
        .from(contacts)
        .where(eq(contacts.orgId, closed)),
    ).toEqual([]);
  });

  it("a new supplier is saved with its bare tax ID and the country of the issuer, once", async () => {
    const spec = {
      issuerVat: "811111111",
      issuerCountry: "DE",
      issuerName: "Berlin GmbH",
    };
    const first = await park("500000000000091", spec, "UID-DE-1");
    const second = await park("500000000000092", spec, "UID-DE-2");
    const a = await bookedContact(first);
    expect(await bookedContact(second)).toBe(a);
    const ids = await dbHolder.current
      .select({
        value: contactIdentifiers.value,
        country: contactIdentifiers.countryCode,
        contactId: contactIdentifiers.contactId,
      })
      .from(contactIdentifiers)
      .innerJoin(contacts, eq(contacts.id, contactIdentifiers.contactId))
      .where(eq(contacts.displayName, "Berlin GmbH"));
    expect(ids).toEqual([{ value: "811111111", country: "DE", contactId: a }]);
  });

  it("an issuer abroad is the saved supplier of that country, not a new contact", async () => {
    const { insertContact } = await import("./helpers/contact-tax");
    const saved = await insertContact(
      dbHolder.current,
      {
        orgId,
        displayName: "Saved Munich GmbH",
        type: "supplier",
        countryCode: "DE",
      },
      { vatNumber: "822222222" },
    );
    const before = await dbHolder.current.select().from(contacts);
    const contactId = await bookedContact(
      await park(
        "500000000000096",
        {
          issuerVat: "822222222",
          issuerCountry: "DE",
          issuerName: "Munich GmbH",
        },
        "UID-DE-SAVED",
      ),
    );
    expect(contactId).toBe(saved.id);
    expect(await dbHolder.current.select().from(contacts)).toHaveLength(
      before.length,
    );
  });

  it("issuers with different unreadable tax IDs stay two contacts, the same one twice is one", async () => {
    const issuer = (vat: string, name: string) => ({
      issuerVat: vat,
      issuerCountry: "DE",
      issuerName: name,
    });
    const one = await bookedContact(
      await park("500000000000093", issuer("--", "Dash GmbH"), "UID-U-1"),
    );
    const two = await bookedContact(
      await park("500000000000094", issuer("//", "Slash GmbH"), "UID-U-2"),
    );
    const again = await bookedContact(
      await park("500000000000095", issuer("--", "Dash GmbH"), "UID-U-3"),
    );
    expect(two).not.toBe(one);
    expect(again).toBe(one);
  });

  it("returns no plan for a record that needs a person", async () => {
    const row = await park("500000000000002", {}, "UID-R");
    const plan = await prepareReceived(
      { ...row, reviewReason: "base_differs" },
      parsed(row),
    );
    expect(plan).toBeNull();
  });

  it("books the expense under the key of the record, once per UID", async () => {
    const first = await park("500000000000003", {}, "UID-K");
    const second = await park("500000000000004", {}, "UID-K");
    const a = await book(first);
    const b = await book(second);
    if (!("expenseId" in a) || !("expenseId" in b)) throw new Error("no link");
    expect(b.expenseId).toBe(a.expenseId);
    const [expense] = await dbHolder.current
      .select()
      .from(documents)
      .where(eq(documents.id, a.expenseId));
    expect(expense.importIdempotencyKey).toBe(draftKeyFor(first));
    expect(draftKeyFor(second)).toBe(draftKeyFor(first));
  });

  it("raises the extras flag with the amount unsigned, in the insert", async () => {
    const row = await park(
      "500000000000005",
      { type: "5.1", gross: "999.00" },
      "UID-C",
    );
    const built = await book(row);
    if (!("expenseId" in built)) throw new Error("no link");
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboxItemId, row.id));
    expect(flags).toHaveLength(1);
    const detail = flags[0].detailJson as Record<string, string>;
    expect(detail.documentAmount.startsWith("-")).toBe(false);
  });

  it("does not link a second record of one UID that differs in amount", async () => {
    const first = await park("500000000000006", {}, "UID-D");
    const second = await park(
      "500000000000007",
      { lines: [{ net: "200.00", vat: "48.00" }] },
      "UID-D",
    );
    const a = await book(first);
    const b = await book(second);
    if (!("expenseId" in a)) throw new Error("no link");
    expect("flagIds" in b && b.flagIds).toHaveLength(1);
    const [stored] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, second.id));
    expect(stored.documentId).toBeNull();
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboxItemId, second.id));
    expect(flags).toHaveLength(1);
    expect(flags[0].documentId).toBe(a.expenseId);
  });

  it("raises no flag for a record that is no longer unmatched", async () => {
    const first = await park("500000000000014", {}, "UID-G");
    const second = await park(
      "500000000000015",
      { lines: [{ net: "200.00", vat: "48.00" }] },
      "UID-G",
    );
    await book(first);
    await dbHolder.current
      .update(inboxItems)
      .set({ status: INBOX_ITEM_STATUS.IGNORED })
      .where(eq(inboxItems.id, second.id));
    expect(await resumeSourceRecord(orgId, second.id, { prepare })).toBeNull();
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboxItemId, second.id));
    expect(flags).toHaveLength(0);
  });

  it("keys records with an empty UID by their own MARK", async () => {
    const first = await park("500000000000016", {}, "");
    const second = await park("500000000000017", {}, "");
    expect(draftKeyFor(first)).not.toBe(draftKeyFor(second));
    const a = await book(first);
    const b = await book(second);
    if (!("expenseId" in a) || !("expenseId" in b)) throw new Error("no link");
    expect(b.expenseId).not.toBe(a.expenseId);
    expect(b).not.toHaveProperty("replayed");
  });

  it("flags a second record of one UID in another currency", async () => {
    const first = await park("500000000000018", {}, "UID-CUR");
    const second = await park("500000000000019", {}, "UID-CUR");
    const a = await book(first);
    await dbHolder.current
      .update(inboxItems)
      .set({ currency: "USD" })
      .where(eq(inboxItems.id, second.id));
    const b = await book(second);
    if (!("expenseId" in a)) throw new Error("no link");
    expect("flagIds" in b && b.flagIds).toHaveLength(1);
    const [stored] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, second.id));
    expect(stored.documentId).toBeNull();
  });

  it("books its own expense when a person says a duplicate card on a credit note is no duplicate", async () => {
    const first = await park("500000000000020", { type: "5.1" }, "UID-OWN-A");
    const second = await park("500000000000021", { type: "5.1" }, "UID-OWN-A");
    const a = await book(first);
    if (!("expenseId" in a)) throw new Error("no link");
    const flagId = await createFlag(
      dbHolder.current,
      orgId,
      DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      { type: "expense", id: a.expenseId },
      {
        id: second.id,
        amount: second.amount ?? "0",
        reason: "number_missing",
      },
    );
    const made = await createBillFromRecord(orgId, second.id, {
      closeFlagId: flagId,
      rejectedExpenseId: a.expenseId,
      prepare,
    });
    if (made.kind !== "created") throw new Error(`got ${JSON.stringify(made)}`);
    expect(made.expenseId).not.toBe(a.expenseId);
    const [own] = await dbHolder.current
      .select()
      .from(documents)
      .where(eq(documents.id, made.expenseId));
    expect(own.importIdempotencyKey).toBe(draftKeyFor(second, { own: true }));
  });

  it("links a second record of one UID with the same amount", async () => {
    const first = await park("500000000000008", {}, "UID-S");
    const second = await park("500000000000009", {}, "UID-S");
    const a = await book(first);
    const b = await book(second);
    expect(b).toEqual({ ...a, replayed: true });
  });

  it("counts a VAT of 24.1 and 24.10 as equal", async () => {
    const spec = { lines: [{ net: "100.00", vat: "24.10" }] };
    const first = await park("500000000000041", spec, "UID-V");
    const second = await park("500000000000042", spec, "UID-V");
    const a = await book(first);
    if (!("expenseId" in a)) throw new Error("no link");
    const b = await book(second);
    expect(b).toEqual({ ...a, replayed: true });
  });

  it("raises the extras flag for the insert only, once", async () => {
    const spec = { type: "5.1", gross: "999.00" };
    const first = await park("500000000000010", spec, "UID-AI");
    const second = await park("500000000000011", spec, "UID-AI");
    await book(first);
    const replay = await book(second);
    // The sibling's own amount differs from the credit expense: a person
    // decides (a card), and the extras flag is not raised a second time.
    expect(replay).toHaveProperty("flagIds");
    const flagsOf = async (id: string) =>
      dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.inboxItemId, id));
    expect(await flagsOf(first.id)).toHaveLength(1);
    // The sibling's card is the one mismatch card of its own row.
    expect(
      (await flagsOf(second.id)).filter((f) => f.kind === "amount_mismatch"),
    ).toHaveLength(1);
  });

  it("settles a second MARK of one UID as a link, not a second expense", async () => {
    const prepare = (row: InboxItem) => prepareReceived(row, parsed(row));
    const record = (mark: string) =>
      toSourceRecord({ ...invoice(mark), uid: "UID-2ND" }, "received");
    const first = await ingestSourceRecord(orgId, record("500000000000012"), {
      prepare,
    });
    const second = await ingestSourceRecord(orgId, record("500000000000013"), {
      prepare,
    });
    expect(first.kind).toBe("created");
    expect(second.kind).toBe("linked");
    const rows = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.sourceUid, "UID-2ND"));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === INBOX_ITEM_STATUS.MATCHED)).toBe(
      true,
    );
    expect(new Set(rows.map((r) => r.documentId)).size).toBe(1);
    const booked = await dbHolder.current
      .select()
      .from(documents)
      .where(eq(documents.id, rows[0].documentId!));
    expect(booked).toHaveLength(1);
  });
});
