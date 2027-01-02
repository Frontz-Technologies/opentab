import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  documentLinks,
  documents,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { creditedAmount, numberColumns } from "@/lib/books";
import { type OrgWork } from "@/lib/import/sales/run";
import { importSalesFile } from "../helpers/import-sales";
import type { RowResult } from "@/lib/import/core/types";

let teardown: () => Promise<void>;
let db: Awaited<ReturnType<typeof createTestDb>>["db"];

const DEFAULTS = {
  issueDate: "2026-03-01",
  currencyCode: "EUR",
  __exchangeRate: "1.000000",
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "24",
  itemName: "Work",
  total: "124.00",
};

function rows(
  data: Record<string, string>[],
): RowResult<Record<string, unknown>>[] {
  return data.map((d, i) => ({
    kind: "ok" as const,
    rowNumber: i + 2,
    data: { ...DEFAULTS, ...d },
    idempotencyKey: "x",
  }));
}

function fileRows(data: Record<string, string>[]): Record<string, string>[] {
  return data.map((d) => ({ ...DEFAULTS, ...d }));
}

let orgSeq = 0;
async function newOrg(): Promise<string> {
  orgSeq += 1;
  const [org] = await db
    .insert(organisations)
    .values({
      name: `Sales Credit ${orgSeq}`,
      slug: `t-sales-credit-${orgSeq}`,
      timeZone: "Europe/Athens",
      countryCode: "GR",
      defaultCurrency: "EUR",
    })
    .returning();
  return org.id;
}

const work: OrgWork = (fn) => db.transaction((tx) => fn(tx as unknown as Db));

function importFile(
  orgId: string,
  kind: "invoice" | "credit_note",
  data: Record<string, string>[],
) {
  return importSalesFile(work, {
    orgId,
    kind,
    rows: rows(data),
    fileRows: fileRows(data),
    createContacts: true,
    pricesIncludeTax: false,
  });
}

const importInvoice = (orgId: string, data: Record<string, string>[]) =>
  importFile(orgId, "invoice", data);
const importCreditNotes = (orgId: string, data: Record<string, string>[]) =>
  importFile(orgId, "credit_note", data);

/** A credit note row: only a credit note carries a reason. */
const cn = (over: Record<string, string>) => ({ reason: "return", ...over });

const docByNumber = async (org: string, number: string) =>
  (
    await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, org), eq(documents.number, number)))
  )[0];

const linksOf = (fromDocumentId: string) =>
  db
    .select()
    .from(documentLinks)
    .where(eq(documentLinks.fromDocumentId, fromDocumentId));

const docsOf = (org: string) =>
  db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.orgId, org));

const contactsOf = (org: string) =>
  db
    .select({ displayName: contacts.displayName })
    .from(contacts)
    .where(eq(contacts.orgId, org));

const csvLines = (csv: string | null) => (csv ?? "").split("\r\n");

