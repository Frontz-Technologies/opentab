import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, type SQL } from "drizzle-orm";
import { PgDialect, PgSelectBase } from "drizzle-orm/pg-core";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentAttachments,
  documentLines,
  documentLineTaxes,
  documents,
  files,
  products,
  taxRates,
} from "@opentab/db/schema";
import {
  attachFile,
  createDocument,
  createDocumentLink,
  detachFile,
  DocumentNotFoundError,
  InvalidTransitionError,
  PeriodClosedError,
  type HeaderChanges,
} from "@/lib/books";
import {
  asApp,
  closePeriod,
  createContact,
  createDocument as fixture,
  createOrg,
  editDocument,
} from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;
let contact: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
  contact = await createContact(db, org);
});
afterAll(async () => {
  await teardown();
});

const vat24 = { taxType: "vat" as const, categoryCode: "S", rate: "24" };
const draft = async (pricesIncludeTax = false) =>
  (
    await asApp(db, org, (tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "invoice",
        origin: "manual",
        contactId: contact,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        pricesIncludeTax,
        content: {
          mode: "computed",
          lines: [
            { name: "A", quantity: "1", unitPrice: "100.00", taxes: [vat24] },
          ],
          documentTaxes: [
            { taxType: "stamp_duty", categoryCode: null, amount: "3.00" },
          ],
        },
      }),
    )
  ).id;
const edit = (orgId: string, documentId: string, changes: HeaderChanges) =>
  asApp(db, orgId, (tx) => editDocument(tx, { orgId, documentId, changes }));
const rowOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];

