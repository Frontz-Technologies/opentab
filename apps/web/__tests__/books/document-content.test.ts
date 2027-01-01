import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import {
  DocumentNotFoundError,
  InvalidTransitionError,
  updateDocument,
  type ContentInput,
} from "@/lib/books";
import { asApp, createDraftInvoice, createOrg } from "./writer-fixtures";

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

const vat24 = { taxType: "vat" as const, categoryCode: "S", rate: "24" };
const line = (name: string, price = "100.00") => ({
  name,
  quantity: "1",
  unitPrice: price,
  taxes: [vat24],
});
const save = async (orgId: string, documentId: string, content: ContentInput) =>
  (await asApp(db, orgId, (tx) =>
    updateDocument(tx, { orgId, documentId, changes: {}, content }),
  ))!;
const rowsOf = (documentId: string) =>
  db
    .select()
    .from(documentLines)
    .where(eq(documentLines.documentId, documentId));

describe("updateDocument with content", () => {
  it("stores 24% VAT and 20% withholding on one line, and the totals", async () => {
    const id = await createDraftInvoice(db, orgA);
    const totals = await save(orgA, id, {
      mode: "computed",
      lines: [
        {
          ...line("Work"),
          taxes: [
            vat24,
            { taxType: "withholding", categoryCode: null, rate: "20" },
          ],
        },
      ],
    });
    expect(totals).toMatchObject({
      vatTotal: "24.00",
      withholdingTotal: "20.00",
      taxInclusiveTotal: "124.00",
      payableTotal: "104.00",
    });
    const [doc] = await db.select().from(documents).where(eq(documents.id, id));
    expect(doc).toMatchObject({
      payableTotal: "104.00",
      lineNetTotal: "100.00",
    });
    const taxes = await db
      .select()
      .from(documentLineTaxes)
      .where(eq(documentLineTaxes.documentId, id));
    expect(taxes.map((t) => [t.taxType, t.amount]).sort()).toEqual([
      ["vat", "24.00"],
      ["withholding", "20.00"],
    ]);
  });

  it("replaces earlier lines, keeps exemption data, numbers positions", async () => {
    const id = await createDraftInvoice(db, orgA);
    await save(orgA, id, {
      mode: "computed",
      lines: [line("Old"), line("Old 2")],
    });
    await save(orgA, id, {
      mode: "computed",
      lines: [
        {
          name: "Exempt",
          quantity: "2",
          unitPrice: "10",
          taxes: [
            {
              taxType: "vat",
              categoryCode: "E",
              rate: "0",
              exemptionReasonText: "Exempt",
            },
          ],
        },
        line("Second", "5"),
      ],
    });
    const rows = await rowsOf(id);
    expect(rows.map((r) => [r.position, r.name, r.netAmount]).sort()).toEqual([
      [1, "Exempt", "20.00"],
      [2, "Second", "5.00"],
    ]);
    const [tax] = await db
      .select()
      .from(documentLineTaxes)
      .where(
        and(
          eq(documentLineTaxes.documentId, id),
          eq(documentLineTaxes.categoryCode, "E"),
        ),
      );
    expect(tax.exemptionReasonText).toBe("Exempt");
  });

  it("stores recorded amounts as the source states them", async () => {
    const id = await createDraftInvoice(db, orgA);
    const totals = await save(orgA, id, {
      mode: "recorded",
      lines: [
        {
          name: "Sourced",
          quantity: "1",
          unitPrice: "10.00",
          netAmount: "10.00",
          taxes: [{ ...vat24, baseAmount: "10.00", amount: "2.41" }],
        },
      ],
    });
    expect(totals.vatTotal).toBe("2.41");
    expect(totals.payableTotal).toBe("12.41");
  });

  it("refuses an invoice that is no longer a draft", async () => {
    const id = await createDraftInvoice(db, orgA, {
      status: "issued",
      number: "INV-0001",
    });
    await expect(
      save(orgA, id, { mode: "computed", lines: [line("x")] }),
    ).rejects.toEqual(
      expect.objectContaining({
        constructor: InvalidTransitionError,
        action: "update",
      }),
    );
  });

  it("does not see another organisation's document, or an unknown one", async () => {
    const id = await createDraftInvoice(db, orgA);
    const content = { mode: "computed" as const, lines: [line("x")] };
    await expect(save(orgB, id, content)).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    await expect(
      save(orgA, "00000000-0000-4000-8000-000000000000", content),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await rowsOf(id)).toHaveLength(0);
  });

  it("rolls back every row when a line is refused", async () => {
    const id = await createDraftInvoice(db, orgA);
    await save(orgA, id, { mode: "computed", lines: [line("Kept")] });
    await expect(
      save(orgA, id, {
        mode: "computed",
        lines: [line("New"), { ...line("Bad"), unitCode: "XXX" }],
      }),
    ).rejects.toThrow();
    expect((await rowsOf(id)).map((r) => r.name)).toEqual(["Kept"]);
  });

  it("saves 1,000 (the limit) lines in one transaction", async () => {
    const id = await createDraftInvoice(db, orgA);
    const started = performance.now();
    const totals = await save(orgA, id, {
      mode: "computed",
      lines: Array.from({ length: 1000 }, (_, i) => line(`Line ${i}`, "1.00")),
    });
    const seconds = (performance.now() - started) / 1000;
    expect(totals.lineNetTotal).toBe("1000.00");
    expect(totals.vatTotal).toBe("240.00");
    expect(await rowsOf(id)).toHaveLength(1000);
    // PGlite in memory; the bound leaves room for a loaded shared machine.
    expect(seconds).toBeLessThan(30);
  }, 60_000);
});
