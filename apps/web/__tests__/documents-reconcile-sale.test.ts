import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { numberColumns } from "@/lib/books";
import { createTestDb } from "@opentab/db/test-utils";
import { contacts, inboxItems, documents } from "@opentab/db/schema";
import { and, eq } from "drizzle-orm";
import {
  saleRow,
  seedCreditNote,
  seedInvoice,
  seedOrg,
  storedRow,
} from "./helpers/documents-fixtures";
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

import {
  identityFromFields,
  identityOfRow,
  reconcileDocument,
} from "@/lib/inbox";
import { loadSaleCandidates } from "@/lib/inbox/sale-candidates";

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const decideRow = (row: Awaited<ReturnType<typeof saleRow>>) =>
  reconcileDocument(dbHolder.current, row.orgId, identityOfRow(row));

const typed = (o: Partial<Parameters<typeof identityFromFields>[0]> = {}) =>
  identityFromFields(
    {
      direction: "sale",
      docType: "invoice",
      partyTaxId: "EL987654321",
      number: "A 0040",
      amount: "124.00",
      bookedVat: "24.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      ...o,
    },
    "GR",
  );

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `sale-reconcile-${++slug}`);
});

describe("reconcileDocument, sales: finding the invoice", () => {
  it("SL-1 links an invoice written A-0040 to a record A 0040, with no client tax ID on either", async () => {
    const i = await seedInvoice(db(), orgId, {
      number: "A-0040",
      counterpartyTaxId: null,
    });
    const row = await saleRow(db(), orgId, { counterpartyTaxId: null });
    expect(await decideRow(row)).toEqual({
      kind: "link",
      target: { type: "invoice", id: i.id },
      via: "number_amount",
    });
  });

  it("SL-2 finds the invoice by its number when the record has no tax ID", async () => {
    const i = await seedInvoice(db(), orgId);
    const row = await saleRow(db(), orgId, { counterpartyTaxId: null });
    expect(await decideRow(row)).toMatchObject({
      kind: "review",
      reason: "values_differ",
      candidates: [{ type: "invoice", id: i.id }],
    });
  });

  it("SL-3 reviews number_missing: same client, invoice without a number, 3 days", async () => {
    const i = await seedInvoice(db(), orgId, {
      number: null,
      status: "draft",
      issueDate: "2026-03-13",
    });
    expect(await decideRow(await saleRow(db(), orgId))).toMatchObject({
      kind: "review",
      reason: "number_missing",
      candidates: [{ type: "invoice", id: i.id }],
    });
  });

  it("SL-4 is new at 8 days", async () => {
    await seedInvoice(db(), orgId, {
      number: null,
      status: "draft",
      issueDate: "2026-03-18",
    });
    expect(await decideRow(await saleRow(db(), orgId))).toEqual({
      kind: "new",
    });
  });

  it("SL-5 never reads another organisation's invoices or credit notes", async () => {
    const other = await seedOrg(db(), `sale-reconcile-other-${slug}`);
    await seedInvoice(db(), other);
    await seedCreditNote(db(), other);
    const row = await saleRow(db(), orgId);
    expect(await decideRow(row)).toEqual({ kind: "new" });
    expect(
      await decideRow(await saleRow(db(), orgId, { kind: "credit_note" })),
    ).toEqual({ kind: "new" });
    expect(
      await loadSaleCandidates(
        dbHolder.current,
        orgId,
        identityOfRow(row),
        "GR",
      ),
    ).toEqual([]);
    expect(
      await db()
        .select()
        .from(documents)
        .where(and(eq(documents.orgId, other), eq(documents.kind, "invoice"))),
    ).toHaveLength(1);
  });

  it("SL-6 finds the invoice among more than 1 000 of the same client", async () => {
    const contact = await db()
      .insert(contacts)
      .values({ orgId, displayName: "Bulk client" })
      .returning();
    await db()
      .insert(documents)
      .values(
        Array.from({ length: 1005 }, (_, n) => ({
          orgId,
          contactId: contact[0].id,
          kind: "invoice" as const,
          direction: "sale" as const,
          typeCode: "380",
          origin: "manual" as const,
          issuer: "opentab" as const,
          status: "issued" as const,
          currencyCode: "EUR",
          exchangeRate: "1",
          amountsMode: "recorded" as const,
          ...numberColumns(`X ${1000 + n}`),
          issueDate: "2026-03-10",
          counterpartyName: "Bulk client",
          counterpartyTaxId: "987654321",
          lineNetTotal: "8.00",
          taxExclusiveTotal: "8.00",
          vatTotal: "2.00",
          taxInclusiveTotal: "10.00",
          payableTotal: "10.00",
        })),
      );
    const last = await seedInvoice(db(), orgId);
    expect(await decideRow(await saleRow(db(), orgId))).toMatchObject({
      kind: "link",
      target: { type: "invoice", id: last.id },
    });
  });

  it("SL-7 skips a cancelled external credit note and reviews a cancelled own one", async () => {
    const external = await seedCreditNote(db(), orgId, {
      status: "void",
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    expect(await decideRow(row)).toEqual({ kind: "new" });
    await db().delete(documents).where(eq(documents.id, external.id));
    const own = await seedCreditNote(db(), orgId, {
      status: "void",
    });
    expect(await decideRow(row)).toMatchObject({
      kind: "review",
      candidates: [{ type: "credit_note", id: own.id }],
    });
  });
});

describe("reconcileDocument, sales: siblings", () => {
  it("SL-8 links a record to the document of its UID sibling, by column", async () => {
    const i = await seedInvoice(db(), orgId);
    const c = await seedCreditNote(db(), orgId, { number: "B 1" });
    await saleRow(db(), orgId, { sourceUid: "UID-A", documentId: i.id });
    await saleRow(db(), orgId, {
      kind: "credit_note",
      sourceUid: "UID-B",
      documentId: c.id,
    });
    const first = await saleRow(db(), orgId, {
      sourceUid: "UID-A",
      documentNumberNormalized: "Z9",
    });
    expect(await decideRow(first)).toEqual({
      kind: "link",
      target: { type: "invoice", id: i.id },
      via: "uid",
    });
    const second = await saleRow(db(), orgId, {
      kind: "credit_note",
      sourceUid: "UID-B",
      documentNumberNormalized: "Z9",
    });
    expect(await decideRow(second)).toEqual({
      kind: "link",
      target: { type: "credit_note", id: c.id },
      via: "uid",
    });
  });

  it("SL-8 never takes a purchase row linked to a bill as a sale sibling", async () => {
    const e = await seedBill(db(), orgId);
    await storedRow(db(), orgId, {
      sourceUid: "UID-P",
      documentId: e.id,
    });
    const row = await saleRow(db(), orgId, {
      sourceUid: "UID-P",
      documentNumberNormalized: "Z9",
    });
    expect(await decideRow(row)).toEqual({ kind: "new" });
  });

  it("SL-8 reviews a record whose UID sibling's invoice was cancelled since", async () => {
    const i = await seedInvoice(db(), orgId, {
      status: "void",
    });
    const c = await seedCreditNote(db(), orgId, {
      number: "B 1",
      status: "void",
    });
    await saleRow(db(), orgId, { sourceUid: "UID-A", documentId: i.id });
    await saleRow(db(), orgId, {
      kind: "credit_note",
      sourceUid: "UID-B",
      documentId: c.id,
    });
    const z = { documentNumberNormalized: "Z9" };
    expect(
      await decideRow(await saleRow(db(), orgId, { sourceUid: "UID-A", ...z })),
    ).toMatchObject({ kind: "review", candidates: [{ id: i.id }] });
    expect(
      await decideRow(
        await saleRow(db(), orgId, {
          kind: "credit_note",
          sourceUid: "UID-B",
          ...z,
        }),
      ),
    ).toMatchObject({ kind: "review", candidates: [{ id: c.id }] });
  });

  it("SL-8 takes another MARK of a cancelled external sale's UID as new", async () => {
    const i = await seedInvoice(db(), orgId, {
      status: "void",
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    await saleRow(db(), orgId, {
      sourceUid: "UID-A",
      externalRef: "400000000000001",
      documentId: i.id,
    });
    const arriving = async (externalRef: string) =>
      decideRow(
        await saleRow(db(), orgId, {
          source: "mydata_received",
          sourceUid: "UID-A",
          externalRef,
          documentNumberNormalized: "Z9",
        }),
      );
    expect(await arriving("400000000000002")).toEqual({ kind: "new" });
    expect(await arriving("400000000000001")).toMatchObject({
      kind: "review",
      reason: "cancelled",
    });
  });

  it("SL-9 gives a purchase no invoice target", async () => {
    const i = await seedInvoice(db(), orgId);
    await saleRow(db(), orgId, { sourceUid: "UID-P", documentId: i.id });
    const purchase = await storedRow(db(), orgId, { sourceUid: "UID-P" });
    expect(await decideRow(purchase)).toEqual({ kind: "new" });
  });
});

describe("reconcileDocument, sales: a typed arrival (order B)", () => {
  it("SL-11 links to the invoice or credit note a record built, and reviews another amount", async () => {
    const i = await seedInvoice(db(), orgId, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    const c = await seedCreditNote(db(), orgId, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    await saleRow(db(), orgId, { documentId: i.id });
    expect(await reconcileDocument(dbHolder.current, orgId, typed())).toEqual({
      kind: "link",
      target: { type: "invoice", id: i.id },
      via: "number_amount",
    });
    expect(
      await reconcileDocument(
        dbHolder.current,
        orgId,
        typed({ docType: "credit_note" }),
      ),
    ).toEqual({
      kind: "link",
      target: { type: "credit_note", id: c.id },
      via: "number_amount",
    });
    expect(
      await reconcileDocument(
        dbHolder.current,
        orgId,
        typed({ amount: "130.00" }),
      ),
    ).toMatchObject({ kind: "review", reason: "values_differ" });
  });

  it("SL-12 links a typed arrival with no date", async () => {
    const i = await seedInvoice(db(), orgId);
    expect(
      await reconcileDocument(
        dbHolder.current,
        orgId,
        typed({ issueDate: null }),
      ),
    ).toMatchObject({
      kind: "link",
      target: { type: "invoice", id: i.id },
    });
  });

  it("SL-13 reads EL 987654321 and 987654321 as one tax ID", async () => {
    const i = await seedInvoice(db(), orgId, {
      counterpartyTaxId: "EL987654321",
    });
    expect(
      await reconcileDocument(
        dbHolder.current,
        orgId,
        typed({ partyTaxId: "987654321" }),
      ),
    ).toMatchObject({
      kind: "link",
      target: { type: "invoice", id: i.id },
    });
  });
});

describe("reconcileDocument, sales: a number with no digits", () => {
  const letters = {
    documentNumber: "ABC",
    documentNumberNormalized: "ABC",
    bareNumber: "ABC",
  };

  it("SL-15 loads and matches one of another client, or older than 7 days", async () => {
    const old = await seedInvoice(db(), orgId, {
      number: "ABC",
      issueDate: "2020-01-01",
    });
    expect(await decideRow(await saleRow(db(), orgId, letters))).toMatchObject({
      kind: "link",
      target: { type: "invoice", id: old.id },
    });
    await db().delete(documents).where(eq(documents.id, old.id));
    const other = await seedInvoice(db(), orgId, {
      number: "ABC",
      counterpartyTaxId: "111111111",
    });
    expect(await decideRow(await saleRow(db(), orgId, letters))).toMatchObject({
      kind: "review",
      reason: "values_differ",
      candidates: [{ type: "invoice", id: other.id }],
    });
  });

  it("SL-15 matches a Greek-letter number and a number of only zeros", async () => {
    const greek = await seedInvoice(db(), orgId, {
      number: "ΑΒΓ",
      counterpartyTaxId: "111111111",
    });
    expect(
      await decideRow(
        await saleRow(db(), orgId, {
          documentNumber: "ΑΒΓ",
          documentNumberNormalized: "ABG",
          bareNumber: "ΑΒΓ",
        }),
      ),
    ).toMatchObject({ kind: "review", candidates: [{ id: greek.id }] });
    await db().delete(documents).where(eq(documents.id, greek.id));
    const zero = await seedInvoice(db(), orgId, {
      number: "A 0",
      counterpartyTaxId: "111111111",
    });
    expect(
      await decideRow(
        await saleRow(db(), orgId, {
          documentNumber: "A 0",
          documentNumberNormalized: "A",
          bareNumber: "A",
        }),
      ),
    ).toMatchObject({ kind: "review", candidates: [{ id: zero.id }] });
  });

  it("SL-15 finds the same client's invoice written with other separators", async () => {
    const i = await seedInvoice(db(), orgId, {
      number: "A B",
      issueDate: "2020-01-01",
    });
    const row = await saleRow(db(), orgId, {
      documentNumber: "A-B",
      documentNumberNormalized: "AB",
      bareNumber: "A-B",
    });
    expect(await decideRow(row)).toMatchObject({
      kind: "link",
      target: { type: "invoice", id: i.id },
    });
  });
});

void inboxItems;