describe("updateDocumentHeader", () => {
  it("changes header fields without touching lines or totals", async () => {
    const id = await draft();
    await edit(org, id, { notes: "Thanks", dueDate: "2026-03-10" });
    expect(await rowOf(id)).toMatchObject({
      notes: "Thanks",
      dueDate: "2026-03-10",
      payableTotal: "127.00",
    });
  });

  it("recomputes lines and totals when prices start to include tax", async () => {
    const id = await draft();
    await edit(org, id, { pricesIncludeTax: true });
    const row = await rowOf(id);
    // 100.00 is now gross: net 80.65, VAT 19.35, plus the 3.00 stamp duty.
    expect(row).toMatchObject({
      pricesIncludeTax: true,
      lineNetTotal: "80.65",
      vatTotal: "19.35",
      payableTotal: "103.00",
    });
  });

  it("refuses a total below what is paid when prices start to include tax", async () => {
    const id = await draft();
    await db
      .update(documents)
      .set({ paidTotal: "120.00", payableTotal: "127.00" })
      .where(eq(documents.id, id));
    await expect(
      edit(org, id, { pricesIncludeTax: true }),
    ).rejects.toMatchObject({
      code: "total_below_committed",
      minimum: "120.00",
    });
    expect((await rowOf(id)).pricesIncludeTax).toBe(false);
  });

  it("refuses a currency change once paid or credited", async () => {
    const paid = await fixture(db, org, "bill", { paidTotal: "10.00" });
    await expect(
      edit(org, paid, { currencyCode: "USD" }),
    ).rejects.toMatchObject({
      code: "currency_locked",
    });
    const credited = await fixture(db, org, "bill");
    const credit = await fixture(db, org, "supplier_credit");
    await asApp(db, org, (tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: credit,
        toDocumentId: credited,
        type: "credits",
        amount: "10.00",
      }),
    );
    await expect(
      edit(org, credited, { currencyCode: "USD" }),
    ).rejects.toMatchObject({
      code: "currency_locked",
    });
    const free = await draft();
    await edit(org, free, { currencyCode: "USD", exchangeRate: "0.92" });
    expect((await rowOf(free)).currencyCode).toBe("USD");
  });

  it("R-13: a new currency needs a new rate", async () => {
    const id = await draft();
    await expect(edit(org, id, { currencyCode: "USD" })).rejects.toMatchObject({
      code: "exchange_rate_required",
    });
    expect((await rowOf(id)).currencyCode).toBe("EUR");
    await edit(org, id, { currencyCode: "USD", exchangeRate: "0.92" });
    expect(await rowOf(id)).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
    });
  });

  it("R-13: the credit note's side is locked too once it is linked", async () => {
    const invoice = await fixture(db, org, "invoice");
    const credit = await fixture(db, org, "credit_note", {
      status: "draft",
      number: null,
    });
    await asApp(db, org, (tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: credit,
        toDocumentId: invoice,
        type: "credits",
        amount: "10.00",
      }),
    );
    await expect(
      edit(org, credit, { currencyCode: "USD", exchangeRate: "0.92" }),
    ).rejects.toMatchObject({ code: "currency_locked" });
  });

  it("R-13: exemption, tax rate, product and unit survive a recompute", async () => {
    const [product] = await db
      .insert(products)
      .values({ orgId: org, name: "P" })
      .returning();
    const [rate] = await db.select().from(taxRates).limit(1);
    const { id } = await asApp(db, org, (tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "invoice",
        origin: "manual",
        contactId: contact,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: {
          mode: "computed",
          lines: [
            {
              name: "Exempt",
              productId: product.id,
              unitCode: "HUR",
              quantity: "2",
              unitPrice: "50.00",
              taxes: [
                {
                  taxType: "vat",
                  categoryCode: "E",
                  rate: "0",
                  exemptionReasonCode: "VATEX-EU-132-1C",
                  exemptionReasonText: "Exempt supply",
                  taxRateId: rate.id,
                },
              ],
            },
          ],
        },
      }),
    );
    await edit(org, id, { pricesIncludeTax: true });
    const [line] = await db
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, id));
    const [tax] = await db
      .select()
      .from(documentLineTaxes)
      .where(eq(documentLineTaxes.documentId, id));
    expect(line).toMatchObject({
      productId: product.id,
      unitCode: "HUR",
      quantity: "2.0000",
    });
    expect(tax).toMatchObject({
      categoryCode: "E",
      exemptionReasonCode: "VATEX-EU-132-1C",
      exemptionReasonText: "Exempt supply",
      taxRateId: rate.id,
    });
  });

  it("never recomputes recorded amounts", async () => {
    const id = await fixture(db, org, "bill", {
      origin: "mailbox",
      amountsMode: "recorded",
    });
    await expect(
      edit(org, id, { pricesIncludeTax: true }),
    ).rejects.toMatchObject({
      code: "recorded_amounts",
    });
    await expect(edit(org, id, { currencyCode: "USD" })).rejects.toMatchObject({
      code: "recorded_amounts",
    });
    await edit(org, id, { notes: "ok" });
    expect((await rowOf(id)).notes).toBe("ok");
  });

  it("R-12: keeps recorded 100.00 + 23.99 VAT whatever the origin and the prices-include-tax change", async () => {
    const { id } = await asApp(db, org, (tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "bill",
        counterpartyName: "Acme",
        origin: "manual",
        number: "S-REC",
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: {
          mode: "recorded",
          lines: [
            {
              name: "Stated",
              quantity: "1",
              unitPrice: "100.00",
              netAmount: "100.00",
              taxes: [{ ...vat24, baseAmount: "100.00", amount: "23.99" }],
            },
          ],
        },
      }),
    );
    await expect(
      edit(org, id, { pricesIncludeTax: true }),
    ).rejects.toMatchObject({ code: "recorded_amounts" });
    expect(await rowOf(id)).toMatchObject({
      amountsMode: "recorded",
      pricesIncludeTax: false,
      lineNetTotal: "100.00",
      vatTotal: "23.99",
      payableTotal: "123.99",
    });
  });

  it("R-12: recomputes a computed document that came from an import", async () => {
    const { id } = await asApp(db, org, (tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "invoice",
        origin: "import",
        contactId: contact,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: {
          mode: "computed",
          lines: [
            { name: "A", quantity: "1", unitPrice: "100.00", taxes: [vat24] },
          ],
        },
      }),
    );
    await edit(org, id, { pricesIncludeTax: true });
    expect(await rowOf(id)).toMatchObject({
      lineNetTotal: "80.65",
      vatTotal: "19.35",
    });
  });

  it("refuses an issued invoice and names what is allowed", async () => {
    const id = await fixture(db, org, "invoice");
    await expect(edit(org, id, { notes: "x" })).rejects.toBeInstanceOf(
      InvalidTransitionError,
    );
  });

  it("refuses moving into or out of a closed period", async () => {
    const o = await createOrg(db);
    await closePeriod(db, o, "2026-01-01", "2026-03-31");
    const out = await fixture(db, o, "bill", { issueDate: "2026-04-01" });
    await expect(
      edit(o, out, { issueDate: "2026-03-31" }),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    // R-5: only a booked or issued record is guarded; a draft is free.
    const draftInside = await fixture(db, o, "invoice", {
      status: "draft",
      number: null,
      issueDate: "2026-02-01",
    });
    await edit(o, draftInside, { notes: "x", issueDate: "2026-02-02" });
    const booked = await fixture(db, o, "bill", { issueDate: "2026-02-01" });
    await expect(edit(o, booked, { notes: "x" })).rejects.toBeInstanceOf(
      PeriodClosedError,
    );
  });

  it("does not see another organisation's document", async () => {
    const id = await draft();
    await expect(edit(other, id, { notes: "x" })).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    expect(
      await db
        .select()
        .from(documentLines)
        .where(eq(documentLines.documentId, id)),
    ).toHaveLength(1);
  });
});

