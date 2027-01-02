// Fictional data. The expected numbers are worked by hand in ../README.md.
import { numberColumns } from "@/lib/books";
import {
  documentFlags,
  documentLines,
  documentLineTaxes,
  documents,
  documentAttachments,
  expenseCategories,
  files,
  organisations,
} from "@opentab/db/schema";
import {
  addContact,
  INVOICE_STATUS as S,
  type TestDb,
} from "../../helpers/tool-catalogue-db";
import type { SaleStatus } from "../../helpers/sale-rows";
import { seedBill } from "../../helpers/purchase-view";

export const ORG_BOOKS = "77777777-7777-4777-8777-777777777777";

/**
 * A Greek freelancer (EFKA category 3, not the first year) who is not
 * VAT-registered: no VAT on invoices, expenses count at their full amount.
 */
export async function seedAccountantBooks(db: TestDb): Promise<void> {
  await db.insert(organisations).values({
    id: ORG_BOOKS,
    name: "Books",
    slug: "books",
    timeZone: "Europe/Athens",
    countryCode: "GR",
    defaultCurrency: "EUR",
    taxSettings: {
      entityType: "freelancer",
      efkaCategory: 3,
    },
  });
  const contactId = await addContact(db, ORG_BOOKS, "Nea Techni IKE");

  // The old sale rows as documents: one line, one VAT row at 0, no tax. The
  // old status numbers map to draft / issued; the open balance was zero, so
  // what was paid is the full total.
  let seq = 0;
  const saleDoc = async (
    kind: "invoice" | "credit_note",
    issueDate: string,
    amount: string,
    status: string,
    issuer: "opentab" | "external" = "opentab",
  ) => {
    seq += 1;
    const [doc] = await db
      .insert(documents)
      .values({
        orgId: ORG_BOOKS,
        kind,
        direction: "sale",
        typeCode: kind === "invoice" ? "380" : "381",
        origin: "manual",
        issuer,
        status,
        ...numberColumns(`${kind === "invoice" ? "BK" : "BKCN"}-${seq}`),
        contactId,
        counterpartyName: "Nea Techni IKE",
        issueDate,
        currencyCode: "EUR",
        exchangeRate: "1",
        amountsMode: "recorded",
        lineNetTotal: amount,
        taxExclusiveTotal: amount,
        vatTotal: "0.00",
        taxInclusiveTotal: amount,
        payableTotal: amount,
        paidTotal: status === "draft" ? "0.00" : amount,
        reason: kind === "credit_note" ? "return" : null,
      })
      .returning();
    const [line] = await db
      .insert(documentLines)
      .values({
        orgId: ORG_BOOKS,
        documentId: doc.id,
        position: 1,
        name: "Service",
        quantity: "1",
        unitPrice: amount,
        netAmount: amount,
      })
      .returning();
    await db.insert(documentLineTaxes).values({
      orgId: ORG_BOOKS,
      documentId: doc.id,
      lineId: line.id,
      taxType: "vat",
      categoryCode: "Z",
      rate: "0.0000",
      baseAmount: amount,
      amount: "0.00",
    });
  };
  const issued = (status: SaleStatus) =>
    status === S.DRAFT ? "draft" : "issued";
  const invoice = (
    issueDate: string,
    amount: number,
    status: SaleStatus,
    over: { origin?: "external" } = {},
  ) =>
    saleDoc(
      "invoice",
      issueDate,
      amount.toFixed(2),
      issued(status),
      over.origin === "external" ? "external" : "opentab",
    );
  await invoice("2026-01-10", 4500, S.SENT);
  await invoice("2026-02-05", 2500, S.SENT);
  // Entered from elsewhere, no file: nothing to add, so not "missing".
  await invoice("2026-02-20", 1500, S.PAID, { origin: "external" });
  await invoice("2026-03-10", 2000, S.SENT);
  // Never counted: a draft.
  await invoice("2026-02-12", 1000, S.DRAFT);
  // Published counts as issued.
  await saleDoc("credit_note", "2026-02-01", "500.00", "issued");

  const [category] = await db
    .insert(expenseCategories)
    .values({
      orgId: ORG_BOOKS,
      groupCode: "other",
      code: "other",
      name: "Other",
    })
    .returning();

  let fileNo = 0;
  const bill = async (
    expenseDate: string,
    amount: number,
    over: {
      receipt?: boolean;
      category?: boolean;
      taxRate?: string;
      contactName?: string;
    } = {},
  ) => {
    const {
      receipt = true,
      category: hasCategory = true,
      taxRate = "24.00",
      contactName,
    } = over;
    const made = await seedBill(db, ORG_BOOKS, {
      expenseDate,
      subtotal: amount.toFixed(2),
      total: amount.toFixed(2),
      taxAmount: "0.00",
      taxRate,
      contactName,
      supplierInvoiceNumber: null,
      categoryId: hasCategory ? category.id : null,
    });
    if (receipt) {
      fileNo += 1;
      const [file] = await db
        .insert(files)
        .values({
          storedAt: new Date(),
          orgId: ORG_BOOKS,
          storageKey: `${ORG_BOOKS}/${made.id}.pdf`,
          sha256: String(fileNo).padStart(64, "0"),
          mimeType: "application/pdf",
          size: 1,
          originalName: "receipt.pdf",
        })
        .returning();
      await db.insert(documentAttachments).values({
        orgId: ORG_BOOKS,
        documentId: made.id,
        fileId: file.id,
        provenance: "manual",
      });
    }
    return made;
  };
  await bill("2025-12-31", 999, { contactName: "Papyros Stationery" });
  await bill("2026-01-20", 400, { contactName: "Hellas Hosting" });
  const x1 = await bill("2026-02-03", 300, { contactName: "Kafe Anemos" });
  await bill("2026-02-10", 200, {
    receipt: false,
    contactName: "Kafe Anemos",
  });
  await bill("2026-02-14", 100, {
    taxRate: "0.00",
    contactName: "Fos Energy",
  });
  await bill("2026-02-18", 150, {
    category: false,
    contactName: "Taxi Express",
  });
  await bill("2026-03-14", 250, { contactName: "Hellas Hosting" });
  await bill("2026-03-15", 999, {
    receipt: false,
    contactName: "Papyros Stationery",
  });
  await db
    .insert(documentFlags)
    .values({ orgId: ORG_BOOKS, kind: "amount_mismatch", documentId: x1.id });
}
