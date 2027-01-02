import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { and, eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  documents,
  organisations,
} from "@opentab/db/schema";

const { dbHolder, getSessionMock, fakeFileBuffer } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  fakeFileBuffer: { current: Buffer.from("") },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFile: async () => fakeFileBuffer.current,
  deleteStoredFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));

import { previewContacts } from "@/app/(app)/import/[entity]/actions";
import { commitImport, signIn } from "../helpers/import-run";

let teardown: () => Promise<void>;
let seq = 0;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

async function newOrg() {
  const [org] = await dbHolder.current
    .insert(organisations)
    .values(testOrg({ name: "N", slug: `names-${++seq}`, countryCode: "GR" }))
    .returning();
  await signIn(dbHolder.current, getSessionMock, org.id);
  return org.id;
}

async function save(
  orgId: string,
  displayName: string,
  type: "client" | "supplier" = "supplier",
  taxId?: string,
) {
  const [row] = await dbHolder.current
    .insert(contacts)
    .values({ orgId, type, classification: "business", displayName })
    .returning();
  if (taxId) {
    await dbHolder.current.insert(contactIdentifiers).values({
      orgId,
      contactId: row.id,
      scheme: "vat",
      value: taxId,
      countryCode: "GR",
    });
  }
  return row.id;
}

const EXPENSE_COLUMNS = "name,vat,number,date,total,paid";
const EXPENSE_MAPPING = {
  name: "supplierName",
  vat: "supplierVat",
  number: "supplierInvoiceNumber",
  date: "expenseDate",
  total: "total",
  paid: "paymentDate",
};
const expense = (name: string, number: string, vat = "") =>
  `${name},${vat},${number},2026-03-10,10.00,2026-03-10`;

function file(lines: string[]) {
  fakeFileBuffer.current = Buffer.from(lines.join("\n"));
}

async function importExpenses(...rows: string[]) {
  file([EXPENSE_COLUMNS, ...rows]);
  return (await commitImport({
    entityKey: "expenses",
    mapping: EXPENSE_MAPPING,
    numberFormat: "us",
  })) as {
    created: number;
    skipped: { row: number }[];
    failed: number;
    refused: { messages: { key: string; values?: object }[] }[];
  };
}

async function preview(
  entityKey: string,
  mapping: Record<string, string>,
  lines: string[],
) {
  file(lines);
  const result = await previewContacts({
    entityKey,
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping,
    skippedByUser: [],
    createContacts: true,
    pricesIncludeTax: false,
    numberFormat: "us",
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.data.lines;
}

/** The contact each bill is linked to, by bill number. */
async function linked(orgId: string) {
  const rows = await dbHolder.current
    .select({ number: documents.number, contactId: documents.contactId })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.kind, "bill")));
  return Object.fromEntries(rows.map((r) => [r.number, r.contactId]));
}

const contactNames = async (orgId: string) =>
  (
    await dbHolder.current
      .select({ name: contacts.displayName })
      .from(contacts)
      .where(eq(contacts.orgId, orgId))
  )
    .map((c) => c.name)
    .sort();

