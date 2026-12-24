import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { and, eq } from "drizzle-orm";
import {
  organisations,
  contacts,
  invoices,
  invoiceItems,
  expenses,
} from "@opentab/db/schema";

// One name rule for the contacts of invoice, credit note and expense imports.

const { dbHolder, getSessionMock, fakeFileBuffer, tCalls } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  fakeFileBuffer: { current: Buffer.from("") },
  tCalls: [] as [string, Record<string, string> | undefined][],
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string, values?: never) => {
    tCalls.push([key, values]);
    return key;
  },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivityInTx: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));

import { commitImport } from "../../app/(app)/import/[entity]/actions";

type Row = Record<string, string>;

async function commit(entityKey: string, rows: Row[], auto = true) {
  const headers = Object.keys(rows[0]);
  fakeFileBuffer.current = Buffer.from(
    [
      headers.join(","),
      ...rows.map((r) => headers.map((h) => r[h]).join(",")),
    ].join("\n"),
  );
  tCalls.length = 0;
  return commitImport({
    entityKey,
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping: Object.fromEntries(headers.map((h) => [h, h])),
    skippedByUser: [],
    autoCreateToggles: { contact: auto },
  });
}

let seq = 0;
const invoice = (contactName: string, extra: Row = {}): Row => ({
  invoiceNumber: `RC-${++seq}`,
  issueDate: "2026-04-25",
  contactName,
  total: "124.00",
  itemName: "Hours",
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "24",
  ...extra,
});
const expense = (supplierName: string, extra: Row = {}): Row => ({
  expenseDate: "2026-04-25",
  total: "10.00",
  supplierName,
  supplierVat: "",
  supplierInvoiceNumber: `EX-${++seq}`,
  ...extra,
});

