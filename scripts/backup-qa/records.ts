import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  aiSettings,
  contacts,
  countryIntegrationCredentials,
  documents,
  expenseAttachments,
  expenses,
  invoices,
  orgMemberships,
} from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { encryptApiKey, decryptApiKey } from "../lib/ai/encryption";
import { encryptField, decryptField } from "../lib/country/crypto";
import { db } from "../lib/db";
import { pruneRecoveryPoints } from "../lib/jobs/backup/repository";
import { backupSet } from "../lib/jobs/backup/tools";

const invoiceNumber = "BACKUP-QA-001";
const documentNumber = "BACKUP-QA-DOC-001";
const expenseId = "34740d1f-6aec-42b8-a5d8-3ecd4b7849a6";
const attachmentBytes = Buffer.from(
  "%PDF-1.4\nSynthetic backup drill receipt\n",
);
const aiKey = "fixture-ai-credential";
const taxKey = "fixture-tax-credential";

async function seed(uploads: string) {
  const { auth } = await import("../lib/auth-server");
  const { user } = await auth.api.signUpEmail({
    body: {
      name: "Backup QA",
      email: "backup-qa@example.test",
      password: "DisposableBackupQA!374",
    },
  });
  const [member] = await db
    .select()
    .from(orgMemberships)
    .where(eq(orgMemberships.userId, user.id));
  assert.ok(member);
  const { orgId } = member;
  const [contact] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Example Customer" })
    .returning();
  await db.insert(invoices).values({
    orgId,
    contactId: contact.id,
    invoiceNumber,
    issueDate: "2026-01-02",
    contactName: contact.displayName,
    total: "24.80",
  });
  await db.insert(documents).values({
    orgId,
    kind: "invoice",
    direction: "sale",
    typeCode: "380",
    origin: "manual",
    issuer: "opentab",
    status: "issued",
    number: documentNumber,
    contactId: contact.id,
    counterpartyName: contact.displayName,
    issueDate: "2026-01-02",
    currencyCode: "EUR",
    exchangeRate: "1",
    amountsMode: "recorded",
    lineNetTotal: "20.00",
    taxExclusiveTotal: "20.00",
    vatTotal: "4.80",
    taxInclusiveTotal: "24.80",
    payableTotal: "24.80",
  });
  await db.insert(expenses).values({
    id: expenseId,
    orgId,
    expenseNumber: "BACKUP-EXPENSE-001",
    expenseDate: "2026-01-02",
  });
  // The uploads API preserves the suffix from such filenames on Linux and S3.
  const relativePath = `${orgId}/expenses/${expenseId}.receipt: copy`;
  const localPath = join(uploads, relativePath);
  await mkdir(dirname(localPath), { recursive: true });
  await writeFile(localPath, attachmentBytes);
  await db.insert(expenseAttachments).values({
    expenseId,
    filePath: relativePath,
    fileName: "synthetic-receipt.pdf",
    mimeType: "application/pdf",
    fileSize: attachmentBytes.length,
    fileHash: createHash("sha256").update(attachmentBytes).digest("hex"),
  });
  const key = encryptApiKey(aiKey);
  await db
    .insert(aiSettings)
    .values({ orgId, apiKeyEncrypted: key.encrypted, apiKeyIv: key.iv });
  await db.insert(countryIntegrationCredentials).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    configJson: { subscriptionKey: encryptField(taxKey) },
  });
  console.log(relativePath);
}

async function check() {
  const [invoice] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.invoiceNumber, invoiceNumber));
  const [document] = await db
    .select()
    .from(documents)
    .where(eq(documents.number, documentNumber));
  const [ai] = await db.select().from(aiSettings);
  const [tax] = await db.select().from(countryIntegrationCredentials);
  assert.equal(invoice?.total, "24.80");
  assert.equal(document?.payableTotal, "24.80");
  assert.ok(ai?.apiKeyEncrypted && ai.apiKeyIv);
  assert.ok(decryptApiKey(ai.apiKeyEncrypted, ai.apiKeyIv) === aiKey);
  const config = tax?.configJson as { subscriptionKey?: string } | undefined;
  assert.ok(
    config?.subscriptionKey && decryptField(config.subscriptionKey) === taxKey,
  );
  console.log(
    "Restored invoice, document and both encrypted credentials verified",
  );
}

const command = process.argv[2];
const result =
  command === "seed"
    ? seed(process.argv[3])
    : command === "prune"
      ? pruneRecoveryPoints(backupSet())
      : check();
result.then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Backup fixture failed",
    );
    process.exit(1);
  },
);
