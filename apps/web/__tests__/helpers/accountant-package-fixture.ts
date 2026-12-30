import { mkdir, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { eq } from "drizzle-orm";
import {
  contacts,
  documentAttachments,
  documents,
  expenseAttachments,
  expenses,
  files,
  organisations,
  users,
} from "@opentab/db/schema";
import type { createTestDb } from "@opentab/db/test-utils";
import { seedSaleDocument } from "./sale-document-fixtures";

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

type SaleFields = NonNullable<Parameters<typeof seedSaleDocument>[2]>;

export async function seedInvoice(
  db: TestDb,
  org: { orgId: string; contactId: string },
  fields: SaleFields = {},
) {
  const id = await seedSaleDocument(db, org.orgId, {
    contactId: org.contactId,
    counterpartyName: "Client",
    number: `INV-${next()}`,
    ...fields,
  });
  return { id };
}

export async function attachToInvoice(
  db: TestDb,
  invoiceId: string,
  filePath: string,
  fileName = "scan.pdf",
  mimeType = "application/pdf",
) {
  const [{ orgId }] = await db
    .select({ orgId: documents.orgId })
    .from(documents)
    .where(eq(documents.id, invoiceId));
  const [file] = await db
    .insert(files)
    .values({
      orgId,
      storageKey: filePath,
      sha256: String(next()).padStart(64, "0"),
      mimeType,
      size: 10,
      originalName: fileName,
    })
    .returning();
  await db.insert(documentAttachments).values({
    orgId,
    documentId: invoiceId,
    fileId: file.id,
    provenance: "original",
  });
}

export async function seedCreditNote(
  db: TestDb,
  org: { orgId: string; contactId: string },
  fields: SaleFields = {},
) {
  return seedInvoice(db, org, {
    kind: "credit_note",
    number: `CN-${next()}`,
    issueDate: "2026-03-12",
    reason: "return",
    ...fields,
  });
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
