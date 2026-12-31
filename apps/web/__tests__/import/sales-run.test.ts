import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  documentLines,
  documents,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { DocumentConflictError } from "@/lib/books";
import { importSales, type OrgWork } from "@/lib/import/sales/run";
import type { RowResult } from "@/lib/import/core/types";

let teardown: () => Promise<void>;
let db: Awaited<ReturnType<typeof createTestDb>>["db"];

const DEFAULTS = {
  issueDate: "2026-03-01",
  currencyCode: "EUR",
  __exchangeRate: "1.000000",
  quantity: "1",
  unitPrice: "10.00",
  taxRate: "0",
  itemName: "Work",
  total: "10.00",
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

const t = (key: string, values?: Record<string, string>) =>
  `${key} ${Object.values(values ?? {}).join(" ")}`;

let orgSeq = 0;
async function newOrg(): Promise<string> {
  orgSeq += 1;
  const [org] = await db
    .insert(organisations)
    .values({
      name: `Sales Run ${orgSeq}`,
      slug: `t-sales-run-${orgSeq}`,
      countryCode: "GR",
      defaultCurrency: "EUR",
    })
    .returning();
  return org.id;
}

const work: OrgWork = (fn) => db.transaction((tx) => fn(tx as unknown as Db));

function runImport(orgId: string, data: Record<string, string>[]) {
  return importSales(work, {
    orgId,
    kind: "invoice",
    rows: rows(data),
    fileRows: fileRows(data),
    createContacts: true,
    pricesIncludeTax: false,
    t,
  });
}

const docsOf = (org: string) =>
  db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.orgId, org));

const contactsOf = (org: string) =>
  db
    .select({ id: contacts.id, displayName: contacts.displayName })
    .from(contacts)
    .where(eq(contacts.orgId, org));

const csvLines = (csv: string | null) => (csv ?? "").split("\r\n");

