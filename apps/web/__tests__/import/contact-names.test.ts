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
    skippedDup: number;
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

      expect(same).toMatchObject({ created: 0, skippedDup: 1 });
      expect(other).toMatchObject({ created: 0, failed: 1 });
    },
  );

  it("does not refuse a saved row when a second namesake appears", async () => {
    const orgId = await newOrg();
    await save(orgId, "Echo");
    await importExpenses(expense("echo", "E1"));
    await save(orgId, "ECHO");

    expect(await importExpenses(expense("echo", "E1"))).toMatchObject({
      skippedDup: 1,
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
      ["contactPreviewMatched", "ACME CO"],
      ["errorContactAmbiguous", "delta"],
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

describe("a contacts file", () => {
  it("makes one contact per name, and one more for another tax ID", async () => {
    const orgId = await newOrg();
    await save(orgId, "Acme Co", "client", "123456789");
    file([
      "name,vat",
      "ACME CO,",
      "acme  co,123456789",
      "Acme Co,987654321",
      "Éclair,",
      "ECLAIR,",
    ]);

    const done = await commitImport({
      entityKey: "contacts",
      mapping: { name: "company", vat: "vatNumber" },
    });

    expect(done).toMatchObject({ created: 2, skippedDup: 3 });
    expect(await contactNames(orgId)).toEqual(["Acme Co", "Acme Co", "Éclair"]);
  });
});
