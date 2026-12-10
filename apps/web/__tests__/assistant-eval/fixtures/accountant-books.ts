// Fictional data. The expected numbers are worked by hand in ../README.md.
import {
  documentFlags,
  expenseAttachments,
  expenseCategories,
  expenseGroups,
  organisations,
} from "@opentab/db/schema";
import {
  addContact,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS as CN,
  type TestDb,
} from "../../helpers/tool-catalogue-db";
import { seedExpense } from "../../helpers/documents-fixtures";
import {
  seedCreditNote,
  seedInvoice,
} from "../../helpers/accountant-package-fixture";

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
    countryCode: "GR",
    defaultCurrency: "EUR",
    taxSettings: {
      entityType: "freelancer",
      efkaCategory: 3,
      isFirstYear: false,
    },
  });
  const contactId = await addContact(db, ORG_BOOKS, "Nea Techni IKE");
  const org = { orgId: ORG_BOOKS, contactId };

  const invoice = (
    issueDate: string,
    amount: number,
    status: number,
    over: Parameters<typeof seedInvoice>[2] = {},
  ) =>
    seedInvoice(db, org, {
      issueDate,
      status,
      contactName: "Nea Techni IKE",
      subtotal: amount.toFixed(2),
      total: amount.toFixed(2),
      taxAmount: "0.00",
      balance: "0.00",
      ...over,
    });
  await invoice("2026-01-10", 4500, S.SENT);
  await invoice("2026-02-05", 2500, S.SENT);
  // Entered from elsewhere, no file: nothing to add, so not "missing".
  await invoice("2026-02-20", 1500, S.PAID, { origin: "external" });
  await invoice("2026-03-10", 2000, S.SENT);
  // Never counted: a draft.
  await invoice("2026-02-12", 1000, S.DRAFT);
  await seedCreditNote(db, org, {
    contactName: "Nea Techni IKE",
    issueDate: "2026-02-01",
    status: CN.PUBLISHED,
    subtotal: "500.00",
    total: "500.00",
    taxAmount: "0.00",
  });

  await db
    .insert(expenseGroups)
    .values({ code: "other", nameEn: "Other" })
    .onConflictDoNothing();
  const [category] = await db
    .insert(expenseCategories)
    .values({
      orgId: ORG_BOOKS,
      groupCode: "other",
      code: "other",
      name: "Other",
    })
    .returning();

  const expense = async (
    expenseDate: string,
    amount: number,
    over: {
      receipt?: boolean;
      category?: boolean;
      taxRate?: string;
      contactName?: string;
    } = {},
  ) => {
    const { receipt = true, category: hasCategory = true, ...rest } = over;
    const e = await seedExpense(db, ORG_BOOKS, {
      expenseDate,
      subtotal: amount.toFixed(2),
      total: amount.toFixed(2),
      taxAmount: "0.00",
      categoryId: hasCategory ? category.id : null,
      ...rest,
    });
    if (receipt) {
      await db.insert(expenseAttachments).values({
        expenseId: e.id,
        filePath: `${ORG_BOOKS}/${e.id}.pdf`,
        fileName: "receipt.pdf",
        mimeType: "application/pdf",
        fileSize: 1,
        fileHash: `hash-${e.id}`,
      });
    }
    return e;
  };
  await expense("2025-12-31", 999, { contactName: "Papyros Stationery" });
  await expense("2026-01-20", 400, { contactName: "Hellas Hosting" });
  const x1 = await expense("2026-02-03", 300, { contactName: "Kafe Anemos" });
  await expense("2026-02-10", 200, {
    receipt: false,
    contactName: "Kafe Anemos",
  });
  await expense("2026-02-14", 100, {
    taxRate: "0.00",
    contactName: "Fos Energy",
  });
  await expense("2026-02-18", 150, {
    category: false,
    contactName: "Taxi Express",
  });
  await expense("2026-03-14", 250, { contactName: "Hellas Hosting" });
  await expense("2026-03-15", 999, {
    receipt: false,
    contactName: "Papyros Stationery",
  });
  await db
    .insert(documentFlags)
    .values({ orgId: ORG_BOOKS, kind: "amount_mismatch", expenseId: x1.id });
}
