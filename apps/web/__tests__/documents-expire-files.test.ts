import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentAttachments,
  files,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { createDocument } from "./books/writer-fixtures";
import { seedOrg } from "./helpers/documents-fixtures";
import { storedRecord } from "./helpers/bill-matching-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { claimExpiredNotInvoiceFile } from "@/lib/documents/expire-files";
import { NOT_INVOICE_REASON } from "@/lib/documents/staged";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
});
afterAll(async () => teardown());

const LONG_AGO = new Date("2026-01-01T00:00:00Z");
const BEFORE = new Date("2026-06-01T00:00:00Z");

const expiredRow = (org: string) =>
  storedRecord(db, org, {
    source: INBOUND_DOCUMENT_SOURCE.MAILBOX,
    status: INBOUND_DOCUMENT_STATUS.IGNORED,
    ignoreReason: NOT_INVOICE_REASON,
    amount: null,
    updatedAt: LONG_AGO,
  });

/** A `file` row for the path, attached to a bill of the organisation. */
async function attach(org: string, path: string, sha: string) {
  const [file] = await db
    .insert(files)
    .values({
      orgId: org,
      storageKey: path,
      sha256: sha,
      mimeType: "application/pdf",
      size: 10,
      originalName: "a.pdf",
    })
    .returning();
  const documentId = await createDocument(db, org, "bill");
  await db.insert(documentAttachments).values({
    orgId: org,
    documentId,
    fileId: file.id,
    provenance: "original",
  });
}

describe("N-10: a file attached to a document is never expired", () => {
  it("claims an expired file nobody uses", async () => {
    const org = await seedOrg(db, "ex-free");
    const row = await expiredRow(org);
    expect(await claimExpiredNotInvoiceFile(org, BEFORE)).toEqual({
      id: row.id,
      filePath: row.filePath,
    });
  });

  it("leaves the file of a document attachment alone, and another organisation's attachment does not protect it", async () => {
    const org = await seedOrg(db, "ex-used");
    const other = await seedOrg(db, "ex-other");
    const row = await expiredRow(org);
    await attach(org, row.filePath!, "b".repeat(64));
    expect(await claimExpiredNotInvoiceFile(org, BEFORE)).toBeNull();
    const free = await expiredRow(other);
    // Same path stored for the other organisation: only its own org's rows count.
    await attach(org, free.filePath!, "c".repeat(64));
    expect(await claimExpiredNotInvoiceFile(other, BEFORE)).toMatchObject({
      id: free.id,
    });
  });
});