describe("the supplier of an imported expense", () => {
  it("is the saved one whatever the spelling, and no contact is made", async () => {
    const orgId = await newOrg();
    const acme = await save(orgId, "Acme Co");
    await save(orgId, "Beta Ltd");

    await importExpenses(
      expense("ACME  CO", "A1"),
      expense("Beta", "B1"),
      expense("Nobody", "N1"),
    );

    expect(await linked(orgId)).toEqual({ A1: acme, B1: null, N1: null });
    expect(await contactNames(orgId)).toEqual(["Acme Co", "Beta Ltd"]);
  });

  it("is the same spelling among several, else the row is refused", async () => {
    const orgId = await newOrg();
    await save(orgId, "Delta", "supplier");
    const upper = await save(orgId, "DELTA", "supplier");

    const done = await importExpenses(
      expense("DELTA", "D1"),
      expense("delta", "D2"),
    );

    expect(await linked(orgId)).toEqual({ D1: upper });
    expect(done).toMatchObject({ created: 1, failed: 1 });
    expect(done.refused[0].messages[0]).toEqual({
      key: "errorContactAmbiguous",
      values: { name: "delta", contacts: "Delta, DELTA" },
    });
  });

  it("never takes the oldest of two suppliers with one tax ID", async () => {
    const orgId = await newOrg();
    await save(orgId, "North", "supplier", "123456789");
    await save(orgId, "South", "supplier", "123456789");

    const done = await importExpenses(expense("East", "E1", "123456789"));

    expect(done).toMatchObject({ created: 0, failed: 1 });
    expect(done.refused[0].messages[0].values).toMatchObject({
      contacts: "North, South",
    });
  });

  it("is not a client, and not a namesake with another tax ID", async () => {
    const orgId = await newOrg();
    await save(orgId, "Client Only", "client");
    await save(orgId, "Other Number", "supplier", "123456789");

    await importExpenses(
      expense("Client Only", "C1"),
      expense("Other Number", "O1", "987654321"),
    );

    expect(await linked(orgId)).toEqual({ C1: null, O1: null });
  });

  it.each([
    ["without a tax ID", ""],
    ["with a tax ID the contact lacks", "DE811111111"],
  ])(
    "adds nothing when a bill %s is imported again after its supplier is saved",
    async (_name, vat) => {
      const orgId = await newOrg();
      await importExpenses(expense("Gamma", "G1", vat));
      await save(orgId, "GAMMA");

      const same = await importExpenses(expense("Gamma", "G1", vat));
      // An accent gives the row a new import key: the bill is still the same.
      const other = await importExpenses(expense("Gámma", "G1", vat));

      expect(same).toMatchObject({ created: 0, skipped: [{ row: 2 }] });
      expect(other).toMatchObject({ created: 0, failed: 1 });
    },
  );

  it("does not refuse a saved row when a second namesake appears", async () => {
    const orgId = await newOrg();
    await save(orgId, "Echo");
    await importExpenses(expense("echo", "E1"));
    await save(orgId, "ECHO");

    expect(await importExpenses(expense("echo", "E1"))).toMatchObject({
      skipped: [{ row: 2 }],
      failed: 0,
    });
  });
});

describe("the preview of an import", () => {
  it("says for expenses what the import then does", async () => {
    const orgId = await newOrg();
    await save(orgId, "Acme Co");
    await save(orgId, "Delta");
    await save(orgId, "DELTA");
    await save(orgId, "Other Number", "supplier", "123456789");
    const otherOrg = await newOrg();
    await save(otherOrg, "Zeta");
    await signIn(dbHolder.current, getSessionMock, orgId);
    const rows = [
      expense("ACME CO", "A1"),
      expense("delta", "D1"),
      expense("Other Number", "O1", "987654321"),
      expense("zeta", "Z1"),
    ];

    const lines = await preview("expenses", EXPENSE_MAPPING, [
      EXPENSE_COLUMNS,
      ...rows,
    ]);
    const done = await importExpenses(...rows);

    expect(lines.map((l) => [l.key, l.values?.name])).toEqual([
      // What will not be imported comes first.
      ["contactPreviewAmbiguous", "delta"],
      ["contactPreviewMatched", "ACME CO"],
      ["contactPreviewOtherTaxId", "Other Number"],
    ]);
    expect(done).toMatchObject({ created: 3, failed: 1 });
    const links = await linked(orgId);
    expect([links.A1 !== null, links.O1, links.Z1]).toEqual([true, null, null]);
  });

  it("says for invoices which spellings become one contact", async () => {
    const orgId = await newOrg();
    await save(orgId, "Acme Co", "client");
    const mapping = {
      date: "issueDate",
      customer: "contactName",
      total: "total",
      item: "itemName",
      quantity: "quantity",
      price: "unitPrice",
      rate: "taxRate",
      number: "invoiceNumber",
    };
    const row = (name: string, n: number) =>
      `2026-04-0${n},${name},10,Work,1,10,0,INV-${n}`;
    const lines = [
      "date,customer,total,item,quantity,price,rate,number",
      row("ACME CO", 1),
      row("Newco", 2),
      row("NEWCO", 3),
    ];

    const shown = await preview("invoices", mapping, lines);
    file(lines);
    const done = await commitImport({ entityKey: "invoices", mapping });

    expect(shown).toEqual([
      {
        key: "contactPreviewMatched",
        values: { name: "ACME CO", contact: "Acme Co" },
      },
      {
        key: "contactPreviewNew",
        values: { name: "NEWCO", contact: "Newco" },
      },
    ]);
    expect(done).toMatchObject({ created: 3, failed: 0 });
    expect(await contactNames(orgId)).toEqual(["Acme Co", "Newco"]);
  });
});

