import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import {
  applyTransition,
  createSale,
  type ContentInput,
  type NewDocument,
  type TaxContent,
} from "@/lib/books";
import { salePdfData } from "@/lib/invoicing/sale-pdf-data";
import { asApp, createOrg } from "./books/writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const vat = (rate: string) => ({
  taxType: "vat" as const,
  categoryCode: "S",
  rate,
});
const one = (
  name = "Work",
  unitPrice = "100.00",
  taxes: TaxContent[] = [vat("24")],
) => ({
  name,
  quantity: "1",
  unitPrice,
  taxes,
});
const content = (...lines: ReturnType<typeof one>[]): ContentInput => ({
  mode: "computed",
  lines,
});

async function client(
  orgId: string,
  name: string,
  taxId: string | null,
  country: string | null,
) {
  const [c] = await db
    .insert(contacts)
    .values({
      orgId,
      displayName: name,
      email: "today@example.com",
      ...(taxId === null && country === null
        ? {}
        : {
            addressLine1: "Hauptstrasse 5",
            city: "Munich",
            postalCode: "80331",
          }),
    })
    .returning();
  if (taxId) {
    await db.insert(contactIdentifiers).values({
      orgId,
      contactId: c.id,
      scheme: "vat",
      value: taxId,
      countryCode: country,
    });
  }
  return c.id;
}

const defaults = new Map<string, string>();
async function defaultClient(orgId: string) {
  if (!defaults.has(orgId)) {
    defaults.set(orgId, await client(orgId, "Default", null, null));
  }
  return defaults.get(orgId)!;
}

async function sale(
  orgId: string,
  over: Partial<NewDocument> & { issue?: boolean } = {},
) {
  const { issue = true, ...doc } = over;
  const contactId = doc.contactId ?? (await defaultClient(orgId));
  const made = await asApp(db, orgId, async (tx) =>
    createSale(tx, {
      document: {
        orgId,
        kind: "invoice",
        origin: "manual",
        contactId,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: content(one()),
        ...doc,
      },
      issue,
    }),
  );
  return made.id;
}

const read = (
  orgId: string,
  id: string,
  kind: "invoice" | "credit_note" = "invoice",
) => asApp(db, orgId, (tx) => salePdfData(tx, orgId, id, kind));

describe("salePdfData: a price of 6 decimals", () => {
  it("is saved on the invoice and printed whole", async () => {
    const line = { ...one("Call", "0.001234"), quantity: "1000" };
    const id = await sale(orgA, { content: content(line) });

    const [saved] = await db
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, id));
    expect(saved.unitPrice).toBe("0.001234");
    expect((await read(orgA, id))?.lines[0]).toMatchObject({
      unitPrice: "0.001234",
      total: "1.23",
    });
  });
});

describe("salePdfData: the frozen party", () => {
  it("an issued invoice prints what it froze, not today's contact", async () => {
    const contactId = await client(orgA, "Müller & Söhne", "DE123456789", "DE");
    const id = await sale(orgA, { contactId });
    await db
      .update(contacts)
      .set({ displayName: "Renamed", email: "new@example.com", city: "Bonn" })
      .where(eq(contacts.id, contactId));
    const data = await read(orgA, id);
    expect(data!.party).toEqual({
      name: "Müller & Söhne",
      email: null,
      taxId: "DE123456789",
      address: "Hauptstrasse 5, Munich 80331, DE",
    });
  });

  it("a draft follows the contact, with its e-mail", async () => {
    const contactId = await client(orgA, "Draft Client", "EL999", "GR");
    const id = await sale(orgA, { contactId, issue: false });
    await db
      .update(contacts)
      .set({ displayName: "Draft Renamed" })
      .where(eq(contacts.id, contactId));
    const data = await read(orgA, id);
    expect(data).toMatchObject({
      state: "draft",
      number: null,
      party: { name: "Draft Renamed", email: "today@example.com" },
    });
  });

  it("the same number in two countries: each document prints its own country", async () => {
    const de = await sale(orgA, {
      contactId: await client(orgA, "A", "123456789", "DE"),
    });
    const gr = await sale(orgA, {
      contactId: await client(orgA, "B", "123456789", "GR"),
    });
    expect((await read(orgA, de))!.party.address).toMatch(/, DE$/);
    expect((await read(orgA, gr))!.party.address).toMatch(/, GR$/);
    expect((await read(orgA, gr))!.party.taxId).toBe("123456789");
  });

  it("a contact with no tax ID and no address: no such rows, no due date", async () => {
    const id = await sale(orgA, { issue: false });
    const data = await read(orgA, id);
    expect(data!.party).toEqual({
      name: "Default",
      email: "today@example.com",
      taxId: null,
      address: null,
    });
    expect(data!.dueDate).toBeNull();
  });
});

