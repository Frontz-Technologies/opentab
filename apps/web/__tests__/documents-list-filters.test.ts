import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { allDocuments } from "./helpers/all-documents";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  documentAttachments,
  files,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { insertInvoices } from "./helpers/sale-rows";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

describe("document list rows and badges", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let linkedExpenseId: string;
  let uploadedExpenseId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "lf-a");
    otherOrgId = await seedOrg(ctx.db, "lf-b");
    const db = ctx.db;

    const [contact] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    const linked = await seedBill(db, orgId, {
      expenseDate: "2026-02-10",
      fromTaxOffice: true,
    });
    linkedExpenseId = linked.id;
    const uploaded = await seedBill(db, orgId, {
      expenseDate: "2026-03-10",
    });
    uploadedExpenseId = uploaded.id;
    const [file] = await db
      .insert(files)
      .values({
        storedAt: new Date(),
        orgId,
        storageKey: "x/receipt.pdf",
        originalName: "receipt.pdf",
        mimeType: "application/pdf",
        size: 10,
        sha256: "a".repeat(64),
      })
      .returning();
    await db.insert(documentAttachments).values({
      orgId,
      documentId: uploaded.id,
      fileId: file.id,
      provenance: "manual",
    });
    await insertInvoices(db, [
      {
        orgId,
        contactId: contact.id,
        contactName: "Client",
        issueDate: "2026-03-05",
        external: false,
      },
      {
        orgId,
        contactId: contact.id,
        contactName: "Client",
        issueDate: "2026-01-05",
        external: true,
      },
    ]);
    const base = { kind: "bill" as const, amount: "10.00" };
    await db.insert(inboxItems).values([
      {
        direction: "purchase",
        ...base,
        orgId,
        externalRef: "M1",
        source: "mydata_received",
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: linked.id,
        issueDate: "2026-02-10",
      },
      {
        direction: "purchase",
        ...base,
        orgId,
        externalRef: "T1",
        source: "mydata_transmitted",
        issueDate: "2026-03-01",
      },
      {
        direction: "purchase",
        ...base,
        orgId,
        externalRef: "R1",
        source: "mailbox",
        issueDate: "2026-03-02",
      },
      // Ignored rows are not documents.
      {
        direction: "purchase",
        ...base,
        orgId,
        externalRef: "I1",
        source: "mailbox",
        status: INBOX_ITEM_STATUS.IGNORED,
        issueDate: "2026-03-03",
      },
    ]);
    await seedBill(db, otherOrgId, { expenseDate: "2026-03-10" });
  });
  afterAll(async () => teardown());

  it("lists each document once, without ignored source rows", async () => {
    // 2 expenses + 2 invoices + 2 unlinked source rows (T1, R1)
    expect(await allDocuments(orgId)).toHaveLength(6);
  });

  it("never lists another org's rows", async () => {
    const rows = await allDocuments(otherOrgId);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe(uploadedExpenseId);
  });

  it("derives the badges per document", async () => {
    const rows = await allDocuments(orgId);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(linkedExpenseId)?.badges).toEqual(["mydata"]);
    expect(byId.get(uploadedExpenseId)?.badges).toEqual(["upload"]);
    const invoiceBadges = rows
      .filter((r) => r.type === "invoice")
      .map((r) => r.badges);
    expect(invoiceBadges).toContainEqual(["opentab"]);
    expect(invoiceBadges).toContainEqual([]);
    const sources = rows.filter((r) => r.type === "source");
    expect(sources.map((r) => r.badges).sort()).toEqual([
      ["email"],
      ["mydata"],
    ]);
  });
});
