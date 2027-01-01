import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  aiSettings,
  contacts,
  countryIntegrationCredentials,
  documents,
  files,
  orgMemberships,
} from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { encryptApiKey, decryptApiKey } from "../lib/ai/encryption";
import { encryptField, decryptField } from "../lib/security/crypto";
import { db } from "../lib/db";
import { numberColumns } from "../lib/books/document-number";
import { pruneRecoveryPoints } from "../lib/backup/repository";
import { backupSet } from "../lib/backup/tools";

const documentNumber = "BACKUP-QA-DOC-001";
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
      country: "GR",
      currency: "EUR",
      timeZone: "Europe/Athens",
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
  await db.insert(documents).values({
    orgId,
    kind: "invoice",
    direction: "sale",
    typeCode: "380",
    origin: "manual",
    issuer: "opentab",
    status: "issued",
    ...numberColumns(documentNumber),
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
  const sha256 = createHash("sha256").update(attachmentBytes).digest("hex");
  const fileId = randomUUID();
  const relativePath = `${orgId}/files/${fileId}.pdf`;
  const localPath = join(uploads, relativePath);
  await mkdir(dirname(localPath), { recursive: true });
  await writeFile(localPath, attachmentBytes);
  await db.insert(files).values({
    id: fileId,
    orgId,
    storedAt: new Date(),
    storageKey: relativePath,
    originalName: "synthetic-receipt.pdf",
    mimeType: "application/pdf",
    size: attachmentBytes.length,
    sha256,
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
  const [document] = await db
    .select()
    .from(documents)
    .where(eq(documents.number, documentNumber));
  const [ai] = await db.select().from(aiSettings);
  const [tax] = await db.select().from(countryIntegrationCredentials);
  assert.equal(document?.payableTotal, "24.80");
  assert.ok(ai?.apiKeyEncrypted && ai.apiKeyIv);
  assert.ok(decryptApiKey(ai.apiKeyEncrypted, ai.apiKeyIv) === aiKey);
  const config = tax?.configJson as { subscriptionKey?: string } | undefined;
  assert.ok(
    config?.subscriptionKey && decryptField(config.subscriptionKey) === taxKey,
  );
  console.log("Restored document and both encrypted credentials verified");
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