describe("attachFile and detachFile", () => {
  const newFile = async (orgId: string) =>
    (
      await db
        .insert(files)
        .values({
          storedAt: new Date(),
          orgId,
          storageKey: `k-${crypto.randomUUID()}`,
          sha256: crypto.randomUUID().replaceAll("-", "").repeat(2),
          mimeType: "application/pdf",
          size: 1,
          originalName: "r.pdf",
        })
        .returning()
    )[0].id;
  const attach = (orgId: string, documentId: string, fileId: string) =>
    asApp(db, orgId, (tx) =>
      attachFile(tx, { orgId, documentId, fileId, provenance: "manual" }),
    );
  const count = async (documentId: string) =>
    (
      await db
        .select()
        .from(documentAttachments)
        .where(eq(documentAttachments.documentId, documentId))
    ).length;

  it("attaches once, also in a closed period", async () => {
    const o = await createOrg(db);
    const id = await fixture(db, o, "invoice", { issueDate: "2026-02-01" });
    const file = await newFile(o);
    await attach(o, id, file);
    await closePeriod(db, o, "2026-01-01", "2026-03-31");
    await attach(o, id, file);
    expect(await count(id)).toBe(1);
  });

  it("keeps an original file once the document is not a draft, but lets a manual one go", async () => {
    const issued = await fixture(db, org, "invoice");
    const original = await newFile(org);
    const manual = await newFile(org);
    await asApp(db, org, (tx) =>
      attachFile(tx, {
        orgId: org,
        documentId: issued,
        fileId: original,
        provenance: "original",
      }),
    );
    await attach(org, issued, manual);
    const detach = (fileId: string) =>
      asApp(db, org, (tx) =>
        detachFile(tx, { orgId: org, documentId: issued, fileId }),
      );
    await expect(detach(original)).rejects.toMatchObject({
      code: "source_file_locked",
    });
    await detach(manual);
    expect(await count(issued)).toBe(1);
    const draftDoc = await fixture(db, org, "invoice", {
      status: "draft",
      number: null,
    });
    await asApp(db, org, (tx) =>
      attachFile(tx, {
        orgId: org,
        documentId: draftDoc,
        fileId: original,
        provenance: "fetched",
      }),
    );
    await asApp(db, org, (tx) =>
      detachFile(tx, { orgId: org, documentId: draftDoc, fileId: original }),
    );
    expect(await count(draftDoc)).toBe(0);
  });

  it("raises a hand-attached file to original, never back to manual", async () => {
    const withFile = async (
      first: "manual" | "original",
      then: "manual" | "original",
    ) => {
      const id = await fixture(db, org, "invoice");
      const file = await newFile(org);
      for (const provenance of [first, then]) {
        await asApp(db, org, (tx) =>
          attachFile(tx, {
            orgId: org,
            documentId: id,
            fileId: file,
            provenance,
          }),
        );
      }
      return { id, file };
    };
    const a = await withFile("manual", "original");
    await expect(
      asApp(db, org, (tx) =>
        detachFile(tx, { orgId: org, documentId: a.id, fileId: a.file }),
      ),
    ).rejects.toMatchObject({ code: "source_file_locked" });
    const b = await withFile("original", "manual");
    const [row] = await db
      .select()
      .from(documentAttachments)
      .where(eq(documentAttachments.documentId, b.id));
    expect(row.provenance).toBe("original");
  });

  it("detaches only in an open period", async () => {
    const o = await createOrg(db);
    const id = await fixture(db, o, "invoice", { issueDate: "2026-02-01" });
    const file = await newFile(o);
    await attach(o, id, file);
    await closePeriod(db, o, "2026-01-01", "2026-03-31");
    await expect(
      asApp(db, o, (tx) =>
        detachFile(tx, { orgId: o, documentId: id, fileId: file }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);
  });

  it("refuses another organisation's document or file", async () => {
    const id = await fixture(db, org, "invoice");
    const foreign = await newFile(other);
    await expect(attach(other, id, foreign)).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    await expect(attach(org, id, foreign)).rejects.toMatchObject({
      code: "file_gone",
    });
  });
});

describe("U-6: a recompute keeps the line description", () => {
  it("keeps the description of a line when prices include tax changes", async () => {
    const { id } = await asApp(db, org, (tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "invoice",
        origin: "manual",
        contactId: contact,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: {
          mode: "computed",
          lines: [
            {
              name: "Work",
              description: "Two days on site",
              quantity: "1",
              unitPrice: "100.00",
              taxes: [],
            },
          ],
        },
      }),
    );
    await edit(org, id, { pricesIncludeTax: true });
    const [line] = await db
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, id));
    expect(line.description).toBe("Two days on site");
  });
});