const SALE_MAPPING = {
  date: "issueDate",
  customer: "contactName",
  total: "total",
  item: "itemName",
  quantity: "quantity",
  price: "unitPrice",
  rate: "taxRate",
  number: "invoiceNumber",
  vat: "contactVatNumber",
};
const SALE_COLUMNS = "date,customer,total,item,quantity,price,rate,number,vat";
const sale = (name: string, n: string, vat = "", total = "10") =>
  `2026-04-01,${name},${total},Work,1,10,0,${n},${vat}`;

const saleLines = (...rows: string[]) =>
  preview("invoices", SALE_MAPPING, [SALE_COLUMNS, ...rows]);

const expenseLines = (...rows: string[]) =>
  preview("expenses", EXPENSE_MAPPING, [EXPENSE_COLUMNS, ...rows]);

describe("one name with several tax IDs in the file", () => {
  it("stays text only in every batch, and the preview says why", async () => {
    const orgId = await newOrg();
    await save(orgId, "Acme");
    // The second tax ID is past the first batch of 50 bills.
    const rows = [
      expense("Acme", "S0", "123456789"),
      ...Array.from({ length: 50 }, (_, i) => expense("Nobody", `F${i}`)),
      expense("Acme", "S1", "987654321"),
    ];

    const lines = await expenseLines(...rows);
    await importExpenses(...rows);

    const links = await linked(orgId);
    expect([links.S0, links.S1]).toEqual([null, null]);
    expect(lines).toEqual([
      { key: "contactPreviewNotLinked", values: { name: "Acme" } },
    ]);
  });
});

describe("a bill of a supplier abroad", () => {
  it("is not saved twice, and another supplier's still comes in", async () => {
    const orgId = await newOrg();
    const gamma = await save(orgId, "Gamma");
    await dbHolder.current
      .update(contacts)
      .set({ countryCode: "DE" })
      .where(eq(contacts.id, gamma));

    await importExpenses(expense("Gamma", "G1", "811111111"));
    const again = await importExpenses(expense("Gámma", "G1", "811111111"));
    const other = await importExpenses(expense("Gamma", "G1", "822222222"));

    expect(again.refused[0].messages[0].key).toBe("errorBillThere");
    expect(other).toMatchObject({ created: 1, failed: 0 });
  });

  it("is told apart from a namesake's with the same number and total", async () => {
    await newOrg();
    const done = await importExpenses(
      expense("Acme", "", "123456789"),
      expense("Acme", "", "987654321"),
    );

    expect(done).toMatchObject({ created: 2, skipped: [], failed: 0 });
  });

  it("is one bill without a number, however its tax ID is written", async () => {
    await newOrg();
    await importExpenses(expense("Acme", "", "123456789"));

    const again = await importExpenses(expense("Acme", "", "EL123456789"));

    expect(again).toMatchObject({ created: 0, skipped: [{ row: 2 }] });
  });
});