describe("salePdfData: the stored figures", () => {
  it("two rates: net 150.00, VAT 30.50, total 180.50, per rate", async () => {
    const id = await sale(orgA, {
      content: content(
        one("A", "100.00", [vat("24")]),
        one("B", "50.00", [vat("13")]),
      ),
    });
    const data = await read(orgA, id);
    expect(data!.totals).toMatchObject({
      subtotal: "150.00",
      tax: "30.50",
      total: "180.50",
      withholding: "0.00",
      payable: "180.50",
    });
    expect(data!.vatRates).toEqual([
      { label: "VAT 13.00%", base: "50.00", amount: "6.50" },
      { label: "VAT 24.00%", base: "100.00", amount: "24.00" },
    ]);
  });

  it("the categories without VAT share the row of their rate", async () => {
    const id = await sale(orgA, {
      content: content(
        one("AE", "100.00", [
          {
            ...vat("0"),
            categoryCode: "AE",
            exemptionReasonCode: "VATEX-EU-AE",
          } as TaxContent,
        ]),
        one("G", "100.00", [
          {
            ...vat("0"),
            categoryCode: "G",
            exemptionReasonCode: "VATEX-EU-G",
          } as TaxContent,
        ]),
        one("E", "100.00", [
          {
            ...vat("0"),
            categoryCode: "E",
            exemptionReasonCode: "VATEX-EU-132-1C",
          } as TaxContent,
        ]),
        one("S", "100.00"),
      ),
    });
    expect((await read(orgA, id))!.vatRates).toEqual([
      { label: "VAT 0.00%", base: "300.00", amount: "0.00" },
      { label: "VAT 24.00%", base: "100.00", amount: "24.00" },
    ]);
  });

  it("a line not subject to VAT names its row in full", async () => {
    const id = await sale(orgA, {
      content: content(
        one("O", "100.00", [
          {
            ...vat("0"),
            rate: null,
            categoryCode: "O",
            exemptionReasonCode: "VATEX-EU-O",
          } as TaxContent,
        ]),
        one("S", "100.00"),
      ),
    });
    expect((await read(orgA, id))!.vatRates).toEqual([
      { label: "Not subject to VAT", base: "100.00", amount: "0.00" },
      { label: "VAT 24.00%", base: "100.00", amount: "24.00" },
    ]);
  });

  it("withholding 20.00 off a total of 124.00 leaves 104.00 payable", async () => {
    const id = await sale(orgA, {
      content: content(
        one("W", "100.00", [
          vat("24"),
          { taxType: "withholding", categoryCode: null, rate: "20" },
        ]),
      ),
    });
    expect((await read(orgA, id))!.totals).toMatchObject({
      total: "124.00",
      withholding: "20.00",
      payable: "104.00",
    });
  });

  it("a foreign currency prints its stored rate; the own currency prints none", async () => {
    const usd = await sale(orgA, { currencyCode: "USD", exchangeRate: "1.08" });
    const eur = await sale(orgA);
    expect((await read(orgA, usd))!.exchangeRate).toBe("1.08");
    expect((await read(orgA, eur))!.exchangeRate).toBeNull();
  });

  it("prices with tax: unit price 124.00, line total 124.00, net 100.00", async () => {
    const id = await sale(orgA, {
      pricesIncludeTax: true,
      content: content(one("Gross", "124.00")),
    });
    const data = await read(orgA, id);
    expect(data).toMatchObject({
      pricesIncludeTax: true,
      totals: { subtotal: "100.00", tax: "24.00", total: "124.00" },
    });
    expect(data!.lines[0]).toMatchObject({
      unitPrice: "124.00",
      total: "124.00",
      tax: "24.00%",
    });
  });

  it("a unit prints as a word and a line with no VAT prints no rate", async () => {
    const id = await sale(orgA, {
      content: content({
        ...one("Work", "10.00", []),
        unitCode: "HUR",
        quantity: "2.5",
      } as ReturnType<typeof one>),
    });
    expect((await read(orgA, id))!.lines[0]).toMatchObject({
      quantity: "2.5000",
      unit: "hour",
      tax: "",
    });
  });

  it("an exempt line prints its text under the item", async () => {
    const id = await sale(orgA, {
      content: content(
        one("Exempt", "10.00", [
          {
            ...vat("0"),
            categoryCode: "E",
            exemptionReasonText: "Article 22",
          } as ReturnType<typeof vat>,
        ]),
      ),
    });
    const line = (await read(orgA, id))!.lines[0];
    expect(line.tax).toBe("0.00%");
    expect(line.taxNote).toBe("Article 22");
  });

  it("a reverse charge prints its reason in words", async () => {
    const id = await sale(orgA, {
      content: content(
        one("AE", "10.00", [
          {
            ...vat("0"),
            categoryCode: "AE",
            exemptionReasonCode: "VATEX-EU-AE",
          } as ReturnType<typeof vat>,
        ]),
      ),
    });
    const line = (await read(orgA, id))!.lines[0];
    expect(line.tax).toBe("0.00%");
    expect(line.taxNote).toBe("Reverse charge");
  });

  it("a reason code and its text join in words", async () => {
    const id = await sale(orgA, {
      content: content(
        one("AE", "10.00", [
          {
            ...vat("0"),
            categoryCode: "AE",
            exemptionReasonCode: "VATEX-EU-AE",
            exemptionReasonText: "Article 44",
          } as ReturnType<typeof vat>,
        ]),
      ),
    });
    const line = (await read(orgA, id))!.lines[0];
    expect(line.taxNote).toBe("Reverse charge, Article 44");
  });

  it("a rateless line prints no rate and its reason", async () => {
    const id = await sale(orgA, {
      content: content(
        one("O", "10.00", [
          {
            ...vat("0"),
            rate: null as unknown as string,
            categoryCode: "O",
            exemptionReasonCode: "VATEX-EU-O",
          } as ReturnType<typeof vat>,
        ]),
      ),
    });
    const line = (await read(orgA, id))!.lines[0];
    expect(line.tax).toBe("Not subject");
    expect(line.taxNote).toBe("Not subject to VAT");
  });

  it("an unknown exemption code of an older document prints as stored", async () => {
    const id = await sale(orgA, {
      content: content(
        one("E", "10.00", [
          {
            ...vat("0"),
            categoryCode: "E",
            exemptionReasonCode: "VATEX-EU-132-1C",
          } as ReturnType<typeof vat>,
        ]),
      ),
    });
    await asApp(db, orgA, (tx) =>
      tx
        .update(documentLineTaxes)
        .set({ exemptionReasonCode: "VATEX-EU-132" })
        .where(eq(documentLineTaxes.documentId, id)),
    );
    expect((await read(orgA, id))!.lines[0].taxNote).toBe("VATEX-EU-132");
  });

  it("a line with VAT has no tax note", async () => {
    const id = await sale(orgA);
    expect((await read(orgA, id))!.lines[0].taxNote).toBeNull();
  });
});