describe("U-1: the header takes only known fields", () => {
  it("refuses a status, a paid total and the totals, and a sale number", async () => {
    const id = await draft();
    for (const changes of [
      { status: "issued" },
      { paidTotal: "5.00" },
      { payableTotal: "1.00" },
    ]) {
      await expect(
        edit(org, id, changes as unknown as HeaderChanges),
      ).rejects.toMatchObject({ code: "unknown_field" });
    }
    // A sale's number is a known field that only a purchase document may change.
    await expect(
      edit(org, id, { number: "X-1" } as HeaderChanges),
    ).rejects.toMatchObject({ code: "number_locked" });
    expect(await rowOf(id)).toMatchObject({
      status: "draft",
      paidTotal: "0.00",
    });
  });

  it("refuses an unknown currency, also on the recompute path", async () => {
    const id = await draft();
    await expect(
      edit(org, id, { currencyCode: "QQQ", exchangeRate: "1" }),
    ).rejects.toMatchObject({ code: "unknown_currency" });
    expect((await rowOf(id)).currencyCode).toBe("EUR");
  });
});

describe("U-2: a credit and its targets are locked in one statement", () => {
  it("takes one FOR UPDATE for a recompute of a linked credit", async () => {
    const invoice = await fixture(db, org, "invoice");
    const { id: credit } = await asApp(db, org, (tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "credit_note",
        origin: "manual",
        contactId: contact,
        reason: "return",
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: {
          mode: "computed",
          lines: [
            { name: "Back", quantity: "1", unitPrice: "100.00", taxes: [] },
          ],
        },
      }),
    );
    await asApp(db, org, (tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: credit,
        toDocumentId: invoice,
        type: "credits",
        amount: "100.00",
      }),
    );
    const original = PgSelectBase.prototype.for;
    const locked: unknown[][] = [];
    const dialect = new PgDialect();
    const spy = vi
      .spyOn(PgSelectBase.prototype, "for")
      .mockImplementation(function (
        this: { config: { where: SQL } },
        ...args: Parameters<typeof original>
      ) {
        locked.push(dialect.sqlToQuery(this.config.where).params);
        return original.apply(this as never, args);
      } as never);
    try {
      await edit(org, credit, { pricesIncludeTax: true });
      expect(spy.mock.calls.filter(([m]) => m === "update")).toHaveLength(1);
      // The one statement names the credit and its target.
      expect(locked[0]).toEqual(expect.arrayContaining([credit, invoice]));
    } finally {
      spy.mockRestore();
    }
  });
});
