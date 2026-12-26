/**
 * Two fetched files for one sale at once, on a real PostgreSQL (PGlite has one
 * connection). Runs only with TENANCY_PG=1 and DATABASE_URL naming a migrated
 * database; CI fails the file without TENANCY_PG.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  contacts,
  documentAttachments,
  documents,
  files,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  organisations,
} from "@opentab/db/schema";
import type { TestDatabase } from "@opentab/db/test-utils";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { storedRow } from "./helpers/documents-fixtures";

const enabled = process.env.TENANCY_PG === "1";

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(
    async (orgId: string, sha: string) => `${orgId}/sources/${sha}.pdf`,
  ),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));

import { db as appDb } from "@/lib/db";
import { storeAndAttachFile } from "@/lib/documents";

const db = appDb as unknown as TestDatabase;
const SALES = ["invoice", "credit_note"] as const;
const BYTES = Buffer.from("%PDF-1.4 a sale, twice");
const orgs: string[] = [];

async function newOrg(): Promise<string> {
  const slug = `sale-attach-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values({ name: slug, slug, countryCode: "GR" })
    .returning({ id: organisations.id });
  orgs.push(org.id);
  return org.id;
}
const linkedRow = (org: string, documentId: string) =>
  storedRow(db, org, {
    direction: "sale",
    documentId,
    status: INBOUND_DOCUMENT_STATUS.MATCHED,
    filePath: null,
  });
const store = (org: string, rowId: string) =>
  storeAndAttachFile(
    org,
    rowId,
    BYTES,
    "a.pdf",
    "application/pdf",
    false,
    SALES,
  );
const attachmentsOf = (org: string) =>
  db
    .select()
    .from(documentAttachments)
    .where(eq(documentAttachments.orgId, org));

describe.skipIf(!enabled)(
  "a fetched file for a sale under two calls at once",
  () => {
    afterAll(async () => {
      if (orgs.length === 0) return;
      await db
        .delete(documentAttachments)
        .where(inArray(documentAttachments.orgId, orgs));
      await db
        .delete(inboundDocuments)
        .where(inArray(inboundDocuments.orgId, orgs));
      await db.delete(files).where(inArray(files.orgId, orgs));
      await db.delete(documents).where(inArray(documents.orgId, orgs));
      await db.delete(contacts).where(inArray(contacts.orgId, orgs));
      await db.delete(organisations).where(inArray(organisations.id, orgs));
    });

    it("attaches the file of one row once when it runs twice at once (10 rounds)", async () => {
      for (let i = 0; i < 10; i += 1) {
        const org = await newOrg();
        const sale = await seedSaleDocument(db, org);
        const row = await linkedRow(org, sale);
        const results = await Promise.all([
          store(org, row.id),
          store(org, row.id),
        ]);
        expect(results.filter((r) => r === "attached")).toHaveLength(1);
        expect(results.filter((r) => r === "already_has_file")).toHaveLength(1);
        expect(await attachmentsOf(org)).toHaveLength(1);
      }
    });

    it("attaches one file when two rows are linked to the same sale (10 rounds)", async () => {
      for (let i = 0; i < 10; i += 1) {
        const org = await newOrg();
        const sale = await seedSaleDocument(db, org);
        const rows = [await linkedRow(org, sale), await linkedRow(org, sale)];
        const results = await Promise.all(rows.map((r) => store(org, r.id)));
        expect(results.filter((r) => r === "attached")).toHaveLength(1);
        expect(results.filter((r) => r === "skipped_user_file")).toHaveLength(
          1,
        );
        expect(await attachmentsOf(org)).toHaveLength(1);
      }
    });
  },
);
