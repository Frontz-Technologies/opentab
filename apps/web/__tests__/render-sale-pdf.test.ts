import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  documents,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  invoiceItems,
  invoices,
} from "@opentab/db/schema";
import { applyTransition, createSale, type NewDocument } from "@/lib/books";
import { asApp, createOrg } from "./books/writer-fixtures";

const { dbHolder, generatePdfMock, renderOnPdf } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
  generatePdfMock: vi.fn(),
  renderOnPdf: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/invoicing/pdf", () => ({
  generatePdfFromHtml: generatePdfMock,
}));
vi.mock("@/lib/country", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/country")>()),
  getCountryProvider: () => ({
    code: "GR",
    integrations: [{ kind: "mydata", renderOnPdf }],
  }),
}));
vi.mock("@/lib/tenancy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tenancy")>()),
  inOrg: (_id: unknown, fn: (db: unknown) => Promise<unknown>) =>
    fn(dbHolder.current),
}));

import { renderCreditNotePdf, renderInvoicePdf } from "@/lib/invoicing";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;
let contactA: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
  orgA = await createOrg(db);
  orgB = await createOrg(db);
  const [c] = await db
    .insert(contacts)
    .values({
      orgId: orgA,
      displayName: "Müller & Söhne",
      addressLine1: "Odos 1",
    })
    .returning();
  await db.insert(contactIdentifiers).values({
    orgId: orgA,
    contactId: c.id,
    scheme: "vat",
    value: "123456789",
  });
  contactA = c.id;
});
afterAll(async () => {
  await teardown();
});
beforeEach(() => {
  generatePdfMock.mockReset().mockResolvedValue(Buffer.from("%PDF fake"));
  renderOnPdf.mockReset().mockResolvedValue("<p>FOOTER-BLOCK</p>");
});

const html = () => generatePdfMock.mock.calls[0][0] as string;

async function sale(over: Partial<NewDocument> & { issue?: boolean } = {}) {
  const { issue = true, ...doc } = over;
  const made = await asApp(db, orgA, (tx) =>
    createSale(tx, {
      document: {
        orgId: orgA,
        kind: "invoice",
        origin: "manual",
        contactId: contactA,
        issueDate: "2026-04-25",
        dueDate: "2026-05-25",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: {
          mode: "computed",
          lines: [
            {
              name: "Consulting",
              quantity: "2",
              unitCode: "HUR",
              unitPrice: "50.00",
              taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
            },
          ],
        },
        ...doc,
      },
      issue,
    }),
  );
  return made;
}

/** `minute` puts the attempt in order: a later minute is a newer attempt. */
const submission = (
  documentId: string,
  status: number,
  minute = 0,
  attemptCount = 1,
) =>
  db.insert(submissions).values({
    orgId: orgA,
    documentId,
    countryCode: "GR",
    kind: "mydata",
    status,
    attemptCount,
    externalId: "MARK-77",
    qrUrl: "https://qr.example/77",
    createdAt: new Date(Date.UTC(2026, 3, 25, 10, minute)),
  });

const WORD = "Cancelled at the tax authority";

/** A credit note over `100.00` + 24% VAT, with `extra` taxes, crediting the given invoices. */
async function creditNote(
  credits: { toDocumentId: string; amount?: string }[],
  extra: { taxType: "withholding" | "stamp_duty"; rate: string }[] = [],
) {
  return await asApp(db, orgA, (tx) =>
    createSale(tx, {
      document: {
        orgId: orgA,
        kind: "credit_note",
        origin: "manual",
        contactId: contactA,
        reason: "return",
        issueDate: "2026-04-26",
        currencyCode: "EUR",
        exchangeRate: "1",
        content: {
          mode: "computed",
          lines: [
            {
              name: "Back",
              quantity: "1",
              unitPrice: "100.00",
              taxes: [
                { taxType: "vat", categoryCode: "S", rate: "24" },
                ...extra.map((e) => ({
                  taxType: e.taxType,
                  categoryCode: null,
                  rate: e.rate,
                })),
              ],
            },
          ],
        },
      },
      credits,
      issue: true,
    }),
  );
}