describe("a credit note import links the invoice it names", () => {
  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });

  it("links a credit note within what the invoice can take", async () => {
    const org = await newOrg();
    await importInvoice(org, [
      { invoiceNumber: "INV-1", contactName: "CA Ltd" },
    ]);
    const inv = await docByNumber(org, "INV-1");
    const res = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CN-1",
        contactName: "CA Ltd",
        parentInvoiceNumber: "INV-1",
        unitPrice: "20.00",
        total: "24.80",
      }),
    ]);
    expect(res.created).toBe(1);
    const credit = await docByNumber(org, "CN-1");
    const links = await linksOf(credit.id);
    expect(links).toHaveLength(1);
    expect(links[0].toDocumentId).toBe(inv.id);
    expect(links[0].type).toBe("credits");
    expect(links[0].amount).toBe("24.80");
    expect(await creditedAmount(db, org, inv.id)).toBe("24.80");
  });

  it("caps the link at what is left of the invoice", async () => {
    const org = await newOrg();
    await importInvoice(org, [
      { invoiceNumber: "INV-1", contactName: "CB Ltd" },
    ]);
    const inv = await docByNumber(org, "INV-1");
    const res = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CN-1",
        contactName: "CB Ltd",
        parentInvoiceNumber: "INV-1",
        unitPrice: "150.00",
        taxRate: "0",
        total: "150.00",
      }),
    ]);
    expect(res.created).toBe(1);
    const credit = await docByNumber(org, "CN-1");
    const links = await linksOf(credit.id);
    expect(links[0].amount).toBe("124.00");
    expect(await creditedAmount(db, org, inv.id)).toBe("124.00");
  });

  it("stores the link without an amount once the invoice is fully credited", async () => {
    const org = await newOrg();
    await importInvoice(org, [
      { invoiceNumber: "INV-1", contactName: "CC Ltd" },
    ]);
    const inv = await docByNumber(org, "INV-1");
    const first = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CN-1",
        contactName: "CC Ltd",
        parentInvoiceNumber: "INV-1",
        unitPrice: "150.00",
        taxRate: "0",
        total: "150.00",
      }),
    ]);
    expect(first.created).toBe(1);
    const res = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CN-2",
        contactName: "CC Ltd",
        parentInvoiceNumber: "INV-1",
        unitPrice: "10.00",
        taxRate: "0",
        total: "10.00",
      }),
    ]);
    expect(res.created).toBe(1);
    const second = await docByNumber(org, "CN-2");
    const links = await linksOf(second.id);
    expect(links).toHaveLength(1);
    expect(links[0].amount).toBeNull();
    expect(await creditedAmount(db, org, inv.id)).toBe("124.00");
  });

  it("creates a credit note without a parent number unlinked", async () => {
    const org = await newOrg();
    const res = await importCreditNotes(org, [
      cn({ creditNoteNumber: "CD-1", contactName: "CD Ltd" }),
    ]);
    expect(res.created).toBe(1);
    const credit = await docByNumber(org, "CD-1");
    expect(await linksOf(credit.id)).toHaveLength(0);
  });

  const invoiceIn = async (org: string) => {
    await importInvoice(org, [
      { invoiceNumber: "INV-1", contactName: "CE Ltd" },
    ]);
  };

  interface RefusalCase {
    name: string;
    parent: string;
    row: Record<string, string>;
    docs: number;
    setup: (org: string) => Promise<void>;
  }
  const refusalCases: RefusalCase[] = [
    {
      name: "missing",
      parent: "NOPE-9",
      row: {},
      docs: 0,
      setup: async () => {},
    },
    {
      name: "void",
      parent: "INV-1",
      row: {},
      docs: 1,
      setup: async (org) => {
        await invoiceIn(org);
        const inv = await docByNumber(org, "INV-1");
        await db
          .update(documents)
          .set({ status: "void" })
          .where(eq(documents.id, inv.id));
      },
    },
    {
      name: "an OpenTab draft",
      parent: "INV-1",
      row: {},
      docs: 1,
      setup: async (org) => {
        const [client] = await db
          .insert(contacts)
          .values({
            orgId: org,
            displayName: "CE Ltd",
            type: "client",
            classification: "business",
          })
          .returning();
        await db.insert(documents).values({
          orgId: org,
          kind: "invoice",
          direction: "sale",
          typeCode: "380",
          origin: "manual",
          issuer: "opentab",
          status: "draft",
          ...numberColumns("INV-1"),
          contactId: client.id,
          issueDate: "2026-03-01",
          currencyCode: "EUR",
          exchangeRate: "1",
          amountsMode: "computed",
        });
      },
    },
    {
      name: "another client",
      parent: "INV-1",
      row: { contactName: "CE Other Ltd" },
      docs: 1,
      setup: invoiceIn,
    },
    {
      name: "another currency",
      parent: "INV-1",
      row: { currencyCode: "USD" },
      docs: 1,
      setup: invoiceIn,
    },
    {
      name: "another organisation",
      parent: "INV-1",
      row: {},
      docs: 0,
      setup: async () => {
        const other = await newOrg();
        await invoiceIn(other);
      },
    },
  ];
  it.each(refusalCases)(
    "refuses a credit note naming an invoice that is $name",
    async ({ parent, row, docs, setup }) => {
      const org = await newOrg();
      await setup(org);
      const before = await contactsOf(org);
      const res = await importCreditNotes(org, [
        cn({
          creditNoteNumber: "CE-1",
          contactName: "CE Ltd",
          parentInvoiceNumber: parent,
          ...row,
        }),
      ]);
      expect(res.created).toBe(0);
      expect(res.failed).toBe(1);
      const lines = csvLines(res.errorCsv);
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain("errorCreditInvoice");
      expect(await docsOf(org)).toHaveLength(docs);
      expect(await contactsOf(org)).toHaveLength(before.length);
    },
  );

  it("refuses an unnumbered credit note naming an imported invoice", async () => {
    const org = await newOrg();
    await importInvoice(org, [
      { invoiceNumber: "INV-1", contactName: "CF Ltd" },
    ]);
    const res = await importCreditNotes(org, [
      cn({
        contactName: "CF Ltd",
        parentInvoiceNumber: "INV-1",
        unitPrice: "10.00",
        taxRate: "0",
        total: "10.00",
      }),
    ]);
    expect(res.created).toBe(0);
    expect(res.failed).toBe(1);
    const lines = csvLines(res.errorCsv);
    expect(lines[1]).toContain("errorCreditDraft");
    expect(await docsOf(org)).toHaveLength(1);
  });

  it("links an unnumbered credit note to an invoice issued in OpenTab", async () => {
    const org = await newOrg();
    const [client] = await db
      .insert(contacts)
      .values({
        orgId: org,
        displayName: "CF2 Ltd",
        type: "client",
        classification: "business",
      })
      .returning();
    await db.insert(documents).values({
      orgId: org,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      origin: "manual",
      issuer: "opentab",
      status: "issued",
      ...numberColumns("INV-1"),
      contactId: client.id,
      issueDate: "2026-03-01",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
      taxExclusiveTotal: "50.00",
      vatTotal: "0.00",
      taxInclusiveTotal: "50.00",
      payableTotal: "50.00",
    });
    const res = await importCreditNotes(org, [
      cn({
        contactName: "CF2 Ltd",
        parentInvoiceNumber: "INV-1",
        unitPrice: "10.00",
        taxRate: "0",
        total: "10.00",
      }),
    ]);
    expect(res.created).toBe(1);
    const drafts = await db
      .select()
      .from(documents)
      .where(eq(documents.orgId, org));
    const draft = drafts.find((d) => d.number === null)!;
    expect(draft.status).toBe("draft");
    const links = await linksOf(draft.id);
    expect(links).toHaveLength(1);
    expect(links[0].amount).toBe(draft.payableTotal);
    expect(links[0].amount).toBe("10.00");
  });

  it("finds the invoice by any case of its number", async () => {
    const org = await newOrg();
    await importInvoice(org, [
      { invoiceNumber: "INV-1", contactName: "CG Ltd" },
    ]);
    const inv = await docByNumber(org, "INV-1");
    const res = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CG-1",
        contactName: "CG Ltd",
        parentInvoiceNumber: "inv-1",
        unitPrice: "10.00",
        taxRate: "0",
        total: "10.00",
      }),
    ]);
    expect(res.created).toBe(1);
    const credit = await docByNumber(org, "CG-1");
    const links = await linksOf(credit.id);
    expect(links).toHaveLength(1);
    expect(links[0].toDocumentId).toBe(inv.id);
    expect(links[0].amount).toBe("10.00");
  });

  it("links once when the same file runs twice", async () => {
    const org = await newOrg();
    await importInvoice(org, [
      { invoiceNumber: "INV-1", contactName: "CH Ltd" },
    ]);
    const inv = await docByNumber(org, "INV-1");
    const data = [
      cn({
        creditNoteNumber: "CH-1",
        contactName: "CH Ltd",
        parentInvoiceNumber: "INV-1",
        unitPrice: "10.00",
        taxRate: "0",
        total: "10.00",
      }),
    ];
    const first = await importCreditNotes(org, data);
    expect(first.created).toBe(1);
    const second = await importCreditNotes(org, data);
    expect(second.created).toBe(0);
    expect(second.skipped).toHaveLength(1);
    const credit = await docByNumber(org, "CH-1");
    const links = await linksOf(credit.id);
    expect(links).toHaveLength(1);
    expect(links[0].toDocumentId).toBe(inv.id);
  });

  it("links a stored credit note when a later import names its invoice", async () => {
    const org = await newOrg();
    await importInvoice(org, [
      { invoiceNumber: "INV-1", contactName: "CA2 Ltd" },
    ]);
    const inv = await docByNumber(org, "INV-1");
    const first = await importCreditNotes(org, [
      cn({ creditNoteNumber: "CA2-1", contactName: "CA2 Ltd" }),
    ]);
    expect(first.created).toBe(1);
    const credit = await docByNumber(org, "CA2-1");
    expect(await linksOf(credit.id)).toHaveLength(0);
    const second = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CA2-1",
        contactName: "CA2 Ltd",
        parentInvoiceNumber: "INV-1",
      }),
    ]);
    expect(second.created).toBe(0);
    expect(second.skipped).toHaveLength(1);
    const links = await linksOf(credit.id);
    expect(links).toHaveLength(1);
    expect(links[0].toDocumentId).toBe(inv.id);
    expect(links[0].amount).toBe("124.00");
    expect(await creditedAmount(db, org, inv.id)).toBe("124.00");
    const third = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CA2-1",
        contactName: "CA2 Ltd",
        parentInvoiceNumber: "INV-1",
      }),
    ]);
    expect(third.created).toBe(0);
    expect(third.skipped).toHaveLength(1);
    expect(third.failed).toBe(0);
    const again = await linksOf(credit.id);
    expect(again).toHaveLength(1);
    expect(again[0].toDocumentId).toBe(inv.id);
  });

  it("keeps the link of a stored credit note that names another invoice", async () => {
    const org = await newOrg();
    await importInvoice(org, [
      { invoiceNumber: "INV-1", contactName: "CA3 Ltd" },
      { invoiceNumber: "INV-2", contactName: "CA3 Ltd" },
    ]);
    const inv2 = await docByNumber(org, "INV-2");
    await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CA3-1",
        contactName: "CA3 Ltd",
        parentInvoiceNumber: "INV-2",
      }),
    ]);
    const credit = await docByNumber(org, "CA3-1");
    const res = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CA3-1",
        contactName: "CA3 Ltd",
        parentInvoiceNumber: "INV-1",
      }),
    ]);
    expect(res.created).toBe(0);
    expect(res.skipped).toHaveLength(1);
    const links = await linksOf(credit.id);
    expect(links).toHaveLength(1);
    expect(links[0].toDocumentId).toBe(inv2.id);
  });

  it("refuses a re-import that names a missing invoice and adds no contact", async () => {
    const org = await newOrg();
    await importCreditNotes(org, [
      cn({ creditNoteNumber: "CA4-1", contactName: "CA4 Ltd" }),
    ]);
    const before = await contactsOf(org);
    const res = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CA4-1",
        contactName: "CA4 Ltd",
        parentInvoiceNumber: "NOPE-9",
      }),
    ]);
    expect(res.created).toBe(0);
    expect(res.failed).toBe(1);
    expect(csvLines(res.errorCsv)[1]).toContain("errorCreditInvoice");
    expect(await contactsOf(org)).toHaveLength(before.length);
  });

  it("refuses an invoice number two stored invoices match in lower case", async () => {
    const org = await newOrg();
    await importInvoice(org, [
      { invoiceNumber: "INV-5", contactName: "CA5 Ltd" },
    ]);
    const [client] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.orgId, org), eq(contacts.displayName, "CA5 Ltd")));
    await db.insert(documents).values({
      orgId: org,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      origin: "manual",
      issuer: "opentab",
      status: "issued",
      ...numberColumns("Inv-5"),
      contactId: client.id,
      issueDate: "2026-03-01",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
      taxInclusiveTotal: "124.00",
      payableTotal: "124.00",
    });
    const before = await contactsOf(org);
    const refused = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CA5-1",
        contactName: "CA5 Ltd",
        parentInvoiceNumber: "inv-5",
      }),
    ]);
    expect(refused.created).toBe(0);
    expect(refused.failed).toBe(1);
    expect(csvLines(refused.errorCsv)[1]).toContain("errorCreditInvoice");
    expect(await contactsOf(org)).toHaveLength(before.length);
    const [inv5] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, org), eq(documents.number, "Inv-5")));
    const linked = await importCreditNotes(org, [
      cn({
        creditNoteNumber: "CA5-2",
        contactName: "CA5 Ltd",
        parentInvoiceNumber: "Inv-5",
      }),
    ]);
    expect(linked.created).toBe(1);
    const credit = await docByNumber(org, "CA5-2");
    const links = await linksOf(credit.id);
    expect(links).toHaveLength(1);
    expect(links[0].toDocumentId).toBe(inv5.id);
  });
});