describe("salePdfData: state and kind", () => {
  it("a void invoice says so, with its reason", async () => {
    const id = await sale(orgA);
    await asApp(db, orgA, (tx) =>
      applyTransition(tx, {
        orgId: orgA,
        documentId: id,
        action: "void",
        voidReason: "wrong client",
      }),
    );
    expect(await read(orgA, id)).toMatchObject({
      state: "void",
      voidReason: "wrong client",
    });
  });

  it("a credit note names the invoice it credits", async () => {
    const contactId = await client(orgA, "C", null, null);
    const inv = await sale(orgA, { contactId });
    const [{ number }] = await db
      .select({ number: documents.number })
      .from(documents)
      .where(eq(documents.id, inv));
    const credit = await asApp(db, orgA, (tx) =>
      createSale(tx, {
        document: {
          orgId: orgA,
          kind: "credit_note",
          origin: "manual",
          contactId,
          reason: "return",
          issueDate: "2026-02-11",
          currencyCode: "EUR",
          exchangeRate: "1",
          content: content(one()),
        },
        credits: [{ toDocumentId: inv }],
        issue: true,
      }),
    );
    expect(await read(orgA, credit.id, "credit_note")).toMatchObject({
      creditedNumbers: [number],
      reason: "return",
    });
    expect(await read(orgA, credit.id, "invoice")).toBeNull();
    // The credited invoice names no credit: only a credit note names what it credits.
    expect((await read(orgA, inv))!.creditedNumbers).toEqual([]);
  });

  it("a credit note over two invoices names both, sorted", async () => {
    const contactId = await client(orgA, "C2", null, null);
    const a = await sale(orgA, { contactId });
    const b = await sale(orgA, { contactId });
    const credit = await asApp(db, orgA, (tx) =>
      createSale(tx, {
        document: {
          orgId: orgA,
          kind: "credit_note",
          origin: "manual",
          contactId,
          reason: "return",
          issueDate: "2026-02-11",
          currencyCode: "EUR",
          exchangeRate: "1",
          content: content(one()),
        },
        credits: [
          { toDocumentId: b, amount: "49.60" },
          { toDocumentId: a, amount: "74.40" },
        ],
        issue: true,
      }),
    );
    const numbers = (await read(orgA, credit.id, "credit_note"))!
      .creditedNumbers;
    expect(numbers).toHaveLength(2);
    expect(numbers).toEqual([...numbers].sort());
  });

  it("an external invoice imported from a file has a PDF", async () => {
    const id = await sale(orgA);
    await db
      .update(documents)
      .set({ issuer: "external", origin: "import", seriesId: null })
      .where(eq(documents.id, id));
    const [{ number }] = await db
      .select({ number: documents.number })
      .from(documents)
      .where(eq(documents.id, id));
    expect(await read(orgA, id)).toMatchObject({ state: "issued", number });
  });

  it("an external invoice from an integration has no PDF", async () => {
    const id = await sale(orgA);
    await db
      .update(documents)
      .set({
        issuer: "external",
        origin: "integration",
        integration: "mydata",
        seriesId: null,
      })
      .where(eq(documents.id, id));
    expect(await read(orgA, id)).toBeNull();
  });

  it("an invoice issued elsewhere and a deleted one have no PDF", async () => {
    const external = await sale(orgA, { issuer: "external", issue: false });
    const deleted = await sale(orgA, { issue: false });
    await db
      .update(documents)
      .set({ deletedAt: new Date() })
      .where(eq(documents.id, deleted));
    expect(await read(orgA, external)).toBeNull();
    expect(await read(orgA, deleted)).toBeNull();
  });
});

describe("salePdfData: another organisation", () => {
  it("organisation B gets nothing for A's id, as opentab_app", async () => {
    const id = await sale(orgA);
    expect(await read(orgA, id)).not.toBeNull();
    expect(await read(orgB, id)).toBeNull();
    expect(
      await asApp(db, orgA, (tx) => salePdfData(tx, orgB, id, "invoice")),
    ).toBeNull();
  });
});