describe("the PDF of a document", () => {
  it("looks like the PDF of the same invoice in the old tables", async () => {
    const made = await sale();
    const [old] = await db
      .insert(invoices)
      .values({
        orgId: orgA,
        contactId: contactA,
        contactName: "Müller & Söhne",
        contactVatNumber: "123456789",
        contactAddress: "Odos 1",
        invoiceNumber: "OLD-1",
        issueDate: "2026-04-25",
        dueDate: "2026-05-25",
        subtotal: "100.00",
        taxAmount: "24.00",
        total: "124.00",
      })
      .returning();
    await db.insert(invoiceItems).values({
      invoiceId: old.id,
      name: "Consulting",
      quantity: "2",
      unit: "hour",
      unitPrice: "50.00",
      taxRate: "24.00",
      taxAmount: "24.00",
      lineTotal: "100.00",
    });
    await renderInvoicePdf(orgA, old.id, []);
    await renderInvoicePdf(orgA, made.id, ["invoice"]);
    const [oldHtml, newHtml] = generatePdfMock.mock.calls.map((c) =>
      (c[0] as string).replaceAll("OLD-1", "N").replaceAll(made.number!, "N"),
    );
    expect(newHtml).toBe(oldHtml);
    expect(newHtml).toContain("Müller &amp; Söhne");
  });

  it("a draft and a void invoice are marked, an issued one is not", async () => {
    const draft = await sale({ issue: false });
    const issued = await sale();
    const voided = await sale();
    await asApp(db, orgA, (tx) =>
      applyTransition(tx, {
        orgId: orgA,
        documentId: voided.id,
        action: "void",
        voidReason: "mistake",
      }),
    );
    const marks: string[] = [];
    for (const { id } of [draft, issued, voided]) {
      generatePdfMock.mockClear();
      await renderInvoicePdf(orgA, id, ["invoice"]);
      marks.push(
        ["DRAFT", "VOID"].filter((m) => html().includes(`>${m}<`)).join(),
      );
    }
    expect(marks).toEqual(["DRAFT", "", "VOID"]);
    expect(html()).toContain("VOID: mistake");
  });

  it("prints the MARK of a confirmed submission of this document only", async () => {
    const mine = await sale();
    const other = await sale();
    await submission(other.id, STATUS.CONFIRMED);
    await renderInvoicePdf(orgA, mine.id, ["invoice"]);
    expect(html()).not.toContain("FOOTER-BLOCK");
    await submission(mine.id, STATUS.SUBMITTED);
    generatePdfMock.mockClear();
    await renderInvoicePdf(orgA, mine.id, ["invoice"]);
    expect(html()).not.toContain("FOOTER-BLOCK");
    await submission(mine.id, STATUS.CONFIRMED, 1);
    generatePdfMock.mockClear();
    const result = await renderInvoicePdf(orgA, mine.id, ["invoice"]);
    expect(html()).toContain("FOOTER-BLOCK");
    expect(result!.meta.footerBlockCount).toBe(1);
    expect(renderOnPdf).toHaveBeenLastCalledWith({
      invoice: { invoiceNumber: mine.number },
      submission: { externalId: "MARK-77", qrUrl: "https://qr.example/77" },
    });
  });

  it("hands the stored MARK and address to the provider as they are, which escapes them", async () => {
    const made = await sale();
    await db.insert(submissions).values({
      orgId: orgA,
      documentId: made.id,
      countryCode: "GR",
      kind: "mydata",
      status: STATUS.CONFIRMED,
      externalId: '<img src=x onerror=1>"&',
      qrUrl: "javascript:alert(1)",
    });
    await renderInvoicePdf(orgA, made.id, ["invoice"]);
    expect(renderOnPdf).toHaveBeenLastCalledWith({
      invoice: { invoiceNumber: made.number },
      submission: {
        externalId: '<img src=x onerror=1>"&',
        qrUrl: "javascript:alert(1)",
      },
    });
  });

  it("a cancelled copy says so and prints no MARK", async () => {
    const made = await sale();
    await submission(made.id, STATUS.CANCELLED);
    await renderInvoicePdf(orgA, made.id, ["invoice"]);
    expect(html()).toContain(WORD);
    expect(renderOnPdf).not.toHaveBeenCalled();
  });

  it("the attempt that says what the authority holds decides the footer", async () => {
    const C = STATUS;
    const cases: [
      string,
      [number, number, number?][],
      "mark" | "notice" | "none",
    ][] = [
      [
        "cancelled, sent again, confirmed",
        [
          [C.CANCELLED, 1],
          [C.CONFIRMED, 2],
        ],
        "mark",
      ],
      [
        "confirmed, then cancel running",
        [
          [C.CONFIRMED, 1],
          [C.CANCELLING, 2],
        ],
        "mark",
      ],
      [
        "cancelled, sent again, cancel of the new copy running",
        [
          [C.CANCELLED, 1],
          [C.CONFIRMED, 2],
          [C.CANCELLING, 3],
        ],
        "mark",
      ],
      ["only a cancel running", [[C.CANCELLING, 1]], "mark"],
      ["cancelled", [[C.CANCELLED, 1]], "notice"],
      [
        "cancelled, then a new send running",
        [
          [C.CANCELLED, 1],
          [C.SUBMITTED, 2],
        ],
        "none",
      ],
      [
        "confirmed, then a failed send",
        [
          [C.CONFIRMED, 1],
          [C.FAILED, 2],
        ],
        "mark",
      ],
      [
        "cancelled, then refused before sending",
        [
          [C.CANCELLED, 1],
          [C.FAILED, 2, 0],
        ],
        "notice",
      ],
    ];
    for (const [name, attempts, shown] of cases) {
      const made = await sale();
      for (const [status, minute, tries] of attempts) {
        await submission(made.id, status, minute, tries);
      }
      generatePdfMock.mockClear();
      renderOnPdf.mockClear();
      await renderInvoicePdf(orgA, made.id, ["invoice"]);
      expect(
        [html().includes(WORD), renderOnPdf.mock.calls.length > 0],
        name,
      ).toEqual([shown === "notice", shown === "mark"]);
    }
  });

  it("a credit note has its own footer, and the invoice's MARK is not printed on it", async () => {
    const inv = await sale();
    await submission(inv.id, STATUS.CONFIRMED);
    const credit = await creditNote([{ toDocumentId: inv.id }]);
    await renderCreditNotePdf(orgA, credit.id, ["credit_note"]);
    expect(html()).not.toContain("FOOTER-BLOCK");
    await submission(credit.id, STATUS.CONFIRMED);
    generatePdfMock.mockClear();
    await renderCreditNotePdf(orgA, credit.id, ["credit_note"]);
    expect(html()).toContain("FOOTER-BLOCK");
    expect(renderOnPdf).toHaveBeenLastCalledWith({
      invoice: { invoiceNumber: credit.number },
      submission: { externalId: "MARK-77", qrUrl: "https://qr.example/77" },
    });
  });

  it("shows withholding and the amount payable only when there is withholding", async () => {
    const plain = await sale();
    await renderInvoicePdf(orgA, plain.id, ["invoice"]);
    expect(html()).not.toContain("Withholding");
    expect(html()).not.toContain("Amount payable");
    const held = await sale({
      content: {
        mode: "computed",
        lines: [
          {
            name: "W",
            quantity: "1",
            unitPrice: "100.00",
            taxes: [
              { taxType: "vat", categoryCode: "S", rate: "24" },
              { taxType: "withholding", categoryCode: null, rate: "20" },
            ],
          },
        ],
      },
    });
    generatePdfMock.mockClear();
    await renderInvoicePdf(orgA, held.id, ["invoice"]);
    expect(html()).toContain("<td>Withholding</td><td>-20.00</td>");
    expect(html()).toContain("<td>Amount payable</td><td>EUR 104.00</td>");
  });

  it("two VAT rates print one row each; notes keep their line break", async () => {
    const made = await sale({
      notes: "ΑΦΟΙ ΠΑΠΑΔΟΠΟΥΛΟΥ\nsecond line",
      content: {
        mode: "computed",
        lines: [
          {
            name: "A",
            quantity: "1",
            unitPrice: "100.00",
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
          },
          {
            name: "B",
            quantity: "1",
            unitPrice: "50.00",
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "13" }],
          },
        ],
      },
    });
    await renderInvoicePdf(orgA, made.id, ["invoice"]);
    expect(html()).toContain("<td>VAT 24.00% on 100.00</td><td>24.00</td>");
    expect(html()).toContain("<td>VAT 13.00% on 50.00</td><td>6.50</td>");
    expect(html()).toContain("ΑΦΟΙ ΠΑΠΑΔΟΠΟΥΛΟΥ\nsecond line");
  });

  it("a line not subject to VAT names its summary row in full", async () => {
    const made = await sale({
      content: {
        mode: "computed",
        lines: [
          {
            name: "O",
            quantity: "1",
            unitPrice: "100.00",
            taxes: [
              {
                taxType: "vat",
                categoryCode: "O",
                rate: null,
                exemptionReasonCode: "VATEX-EU-O",
              },
            ],
          },
          {
            name: "S",
            quantity: "1",
            unitPrice: "100.00",
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
          },
        ],
      },
    });
    await renderInvoicePdf(orgA, made.id, ["invoice"]);
    expect(html()).toContain("Not subject to VAT on 100.00");
    expect(html()).not.toContain("VAT Not subject");
  });

  it("another organisation, an unknown id and an invoice issued elsewhere give nothing", async () => {
    const made = await sale();
    const external = await sale({ issuer: "external", issue: false });
    expect(await renderInvoicePdf(orgB, made.id, ["invoice"])).toBeNull();
    expect(await renderInvoicePdf(orgA, external.id, ["invoice"])).toBeNull();
    expect(
      await renderInvoicePdf(orgA, "00000000-0000-4000-8000-000000000000", [
        "invoice",
      ]),
    ).toBeNull();
    expect(generatePdfMock).not.toHaveBeenCalled();
  });

  it("a credit note names its invoice and prints its total as a credit", async () => {
    const inv = await sale();
    const credit = await creditNote([{ toDocumentId: inv.id }]);
    const result = await renderCreditNotePdf(orgA, credit.id, ["credit_note"]);
    expect(html()).toContain(`Credits invoice: <strong>${inv.number}</strong>`);
    expect(html()).toContain("<td>Credit total</td><td>EUR -124.00</td>");
    expect(result!.filename).toBe(`${credit.number}.pdf`);
    expect(
      await renderCreditNotePdf(orgB, credit.id, ["credit_note"]),
    ).toBeNull();
  });

  it("a credit note shows withholding and the amount payable with the sign of the credit", async () => {
    const inv = await sale();
    const credit = await creditNote(
      [{ toDocumentId: inv.id }],
      [{ taxType: "withholding", rate: "20" }],
    );
    await renderCreditNotePdf(orgA, credit.id, ["credit_note"]);
    expect(html()).toContain("<td>Credit total</td><td>EUR -124.00</td>");
    expect(html()).toContain("<td>Withholding</td><td>+20.00</td>");
    expect(html()).toContain("<td>Amount payable</td><td>EUR -104.00</td>");
  });

  it("a credit note shows other taxes as a credit", async () => {
    const inv = await sale();
    const credit = await creditNote(
      [{ toDocumentId: inv.id, amount: "124.00" }],
      [{ taxType: "stamp_duty", rate: "2" }],
    );
    await renderCreditNotePdf(orgA, credit.id, ["credit_note"]);
    expect(html()).toContain("<td>Other taxes</td><td>-2.00</td>");
  });

  it("a credit note over two invoices names both, sorted by number", async () => {
    const first = await sale();
    const second = await sale();
    const credit = await creditNote([
      { toDocumentId: second.id, amount: "49.60" },
      { toDocumentId: first.id, amount: "74.40" },
    ]);
    await renderCreditNotePdf(orgA, credit.id, ["credit_note"]);
    const numbers = [first.number, second.number].sort().join(", ");
    expect(html()).toContain(`Credits invoice: <strong>${numbers}</strong>`);
    // The credited invoice names no credit note.
    generatePdfMock.mockClear();
    await renderInvoicePdf(orgA, first.id, ["invoice"]);
    expect(html()).not.toContain("Credits invoice");
  });

  it("a unit prints as the word the old PDF printed", async () => {
    const hours = await sale({
      content: {
        mode: "computed",
        lines: [
          {
            name: "Work",
            quantity: "2.5",
            unitCode: "HUR",
            unitPrice: "10.00",
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
          },
        ],
      },
    });
    await renderInvoicePdf(orgA, hours.id, ["invoice"]);
    expect(html()).toContain("2.5000 hour");
    expect(html()).not.toContain("HUR");
  });

  it("a deleted document gives no PDF", async () => {
    const made = await sale({ issue: false });
    await db
      .update(documents)
      .set({ deletedAt: new Date() })
      .where(eq(documents.id, made.id));
    expect(await renderInvoicePdf(orgA, made.id, ["invoice"])).toBeNull();
  });

  it("the gate decides: with no kind on, the old tables are read", async () => {
    const made = await sale();
    expect(await renderInvoicePdf(orgA, made.id, [])).toBeNull();
  });
});
