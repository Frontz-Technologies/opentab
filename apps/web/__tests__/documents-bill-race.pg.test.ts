/**
 * Two calls at once on the purchase side of the matching engine, on a real
 * PostgreSQL (PGlite has one connection). Runs only with TENANCY_PG=1 and
 * DATABASE_URL naming a migrated database; CI fails the file without TENANCY_PG.
 * Each call runs as opentab_app inside the organisation, like a request.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  contacts,
  documentAttachments,
  documents,
  files,
  inboxItems,
  organisations,
} from "@opentab/db/schema";
import type { TestDatabase } from "@opentab/db/test-utils";
import { asApp, createDocument } from "./books/writer-fixtures";
import { ARRIVING, storedRecord } from "./helpers/bill-matching-fixtures";

const enabled = process.env.TENANCY_PG === "1";

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));

import { db as appDb } from "@/lib/db";
import { applyReconciled } from "./helpers/apply-reconciled";
import { claimAndFill } from "@/lib/inbox/claim";
import { linkDocumentToBill } from "@/lib/inbox/link";
import { seedFile } from "./helpers/documents-fixtures";
import { testOrg } from "@opentab/db/test-utils";

const db = appDb as unknown as TestDatabase;
const orgs: string[] = [];

async function newOrg(): Promise<string> {
  const slug = `bill-race-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
    .returning({ id: organisations.id });
  orgs.push(org.id);
  return org.id;
}
const newBill = (org: string) =>
  createDocument(db, org, "bill", {
    counterpartyTaxId: "123456789",
    number: "INV-77",
    issueDate: "2026-03-10",
  });
const attachmentsOf = (org: string) =>
  db
    .select()
    .from(documentAttachments)
    .where(eq(documentAttachments.orgId, org));

describe.skipIf(!enabled)("purchase matching under two calls at once", () => {
  afterAll(async () => {
    if (orgs.length === 0) return;
    await db
      .delete(documentAttachments)
      .where(inArray(documentAttachments.orgId, orgs));
    await db.delete(inboxItems).where(inArray(inboxItems.orgId, orgs));
    await db.delete(files).where(inArray(files.orgId, orgs));
    await db.delete(documents).where(inArray(documents.orgId, orgs));
    await db.delete(contacts).where(inArray(contacts.orgId, orgs));
    await db.delete(organisations).where(inArray(organisations.id, orgs));
  });

  it("links one record to one of two bills, never both (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const org = await newOrg();
      const [a, b] = [await newBill(org), await newBill(org)];
      const row = await storedRecord(db, org);
      const results = await Promise.all(
        [a, b].map((id) =>
          asApp(db, org, (tx) =>
            claimAndFill(tx, org, row, id, "vat_number_amount"),
          ),
        ),
      );
      expect(results.filter((r) => r === "linked")).toHaveLength(1);
      expect(results.filter((r) => r === "lost")).toHaveLength(1);
      const [after] = await db
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.id, row.id));
      expect([a, b]).toContain(after.documentId);
      expect(await attachmentsOf(org)).toHaveLength(1);
    }
  });

  it("links the same record to the same bill twice as one link and one file (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const org = await newOrg();
      const id = await newBill(org);
      const row = await storedRecord(db, org);
      const results = await Promise.all(
        [0, 1].map(() =>
          asApp(db, org, (tx) =>
            linkDocumentToBill(tx, org, row, id, "vat_number_amount"),
          ),
        ),
      );
      expect(results).toEqual([true, true]);
      expect(await attachmentsOf(org)).toHaveLength(1);
      expect(
        await db.select().from(files).where(eq(files.orgId, org)),
      ).toHaveLength(1);
    }
  });

  it("two records with one file link to two bills with one stored file", async () => {
    for (let i = 0; i < 10; i += 1) {
      const org = await newOrg();
      const [a, b] = [await newBill(org), await newBill(org)];
      const sha = "c".repeat(64);
      const rows = [
        await storedRecord(db, org, {
          fileId: (
            await seedFile(db, org, { sha256: sha, storageKey: `r/${org}/1` })
          ).id,
        }),
        await storedRecord(db, org, {
          fileId: (
            await seedFile(db, org, { sha256: sha, storageKey: `r/${org}/2` })
          ).id,
        }),
      ];
      const results = await Promise.all(
        rows.map((row, k) =>
          asApp(db, org, (tx) =>
            linkDocumentToBill(tx, org, row, [a, b][k], "vat_number_amount"),
          ),
        ),
      );
      expect(results).toEqual([true, true]);
      expect(await attachmentsOf(org)).toHaveLength(2);
      expect(
        await db.select().from(files).where(eq(files.orgId, org)),
      ).toHaveLength(1);
    }
  });

  it("applyReconciled under the organisation's turn: one record, two bills, one link", async () => {
    const org = await newOrg();
    const [a, b] = [await newBill(org), await newBill(org)];
    const row = await storedRecord(db, org);
    const attempt = (id: string) =>
      applyReconciled(
        db as never,
        org,
        {
          entity: "expense",
          identity: { ...ARRIVING, rowId: row.id },
          insert: async () => ({ failed: "lost" as const }),
          link: async (tx, billId) => {
            const r = await claimAndFill(
              tx,
              org,
              row,
              billId,
              "vat_number_amount",
              {},
            );
            return r === "linked" ? billId : { failed: r };
          },
        },
        {
          idempotencyKey: `k-${id}`,
          resolve: { kind: "link", target: { type: "expense", id } },
        },
      );
    const results = await Promise.all([attempt(a), attempt(b)]);
    expect(results.filter((r) => r.kind === "linked")).toHaveLength(1);
    expect(results.filter((r) => r.kind === "changed")).toHaveLength(1);
    expect(await attachmentsOf(org)).toHaveLength(1);
  });
});
