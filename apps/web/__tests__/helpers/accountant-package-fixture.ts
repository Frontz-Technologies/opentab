import { mkdir, writeFile } from "fs/promises";
import { dirname, join } from "path";
import {
  contacts,
  creditNotes,
  expenseAttachments,
  expenses,
  invoiceAttachments,
  invoices,
  organisations,
  users,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import type { createTestDb } from "@opentab/db/test-utils";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

let counter = 0;
const next = () => ++counter;

export async function seedOrgWithUser(db: TestDb, slug: string) {
  const [org] = await db
    .insert(organisations)
    .values({ name: slug, slug, countryCode: "GR" })
    .returning();
  const [user] = await db
    .insert(users)
    .values({ id: `user-${slug}`, email: `${slug}@example.test`, name: slug })
    .returning();
  const [contact] = await db
    .insert(contacts)
    .values({ orgId: org.id, displayName: "Client" })
    .returning();
  return { orgId: org.id, userId: user.id, contactId: contact.id };
}

/** Writes a small stand-in file under the uploads directory. */
export async function writeUpload(
  uploadsDir: string,
  key: string,
  content: string,
) {
  const path = join(uploadsDir, key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

export async function seedInvoice(
  db: TestDb,
  org: { orgId: string; contactId: string },
  fields: Partial<typeof invoices.$inferInsert> = {},
) {
  const [invoice] = await db
    .insert(invoices)
    .values({
      orgId: org.orgId,
      contactId: org.contactId,
      contactName: "Client",
      invoiceNumber: `INV-${next()}`,
      issueDate: "2026-03-10",
      status: INVOICE_STATUS.SENT,
      ...fields,
    })
    .returning();
  return invoice;
}

export async function attachToInvoice(
  db: TestDb,
  invoiceId: string,
  filePath: string,
  fileName = "scan.pdf",
  mimeType = "application/pdf",
) {
  await db.insert(invoiceAttachments).values({
    invoiceId,
    filePath,
    fileName,
    mimeType,
    fileSize: 10,
    fileHash: `hash-${next()}`,
  });
}

export async function seedCreditNote(
  db: TestDb,
  org: { orgId: string; contactId: string },
  fields: Partial<typeof creditNotes.$inferInsert> = {},
) {
  const [note] = await db
    .insert(creditNotes)
    .values({
      orgId: org.orgId,
      contactId: org.contactId,
      contactName: "Client",
      creditNoteNumber: `CN-${next()}`,
      issueDate: "2026-03-12",
      status: CREDIT_NOTE_STATUS.PUBLISHED,
      reason: "return",
      ...fields,
    })
    .returning();
  return note;
}

export async function seedReceived(
  db: TestDb,
  orgId: string,
  fields: Partial<typeof expenses.$inferInsert> = {},
) {
  const [expense] = await db
    .insert(expenses)
    .values({
      orgId,
      expenseNumber: `EXP-${next()}`,
      expenseDate: "2026-03-15",
      contactName: "Supplier",
      supplierInvoiceNumber: `S-${next()}`,
      ...fields,
    })
    .returning();
  return expense;
}

export async function attachToExpense(
  db: TestDb,
  expenseId: string,
  filePath: string,
  fileName = "receipt.pdf",
  mimeType = "application/pdf",
) {
  await db.insert(expenseAttachments).values({
    expenseId,
    filePath,
    fileName,
    mimeType,
    fileSize: 10,
    fileHash: `hash-${next()}`,
  });
}