describe("contact names in imports", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  const db = () => dbHolder.current;
  const named = (name: string) =>
    db()
      .select()
      .from(contacts)
      .where(and(eq(contacts.orgId, orgId), eq(contacts.displayName, name)));
  const countOf = async () =>
    (await db().select().from(contacts).where(eq(contacts.orgId, orgId)))
      .length;
  const saved = async (values: Partial<typeof contacts.$inferInsert>) => {
    const [row] = await db()
      .insert(contacts)
      .values({ orgId, displayName: "x", ...values })
      .returning();
    return row;
  };
  const invoiceOf = async (number: string) =>
    (
      await db()
        .select()
        .from(invoices)
        .where(eq(invoices.invoiceNumber, number))
    )[0];

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org, other] = await ctx.db
      .insert(organisations)
      .values([
        { name: "Test", slug: "t-contact-names", countryCode: "GR" },
        { name: "Other", slug: "t-contact-names-2", countryCode: "GR" },
      ])
      .returning();
    orgId = org.id;
    otherOrgId = other.id;
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
  });
  afterAll(async () => teardown());

  it("AC-1: two spellings in one file are one new contact", async () => {
    const rows = [invoice("Fresh Co"), invoice(" FRESH   co")];
    const result = await commit("invoices", rows);
    expect(result).toMatchObject({ created: 2, failed: 0 });
    expect(await countOf()).toBe(1);
    const [a, b] = await Promise.all(
      rows.map((r) => invoiceOf(r.invoiceNumber)),
    );
    expect(a.contactId).toBe(b.contactId);
    expect((await named("Fresh Co")).length).toBe(1);
  });

  it("AC-1: a spelling of a saved contact uses it; Acme and Acme Ltd stay two", async () => {
    const acme = await saved({ displayName: "Acme" });
    const before = await countOf();
    const rows = [invoice("ACME"), invoice("Acme Ltd")];
    await commit("invoices", rows);
    expect((await invoiceOf(rows[0].invoiceNumber)).contactId).toBe(acme.id);
    expect(await countOf()).toBe(before + 1);
    expect((await named("Acme Ltd")).length).toBe(1);
  });

  it("AC-2: several matches: the same spelling wins, else the row is refused with their names", async () => {
    const first = await saved({ displayName: "Dup Co" });
    await saved({ displayName: "DUP CO" });
    const same = invoice("Dup Co");
    const other = invoice("dup co");
    const result = await commit("invoices", [same, other]);
    expect((await invoiceOf(same.invoiceNumber)).contactId).toBe(first.id);
    expect(await invoiceOf(other.invoiceNumber)).toBeUndefined();
    expect(result).toMatchObject({ created: 1, failed: 1 });
    expect(tCalls).toContainEqual([
      "errorContactAmbiguous",
      { name: "dup co", contacts: '"Dup Co", "DUP CO"' },
    ]);
  });

  it("AC-2: the tax ID decides before the spelling", async () => {
    await saved({ displayName: "Tax Co", vatNumber: "121314151" });
    const second = await saved({
      displayName: "TAX CO",
      vatNumber: "222324252",
    });
    const row = invoice("Tax Co", { contactVatNumber: "EL222324252" });
    await commit("invoices", [row]);
    expect((await invoiceOf(row.invoiceNumber)).contactId).toBe(second.id);
  });

  it("a saved contact with another tax ID refuses the row", async () => {
    await saved({ displayName: "Vat Co", vatNumber: "123456789" });
    const row = invoice("Vat Co", { contactVatNumber: "987654321" });
    const result = await commit("invoices", [row]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect(await invoiceOf(row.invoiceNumber)).toBeUndefined();
    expect(tCalls).toContainEqual([
      "errorContactTaxIdDiffers",
      { name: "Vat Co", contact: "Vat Co" },
    ]);
  });

  it("N-10: the tax ID finds the contact whatever its name", async () => {
    const acme = await saved({
      displayName: "Acme Ltd",
      vatNumber: "010101010",
    });
    const before = await countOf();
    const row = invoice("Acme Limited", { contactVatNumber: "EL010101010" });
    await commit("invoices", [row]);
    expect((await invoiceOf(row.invoiceNumber)).contactId).toBe(acme.id);
    expect(await countOf()).toBe(before);
  });

  it("N-10: with no contact of that tax ID the name decides", async () => {
    const plain = await saved({ displayName: "Plain Name" });
    const row = invoice("PLAIN NAME", { contactVatNumber: "020202020" });
    await commit("invoices", [row]);
    expect((await invoiceOf(row.invoiceNumber)).contactId).toBe(plain.id);
  });

  it("N-10: several contacts with one tax ID: the one with the same name key, else the row is refused", async () => {
    await saved({ displayName: "Shared One", vatNumber: "030303030" });
    const two = await saved({
      displayName: "Shared Two",
      vatNumber: "030303030",
    });
    const hit = invoice("SHARED TWO", { contactVatNumber: "030303030" });
    const miss = invoice("Shared Other", { contactVatNumber: "030303030" });
    const result = await commit("invoices", [hit, miss]);
    expect((await invoiceOf(hit.invoiceNumber)).contactId).toBe(two.id);
    expect(result).toMatchObject({ created: 1, failed: 1 });
  });

  it("N-10: new contacts in a file: one per tax ID, the first spelling wins", async () => {
    const rows = [
      invoice("Fresh Ltd", { contactVatNumber: "040404040" }),
      invoice("Fresh Limited", { contactVatNumber: "EL040404040" }),
      invoice("FRESH LTD", { contactVatNumber: "" }),
      invoice("Twin Co", { contactVatNumber: "323334353" }),
      invoice("TWIN CO", { contactVatNumber: "424344454" }),
    ];
    const before = await countOf();
    const result = await commit("invoices", rows);
    expect(result).toMatchObject({ created: 5, failed: 0 });
    expect(await countOf()).toBe(before + 3);
    expect(await named("Fresh Ltd")).toHaveLength(1);
    expect(await named("Fresh Limited")).toHaveLength(0);
    const again = await commit("invoices", rows);
    expect(again).toMatchObject({ created: 0, failed: 0 });
    expect(await countOf()).toBe(before + 3);
  });

  it("a contact an earlier import made is found after it was renamed", async () => {
    await commit("invoices", [invoice("Moved Co")]);
    const [made] = await named("Moved Co");
    await db()
      .update(contacts)
      .set({ displayName: "Moved Renamed" })
      .where(eq(contacts.id, made.id));
    const row = invoice("Moved Co");
    await commit("invoices", [row]);
    expect((await invoiceOf(row.invoiceNumber)).contactId).toBe(made.id);
    expect(await named("Moved Co")).toHaveLength(0);
  });

  it("never matches a contact of another organisation", async () => {
    const [foreign] = await db()
      .insert(contacts)
      .values({ orgId: otherOrgId, displayName: "Foreign Co" })
      .returning();
    const row = invoice("Foreign Co");
    await commit("invoices", [row]);
    const header = await invoiceOf(row.invoiceNumber);
    expect(header.contactId).not.toBe(foreign.id);
    expect(await named("Foreign Co")).toHaveLength(1);
  });

  it("two tax IDs for one name are refused also when the contact has none", async () => {
    await saved({ displayName: "NoTax Co" });
    const rows = [
      invoice("NoTax Co", { contactVatNumber: "101010101" }),
      invoice("notax co", { contactVatNumber: "202020202" }),
    ];
    const result = await commit("invoices", rows);
    expect(result).toMatchObject({ created: 0, failed: 2 });
    expect(
      tCalls.filter(([k]) => k === "errorContactTaxIdsInFile"),
    ).toHaveLength(2);
  });

  it("two tax IDs for one name are refused also for a contact found by its import key", async () => {
    await commit("invoices", [invoice("Keyed Co")]);
    const [made] = await named("Keyed Co");
    await db()
      .update(contacts)
      .set({ displayName: "Keyed Renamed" })
      .where(eq(contacts.id, made.id));
    const rows = [
      invoice("Keyed Co", { contactVatNumber: "303030303" }),
      invoice("Keyed Co", { contactVatNumber: "404040404" }),
    ];
    const result = await commit("invoices", rows);
    expect(result).toMatchObject({ created: 0, failed: 2 });
  });

  it("a renamed import contact with another tax ID refuses the row", async () => {
    await commit("invoices", [
      invoice("Kept Co", { contactVatNumber: "505050505" }),
    ]);
    const [made] = await named("Kept Co");
    await db()
      .update(contacts)
      .set({ displayName: "Kept Renamed" })
      .where(eq(contacts.id, made.id));
    const row = invoice("Kept Co", { contactVatNumber: "606060606" });
    const result = await commit("invoices", [row]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect(tCalls).toContainEqual([
      "errorContactTaxIdDiffers",
      { name: "Kept Co", contact: "Kept Renamed" },
    ]);
  });

  it("with the contact switch off no contact is created", async () => {
    const before = await countOf();
    const row = invoice("Switch Off Co");
    const result = await commit("invoices", [row], false);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect(await countOf()).toBe(before);
  });

  it("a tax ID given on one row of a document decides for all its rows", async () => {
    await saved({ displayName: "Doc Co", vatNumber: "111222333" });
    const second = await saved({
      displayName: "DOC CO",
      vatNumber: "444555666",
    });
    const number = `DOC-${++seq}`;
    const rows = [
      invoice("Doc Co", {
        invoiceNumber: number,
        total: "248.00",
        contactVatNumber: "",
      }),
      invoice("Doc Co", {
        invoiceNumber: number,
        total: "248.00",
        contactVatNumber: "444555666",
        itemName: "Setup",
      }),
    ];
    const result = await commit("invoices", rows);
    expect(result).toMatchObject({ created: 1, failed: 0 });
    expect((await invoiceOf(number)).contactId).toBe(second.id);
  });

  it("a client or both goes before a supplier of the same name on invoices", async () => {
    await saved({ displayName: "Mixed Co", type: "supplier" });
    const client = await saved({ displayName: "MIXED CO", type: "client" });
    const row = invoice("Mixed Co");
    await commit("invoices", [row]);
    expect((await invoiceOf(row.invoiceNumber)).contactId).toBe(client.id);
  });

  it("a document that is already saved is skipped, not refused, when its contact is now ambiguous", async () => {
    await saved({ displayName: "Old Co" });
    const row = invoice("OLD CO");
    await commit("invoices", [row]);
    await saved({ displayName: "old co" });
    const result = await commit("invoices", [row]);
    expect(result).toMatchObject({ created: 0, failed: 0, skippedDup: 1 });
  });

  describe("a saved document and the contact the file names", () => {
    const itemsOf = async (number: string) =>
      db()
        .select()
        .from(invoiceItems)
        .where(eq(invoiceItems.invoiceId, (await invoiceOf(number)).id));
    const withoutLines = async (number: string) => {
      const header = await invoiceOf(number);
      await db()
        .delete(invoiceItems)
        .where(eq(invoiceItems.invoiceId, header.id));
    };

    it("a complete document is skipped whatever contact the file names", async () => {
      await saved({ displayName: "Whole Co", vatNumber: "707070707" });
      const row = invoice("Whole Co");
      await commit("invoices", [row]);
      const other = {
        ...row,
        contactName: "Someone Else",
        contactVatNumber: "",
      };
      const result = await commit("invoices", [
        { ...other, contactVatNumber: "808080808" },
      ]);
      expect(result).toMatchObject({ created: 0, failed: 0, skippedDup: 1 });
      expect(await itemsOf(row.invoiceNumber)).toHaveLength(1);
    });

    it("a header without lines is not completed from a file that names another customer", async () => {
      await saved({ displayName: "Bare Co", vatNumber: "909090909" });
      const row = invoice("Bare Co");
      await commit("invoices", [row]);
      await withoutLines(row.invoiceNumber);
      for (const other of [
        { contactName: "Bare Co", contactVatNumber: "121212121" },
        { contactName: "Nobody Co", contactVatNumber: "" },
      ]) {
        const result = await commit("invoices", [{ ...row, ...other }]);
        expect(result).toMatchObject({ created: 0 });
        expect(tCalls).toContainEqual(["errorDocumentDiffers", undefined]);
        expect(await itemsOf(row.invoiceNumber)).toHaveLength(0);
      }
    });

    it("several matches: the saved contact counts only when it is one of them", async () => {
      const mine = await saved({ displayName: "Amb Co" });
      const row = invoice("Amb Co");
      await commit("invoices", [row]);
      await saved({ displayName: "AMB CO" });
      await withoutLines(row.invoiceNumber);
      await commit("invoices", [{ ...row, contactName: "amb co" }]);
      expect((await invoiceOf(row.invoiceNumber)).contactId).toBe(mine.id);
      expect(await itemsOf(row.invoiceNumber)).toHaveLength(1);

      const away = await saved({ displayName: "Elsewhere Co" });
      const header = await invoiceOf(row.invoiceNumber);
      await db()
        .update(invoices)
        .set({ contactId: away.id })
        .where(eq(invoices.id, header.id));
      await withoutLines(row.invoiceNumber);
      await commit("invoices", [{ ...row, contactName: "amb co" }]);
      expect(tCalls).toContainEqual(["errorDocumentDiffers", undefined]);
      expect(await itemsOf(row.invoiceNumber)).toHaveLength(0);
    });
  });

  it("N-10: a header without lines is completed when the tax ID finds its contact", async () => {
    const acme = await saved({
      displayName: "Whole Ltd",
      vatNumber: "050505050",
    });
    const row = invoice("Whole Ltd", { contactVatNumber: "050505050" });
    await commit("invoices", [row]);
    const header = await invoiceOf(row.invoiceNumber);
    await db()
      .delete(invoiceItems)
      .where(eq(invoiceItems.invoiceId, header.id));
    await commit("invoices", [
      { ...row, contactName: "Whole Limited", contactVatNumber: "EL050505050" },
    ]);
    expect(header.contactId).toBe(acme.id);
    expect(
      await db()
        .select()
        .from(invoiceItems)
        .where(eq(invoiceItems.invoiceId, header.id)),
    ).toHaveLength(1);
  });

  it("a filler tax ID is no tax ID: customers sharing one stay two", async () => {
    const before = await countOf();
    const rows = [
      "000000000",
      "000000000",
      "N/A",
      "n/a",
      "99999",
      "99999",
      "-",
      "12",
      "12",
      "ABCDEFGH",
      "ABCDEFGH",
    ].map((vat, i) =>
      invoice(`Filler Customer ${i}`, { contactVatNumber: vat }),
    );
    const result = await commit("invoices", rows);
    expect(result).toMatchObject({ created: 11, failed: 0 });
    expect(await countOf()).toBe(before + 11);
    await saved({ displayName: "Filler Saved", vatNumber: "000000000" });
    const other = invoice("Filler Other", { contactVatNumber: "000000000" });
    await commit("invoices", [other]);
    const [made] = await named("Filler Other");
    expect((await invoiceOf(other.invoiceNumber)).contactId).toBe(made.id);
  });

  describe("suppliers of expenses", () => {
    const expenseOf = async (ref: string) =>
      (
        await db()
          .select()
          .from(expenses)
          .where(eq(expenses.supplierInvoiceNumber, ref))
      )[0];

    it("AC-4: a saved supplier or both is linked by the same rule; a client is not; none is created", async () => {
      const supplier = await saved({
        displayName: "Paper Ltd",
        type: "supplier",
      });
      const both = await saved({ displayName: "Ink Ltd", type: "both" });
      await saved({ displayName: "Client Only", type: "client" });
      const before = await countOf();
      const rows = [
        expense("PAPER  LTD"),
        expense("ink ltd"),
        expense("Client Only"),
        expense("Unknown Ltd"),
      ];
      const result = await commit("expenses", rows);
      expect(result).toMatchObject({ created: 4, failed: 0 });
      const links = await Promise.all(
        rows.map(
          async (r) => (await expenseOf(r.supplierInvoiceNumber)).contactId,
        ),
      );
      expect(links).toEqual([supplier.id, both.id, null, null]);
      expect(await countOf()).toBe(before);
    });

    it("AC-4: several matching suppliers refuse the row; another tax ID saves it unlinked", async () => {
      await saved({ displayName: "Many Ltd", type: "supplier" });
      await saved({ displayName: "MANY LTD", type: "supplier" });
      await saved({
        displayName: "Vat Supplier",
        type: "supplier",
        vatNumber: "525354555",
      });
      const many = expense("many ltd");
      const differs = expense("Vat Supplier", { supplierVat: "626364656" });
      const result = await commit("expenses", [many, differs]);
      expect(result).toMatchObject({ created: 1, failed: 1 });
      expect(await expenseOf(many.supplierInvoiceNumber)).toBeUndefined();
      const row = await expenseOf(differs.supplierInvoiceNumber);
      expect(row.contactId).toBeNull();
      expect(row.contactName).toBe("Vat Supplier");
    });

    it("an expense that is already saved is skipped, not refused, when its supplier is now ambiguous", async () => {
      await saved({ displayName: "Reimp Ltd", type: "supplier" });
      const row = expense("REIMP LTD");
      await commit("expenses", [row]);
      await saved({ displayName: "reimp ltd", type: "supplier" });
      const result = await commit("expenses", [row]);
      expect(result).toMatchObject({ created: 0, failed: 0, skippedDup: 1 });
    });

    it("N-10: a supplier is found by tax ID whatever its name; a client with that tax ID is not", async () => {
      const supplier = await saved({
        displayName: "Sup Ltd",
        type: "supplier",
        vatNumber: "060606060",
      });
      await saved({
        displayName: "Cli Ltd",
        type: "client",
        vatNumber: "070707070",
      });
      const rows = [
        expense("Supplier Limited", { supplierVat: "060606060" }),
        expense("Cli Ltd", { supplierVat: "070707070" }),
      ];
      await commit("expenses", rows);
      const links = await Promise.all(
        rows.map(
          async (r) => (await expenseOf(r.supplierInvoiceNumber)).contactId,
        ),
      );
      expect(links).toEqual([supplier.id, null]);
    });

    it("a filler tax ID does not link an expense to a supplier", async () => {
      await saved({
        displayName: "Filler Sup",
        type: "supplier",
        vatNumber: "000000000",
      });
      const row = expense("Another Sup", { supplierVat: "000000000" });
      await commit("expenses", [row]);
      expect((await expenseOf(row.supplierInvoiceNumber)).contactId).toBeNull();
    });
  });
});