describe("the preview", () => {
  it("says nothing of rows imported before", async () => {
    const orgId = await newOrg();
    await save(orgId, "ACME", "client");
    const bill = expense("Gamma", "G1");
    // Known by its import key only, having no number.
    const unnumbered = sale("acme", "");
    await importExpenses(bill);
    file([SALE_COLUMNS, unnumbered, sale("acme", "INV-1")]);
    await commitImport({ entityKey: "invoices", mapping: SALE_MAPPING });
    await save(orgId, "GAMMA");

    expect(await expenseLines(bill)).toEqual([]);
    expect(await saleLines(unnumbered)).toEqual([]);
    // As if INV-1 was written in the app: its number alone finds it.
    await dbHolder.current
      .update(documents)
      .set({ importIdempotencyKey: null })
      .where(and(eq(documents.orgId, orgId), eq(documents.number, "INV-1")));
    expect(await saleLines(sale("acme", "INV-1"))).toEqual([]);
  });

  it("puts what will not be imported first, and counts all of it", async () => {
    const orgId = await newOrg();
    for (let i = 0; i < 50; i++) await save(orgId, `Supplier ${i}`);
    await save(orgId, "Twin");
    await save(orgId, "TWIN");

    file([
      EXPENSE_COLUMNS,
      ...Array.from({ length: 50 }, (_, i) =>
        expense(`SUPPLIER ${i}`, `M${i}`),
      ),
      expense("twin", "X1"),
    ]);
    const result = await previewContacts({
      entityKey: "expenses",
      importId: "tmp_00000000-0000-4000-8000-000000000000",
      mapping: EXPENSE_MAPPING,
      skippedByUser: [],
      createContacts: true,
      pricesIncludeTax: false,
      numberFormat: "us",
    });

    if (!result.ok) throw new Error(result.error.code);
    expect(result.data.total).toBe(51);
    expect(result.data.lines).toHaveLength(50);
    expect(result.data.lines[0].key).toBe("contactPreviewAmbiguous");
  });

  it("says nothing of a document that is refused before its contact", async () => {
    const orgId = await newOrg();
    await save(orgId, "ACME", "client");

    expect(await saleLines(sale("acme", "N1", "", "99"))).toEqual([]);
  });

  it("warns of a customer whose tax IDs in the file differ", async () => {
    await newOrg();

    const lines = await saleLines(
      sale("Tau", "A1", "123456789"),
      sale("Tau", "A2", "987654321"),
    );

    expect(lines).toEqual([
      {
        key: "contactPreviewTaxIdsInFile",
        values: { name: "Tau", contacts: "" },
      },
    ]);
  });

  it("names an expense without a supplier name by its tax ID", async () => {
    const orgId = await newOrg();
    await save(orgId, "Nameless Ltd", "supplier", "123456789");

    expect(await expenseLines(expense("", "Q1", "123456789"))).toEqual([
      {
        key: "contactPreviewMatched",
        values: { name: "123456789", contact: "Nameless Ltd" },
      },
    ]);
  });
});

describe("an unreadable supplier tax ID", () => {
  it("suggests nobody, whatever the name", async () => {
    const orgId = await newOrg();
    await save(orgId, "Acme Co");
    const row = expense("ACME CO", "U1", "123*456");

    expect(await expenseLines(row)).toEqual([]);
    await importExpenses(row);
    expect(await linked(orgId)).toEqual({ U1: null });
  });
});

describe("a contacts file", () => {
  it("saves every row that shares a name", async () => {
    const orgId = await newOrg();
    await save(orgId, "Acme", "supplier");
    file([
      "name,email,type",
      "John Smith,a@x.test,client",
      "John Smith,b@x.test,client",
      "Acme,c@x.test,client",
    ]);

    const done = await commitImport({
      entityKey: "contacts",
      mapping: { name: "company", email: "email", type: "type" },
    });

    expect(done).toMatchObject({ created: 3, skipped: [] });
    expect(await contactNames(orgId)).toEqual([
      "Acme",
      "Acme",
      "John Smith",
      "John Smith",
    ]);
  });
});
