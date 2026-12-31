import { mkdir, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { eq } from "drizzle-orm";
import {
  contacts,
  documentAttachments,
  documents,
  files,
  organisations,
  users,
} from "@opentab/db/schema";
import type { createTestDb } from "@opentab/db/test-utils";
import { seedBill, type TypedPurchase } from "./purchase-view";
import { seedSaleDocument } from "./sale-document-fixtures";
import { testOrg } from "@opentab/db/test-utils";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

let counter = 0;
const next = () => ++counter;

export async function seedOrgWithUser(db: TestDb, slug: string) {
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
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

export async function attachToDocument(
  db: TestDb,
  documentId: string,
  filePath: string,
  fileName = "scan.pdf",
  mimeType = "application/pdf",
) {
  const [{ orgId }] = await db
    .select({ orgId: documents.orgId })
    .from(documents)
    .where(eq(documents.id, documentId));
  const [file] = await db
    .insert(files)
    .values({
      storedAt: new Date(),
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
    documentId,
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

/** A booked bill of the month the package tests look at. */
export async function seedReceived(
  db: TestDb,
  orgId: string,
  fields: TypedPurchase = {},
) {
  return seedBill(db, orgId, {
    expenseDate: "2026-03-15",
    contactName: "Supplier",
    supplierInvoiceNumber: `S-${next()}`,
    ...fields,
  });
}