describe("importSales on PGlite", () => {
  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });

  it("imports 200 invoices, 3 with a wrong total", async () => {
    const org = await newOrg();
    const data = Array.from({ length: 200 }, (_, i) => ({
      invoiceNumber: `R1-${i}`,
      contactName: "R1 Ltd",
      ...(i === 5 || i === 50 || i === 150 ? { total: "11.00" } : {}),
    }));
    const res = await runImport(org, data);
    expect(res.created).toBe(197);
    expect(res.failed).toBe(3);
    expect(res.stoppedAtRow).toBeNull();
    const lines = csvLines(res.errorCsv);
    expect(lines).toHaveLength(4);
    expect(
      lines.slice(1).filter((l) => l.includes("errorTotalDiffers")),
    ).toHaveLength(3);
    expect(await docsOf(org)).toHaveLength(197);
  });

  it("puts both rows of a refused document in the error file and saves nothing", async () => {
    const org = await newOrg();
    const res = await runImport(org, [
      {
        invoiceNumber: "R2-1",
        contactName: "R2 Ltd",
        total: "11.00",
        itemName: "A",
      },
      {
        invoiceNumber: "R2-1",
        contactName: "R2 Ltd",
        total: "11.00",
        itemName: "B",
      },
    ]);
    expect(res.created).toBe(0);
    expect(res.failed).toBe(2);
    const lines = csvLines(res.errorCsv);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("errorTotalDiffers");
    expect(lines[2]).toContain("errorTotalDiffers");
    expect(await docsOf(org)).toHaveLength(0);
    expect(await contactsOf(org)).toHaveLength(0);
  });

  it("skips the same file again without creating anything", async () => {
    const org = await newOrg();
    const data: Record<string, string>[] = [
      { contactName: "R3 Ltd", itemName: "A" },
      { contactName: "R3 Ltd", itemName: "A" },
      { invoiceNumber: "R3-N", contactName: "R3 Ltd", itemName: "B" },
    ];
    const first = await runImport(org, data);
    expect(first.created).toBe(3);
    const second = await runImport(org, data);
    expect(second.created).toBe(0);
    expect(second.skippedDup).toBe(3);
    expect(second.failed).toBe(0);
    expect(await docsOf(org)).toHaveLength(3);
    expect(await contactsOf(org)).toHaveLength(1);
  });

  it("creates exactly one contact for one new client on three documents", async () => {
    const org = await newOrg();
    const res = await runImport(org, [
      { invoiceNumber: "R4-1", contactName: "R4 Client" },
      { invoiceNumber: "R4-2", contactName: "R4 Client" },
      { invoiceNumber: "R4-3", contactName: "R4 Client" },
    ]);
    expect(res.created).toBe(3);
    const saved = await contactsOf(org);
    expect(saved).toHaveLength(1);
    expect(saved[0].displayName).toBe("R4 Client");
  });

  it("makes one document of 1000 lines", async () => {
    const org = await newOrg();
    const data = Array.from({ length: 1000 }, () => ({
      invoiceNumber: "R5-1",
      contactName: "R5 Ltd",
      quantity: "1",
      unitPrice: "0.01",
      total: "10.00",
    }));
    const res = await runImport(org, data);
    expect(res.created).toBe(1);
    const [doc] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.orgId, org));
    const lines = await db
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, doc.id));
    expect(lines).toHaveLength(1000);
  });

  it("keeps organisations apart: the same name and number elsewhere do not block", async () => {
    const orgA = await newOrg();
    const orgB = await newOrg();
    const [bContact] = await db
      .insert(contacts)
      .values({
        orgId: orgB,
        displayName: "R6 Ltd",
        type: "client",
        classification: "business",
      })
      .returning();
    await db.insert(documents).values({
      orgId: orgB,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      origin: "manual",
      issuer: "external",
      status: "issued",
      number: "R6-1",
      contactId: bContact.id,
      issueDate: "2026-03-01",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
    });
    const res = await runImport(orgA, [
      {
        invoiceNumber: "R6-1",
        contactName: "R6 Ltd",
        unitPrice: "20.00",
        total: "20.00",
      },
    ]);
    expect(res.created).toBe(1);
    expect(await contactsOf(orgB)).toHaveLength(1);
    expect(await docsOf(orgB)).toHaveLength(1);
    const [aDoc] = await db
      .select({ contactId: documents.contactId })
      .from(documents)
      .where(eq(documents.orgId, orgA));
    const aContacts = await contactsOf(orgA);
    expect(aContacts).toHaveLength(1);
    expect(aContacts.map((c) => c.id)).toContain(aDoc.contactId);
  });

  it("puts a blocked row in the error file with its message", async () => {
    const org = await newOrg();
    const data = [{ contactName: "R7 Ltd" }];
    const res = await importSales(work, {
      orgId: org,
      kind: "invoice",
      rows: [
        ...rows(data),
        {
          kind: "blocked",
          rowNumber: 3,
          raw: { ...DEFAULTS, contactName: "R7 Ltd" },
          messages: ["Bad cell"],
        },
      ],
      fileRows: fileRows(data),
      createContacts: true,
      pricesIncludeTax: false,
      t,
    });
    expect(res.created).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.stoppedAtRow).toBeNull();
    const lines = csvLines(res.errorCsv);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("Bad cell");
    expect(lines[1]).toMatch(/^3,/);
  });

  it("lets one bad document not block the file", async () => {
    const org = await newOrg();
    const data = [
      { invoiceNumber: "P1", contactName: "R8 Ltd" },
      { invoiceNumber: "P2", contactName: "R8 Ltd" },
      { invoiceNumber: "P3", contactName: "R8 Ltd" },
    ];
    const real = db.transaction.bind(db) as (fn: unknown) => Promise<unknown>;
    let calls = 0;
    vi.spyOn(db, "transaction").mockImplementation(((fn: unknown) => {
      calls += 1;
      if (calls === 3) return Promise.reject(new Error("boom"));
      return real(fn);
    }) as typeof db.transaction);
    const first = await runImport(org, data);
    vi.restoreAllMocks();
    expect(first.created).toBe(2);
    expect(first.failed).toBe(1);
    expect(first.stoppedAtRow).toBeNull();
    expect(first.skippedDup).toBe(0);
    const lines = csvLines(first.errorCsv);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("errorDocumentFailed");
    expect(lines[1]).toMatch(/^3,/);
    const second = await runImport(org, data);
    expect(second.created).toBe(1);
    expect(second.skippedDup).toBe(2);
  });

  it.each([
    "CONNECTION_CLOSED",
    "CONNECT_TIMEOUT",
    "ECONNRESET",
    "08006",
    "EAI_AGAIN",
    "ENETUNREACH",
  ])("stops the run on %s and keeps the counts", async (code) => {
    const org = await newOrg();
    const data = [
      { invoiceNumber: "P1", contactName: "R8B Ltd" },
      { invoiceNumber: "P2", contactName: "R8B Ltd" },
      { invoiceNumber: "P3", contactName: "R8B Ltd" },
    ];
    const real = db.transaction.bind(db) as (fn: unknown) => Promise<unknown>;
    let calls = 0;
    vi.spyOn(db, "transaction").mockImplementation(((fn: unknown) => {
      calls += 1;
      if (calls === 3)
        return Promise.reject(Object.assign(new Error("x"), { code }));
      return real(fn);
    }) as typeof db.transaction);
    const first = await runImport(org, data);
    vi.restoreAllMocks();
    expect(first.created).toBe(1);
    expect(first.stoppedAtRow).toBe(3);
    expect(first.failed).toBe(0);
    expect(first.errorCsv).toBeNull();
    expect(await docsOf(org)).toHaveLength(1);
    const second = await runImport(org, data);
    expect(second.created).toBe(2);
    expect(second.skippedDup).toBe(1);
  });

  it.each(["ERR_INVALID_ARG_TYPE", "UNDEFINED_VALUE", "54000"])(
    "refuses only the one document on %s",
    async (code) => {
      const org = await newOrg();
      const data = [
        { invoiceNumber: "P1", contactName: "R8B Ltd" },
        { invoiceNumber: "P2", contactName: "R8B Ltd" },
        { invoiceNumber: "P3", contactName: "R8B Ltd" },
      ];
      const real = db.transaction.bind(db) as (fn: unknown) => Promise<unknown>;
      let calls = 0;
      vi.spyOn(db, "transaction").mockImplementation(((fn: unknown) => {
        calls += 1;
        if (calls === 3)
          return Promise.reject(Object.assign(new Error("x"), { code }));
        return real(fn);
      }) as typeof db.transaction);
      const res = await runImport(org, data);
      vi.restoreAllMocks();
      expect(res.created).toBe(2);
      expect(res.failed).toBe(1);
      expect(res.stoppedAtRow).toBeNull();
    },
  );

  it("keeps the counts when the connection is lost while it reads the numbers again", async () => {
    const org = await newOrg();
    const data = [
      { invoiceNumber: "P1", contactName: "R8D Ltd" },
      { invoiceNumber: "P2", contactName: "R8D Ltd" },
    ];
    const realTx = db.transaction.bind(db) as (fn: unknown) => Promise<unknown>;
    let txCalls = 0;
    vi.spyOn(db, "transaction").mockImplementation(((fn: unknown) => {
      txCalls += 1;
      if (txCalls === 3)
        return Promise.reject(new DocumentConflictError("duplicate", null));
      if (txCalls === 4)
        return Promise.reject(Object.assign(new Error("x"), { code: "08006" }));
      return realTx(fn);
    }) as typeof db.transaction);
    const res = await runImport(org, data);
    vi.restoreAllMocks();
    expect(res.created).toBe(1);
    expect(res.stoppedAtRow).toBe(3);
    expect(res.failed).toBe(0);
    expect(await docsOf(org)).toHaveLength(1);
  });

  it("a fault of our code with a code of its own refuses only that document", async () => {
    const org = await newOrg();
    const data = [
      { invoiceNumber: "P1", contactName: "R8E Ltd" },
      { invoiceNumber: "P2", contactName: "R8E Ltd" },
    ];
    const real = db.transaction.bind(db) as (fn: unknown) => Promise<unknown>;
    let calls = 0;
    vi.spyOn(db, "transaction").mockImplementation(((fn: unknown) => {
      calls += 1;
      if (calls === 2)
        return Promise.reject(
          Object.assign(new TypeError("x"), { code: "ERR_INVALID_ARG_TYPE" }),
        );
      return real(fn);
    }) as typeof db.transaction);
    const res = await runImport(org, data);
    vi.restoreAllMocks();
    expect(res.created).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.stoppedAtRow).toBeNull();
    const lines = csvLines(res.errorCsv);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("errorDocumentFailed");
  });

  it("retries a deadlock once", async () => {
    const org = await newOrg();
    const data = [{ invoiceNumber: "P1", contactName: "R8C Ltd" }];
    const real = db.transaction.bind(db) as (fn: unknown) => Promise<unknown>;
    let calls = 0;
    vi.spyOn(db, "transaction").mockImplementation(((fn: unknown) => {
      calls += 1;
      if (calls === 2)
        return Promise.reject(
          Object.assign(new Error("deadlock"), { code: "40P01" }),
        );
      return real(fn);
    }) as typeof db.transaction);
    const res = await runImport(org, data);
    vi.restoreAllMocks();
    expect(res.created).toBe(1);
    expect(res.failed).toBe(0);
  });

  it("retries a number conflict from another run once", async () => {
    const org = await newOrg();
    const data = [{ invoiceNumber: "P1", contactName: "R9 Ltd" }];
    const real = db.transaction.bind(db) as (fn: unknown) => Promise<unknown>;
    let calls = 0;
    vi.spyOn(db, "transaction").mockImplementation(((fn: unknown) => {
      calls += 1;
      if (calls === 2)
        return Promise.reject(new DocumentConflictError("duplicate", null));
      return real(fn);
    }) as typeof db.transaction);
    const res = await runImport(org, data);
    vi.restoreAllMocks();
    expect(res.created).toBe(1);
    expect(res.failed).toBe(0);
  });

  it("a number that another run saved after the lists were read", async () => {
    const racing = (org: string): OrgWork => {
      let calls = 0;
      return async (fn) => {
        calls += 1;
        const result = await db.transaction((tx) => fn(tx as unknown as Db));
        if (calls === 1) {
          const [rival] = await db
            .insert(contacts)
            .values({
              orgId: org,
              displayName: "Other Run Ltd",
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
            issuer: "external",
            status: "issued",
            number: "N-1",
            contactId: rival.id,
            issueDate: "2026-03-01",
            currencyCode: "EUR",
            exchangeRate: "1",
            amountsMode: "computed",
            taxExclusiveTotal: "10.00",
            vatTotal: "0.00",
            taxInclusiveTotal: "10.00",
            payableTotal: "10.00",
          });
        }
        return result;
      };
    };
    const data = [
      { invoiceNumber: "N-1", contactName: "Racer Ltd", total: "10.00" },
    ];
    const org = await newOrg();
    const same = await importSales(racing(org), {
      orgId: org,
      kind: "invoice",
      rows: rows(data),
      fileRows: fileRows(data),
      createContacts: true,
      pricesIncludeTax: false,
      t,
    });
    expect(same.created).toBe(0);
    expect(same.skippedDup).toBe(1);
    expect(same.failed).toBe(0);
    expect(await docsOf(org)).toHaveLength(1);

    const orgB = await newOrg();
    const other = await importSales(racing(orgB), {
      orgId: orgB,
      kind: "invoice",
      rows: rows([{ ...data[0], total: "20.00", unitPrice: "20.00" }]),
      fileRows: fileRows([{ ...data[0], total: "20.00", unitPrice: "20.00" }]),
      createContacts: true,
      pricesIncludeTax: false,
      t,
    });
    expect(other.created).toBe(0);
    expect(other.failed).toBe(1);
    const lines = csvLines(other.errorCsv);
    expect(lines[1]).toContain("errorNumberTaken");
    expect((await contactsOf(orgB)).map((c) => c.displayName)).not.toContain(
      "Racer Ltd",
    );
  });

  it("refuses one name used with two tax IDs in the file", async () => {
    const org = await newOrg();
    const res = await runImport(org, [
      {
        invoiceNumber: "R10-1",
        contactName: "Twice",
        contactVatNumber: "123456783",
      },
      {
        invoiceNumber: "R10-2",
        contactName: "Twice",
        contactVatNumber: "987654324",
      },
    ]);
    expect(res.created).toBe(0);
    expect(res.failed).toBe(2);
    const lines = csvLines(res.errorCsv);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("errorContactTaxIdsInFile");
    expect(lines[2]).toContain("errorContactTaxIdsInFile");
    expect((await contactsOf(org)).map((c) => c.displayName)).not.toContain(
      "Twice",
    );
  });

  it("counts a refused document once", async () => {
    const org = await newOrg();
    const res = await runImport(org, [
      { invoiceNumber: "R11-1", contactName: "R11 Ltd", total: "11.00" },
    ]);
    expect(res.created).toBe(0);
    expect(res.failed).toBe(1);
    expect(res.skippedDup).toBe(0);
  });

  it("refuses a document whose rate base is not the organisation currency", async () => {
    const org = await newOrg();
    const res = await runImport(org, [
      {
        invoiceNumber: "R11B-1",
        contactName: "R11B Ltd",
        __rateBase: "GBP",
      },
    ]);
    expect(res.created).toBe(0);
    expect(res.failed).toBe(1);
  });

  it("reports existingDraftRows for the rows without a number on the second run", async () => {
    const org = await newOrg();
    const data: Record<string, string>[] = [
      { contactName: "R12 Ltd", itemName: "A" },
      { contactName: "R12 Ltd", itemName: "B" },
      { invoiceNumber: "R12-N", contactName: "R12 Ltd", itemName: "C" },
    ];
    const first = await runImport(org, data);
    expect(first.created).toBe(3);
    const second = await runImport(org, data);
    expect(second.existingDraftRows).toEqual([2, 3]);
  });
});
