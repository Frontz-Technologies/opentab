import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  documentAttachments,
  files,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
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

import { countDocuments, listDocuments } from "@/lib/documents";

describe("listDocuments filters, count and badges", () => {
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
    const base = { countryCode: "GR", kind: "invoice", amount: "10.00" };
    await db.insert(inboundDocuments).values([
      {
        direction: "purchase",
        ...base,
        orgId,
        externalRef: "M1",
        source: "mydata_received",
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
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
        status: INBOUND_DOCUMENT_STATUS.IGNORED,
        issueDate: "2026-03-03",
      },
    ]);
    await seedBill(db, otherOrgId, { expenseDate: "2026-03-10" });
  });
  afterAll(async () => teardown());

  const total = () => countDocuments(orgId);

  it("counts what the unfiltered list returns", async () => {
    const rows = await listDocuments(orgId);
    // 2 expenses + 2 invoices + 2 unlinked source rows (T1, R1)
    expect(rows).toHaveLength(6);
    expect(await total()).toBe(6);
  });

  it("filters by direction and keeps the count in step", async () => {
    const issued = await listDocuments(orgId, { direction: "issued" });
    expect(issued.map((r) => r.type).sort()).toEqual([
      "invoice",
      "invoice",
      "source",
    ]);
    expect(await countDocuments(orgId, { direction: "issued" })).toBe(3);

    const received = await listDocuments(orgId, { direction: "received" });
    expect(received.map((r) => r.type).sort()).toEqual([
      "expense",
      "expense",
      "source",
    ]);
    expect(await countDocuments(orgId, { direction: "received" })).toBe(3);
  });

  it("filters by date range, inclusive, with the same count", async () => {
    const period = { from: "2026-03-01", to: "2026-03-05" };
    const rows = await listDocuments(orgId, { period });
    expect(
      rows.every(
        (r) => (r.date ?? "") >= "2026-03-01" && (r.date ?? "") <= "2026-03-05",
      ),
    ).toBe(true);
    expect(rows).toHaveLength(3);
    expect(await countDocuments(orgId, { period })).toBe(3);
    expect(await countDocuments(orgId, { direction: "issued", period })).toBe(
      2,
    );
  });

  it("pages a filtered list without gaps", async () => {
    const filters = { direction: "received" as const };
    const first = await listDocuments(orgId, { ...filters, limit: 2 });
    const second = await listDocuments(orgId, {
      ...filters,
      limit: 2,
      offset: 2,
    });
    const keys = [...first, ...second].map((r) => `${r.type}:${r.id}`);
    expect(new Set(keys).size).toBe(3);
  });

  it("never counts or lists another org's rows", async () => {
    expect(await countDocuments(otherOrgId)).toBe(1);
    const rows = await listDocuments(otherOrgId);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe(uploadedExpenseId);
  });

  it("derives the badges per document", async () => {
    const rows = await listDocuments(orgId);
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
