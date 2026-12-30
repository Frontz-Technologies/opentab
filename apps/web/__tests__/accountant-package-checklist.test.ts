import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags, inboundDocuments } from "@opentab/db/schema";
import {
  attachToDocument,
  seedCreditNote,
  seedInvoice,
  seedOrgWithUser,
  seedReceived,
} from "./helpers/accountant-package-fixture";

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

import { getMonthChecklist } from "@/lib/accountant-package";
import { seedBill } from "./helpers/purchase-view";

const PERIOD = "2026-03";

describe("getMonthChecklist", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let other: Awaited<ReturnType<typeof seedOrgWithUser>>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    org = await seedOrgWithUser(db, "check-a");
    other = await seedOrgWithUser(db, "check-b");

    await seedInvoice(db, org, { counterpartyName: "Own" });
    await seedInvoice(db, org, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
      counterpartyName: "NoFile",
      number: "EXT-9",
    });
    await seedCreditNote(db, org);
    await seedInvoice(db, org, { issueDate: "2026-05-01" });
    const received = await seedReceived(db, org.orgId, {
      contactName: "Has file",
    });
    await attachToDocument(db, received.id, `${org.orgId}/expenses/x.pdf`);
    // A bill: the to-dos of purchases are read from documents.
    await seedBill(db, org.orgId, {
      contactName: "No receipt",
      expenseDate: "2026-03-15",
    });

    await seedInvoice(db, other, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    await seedReceived(db, other.orgId);
  });

  afterAll(async () => {
    await teardown();
  });

  it("counts documents, lists missing files and filters duplicate kinds", async () => {
    const checklist = await getMonthChecklist(org.orgId, PERIOD);

    expect(checklist.counts).toMatchObject({
      issued: 3,
      received: 2,
      missing: 1,
      unavailable: 1,
    });
    expect(checklist.missing.map((m) => m.counterparty)).toEqual([
      "No receipt",
    ]);
    const kinds = checklist.exceptions.map((e) => e.kind);
    expect(kinds).not.toContain("issued_missing_pdf");
    expect(kinds).not.toContain("expense_missing_receipt");
    expect(kinds).not.toContain("received_missing_pdf");
    expect(kinds).toContain("expense_missing_category");
  });

  it("returns nothing from another org", async () => {
    const checklist = await getMonthChecklist(other.orgId, "2026-06");
    expect(checklist.counts).toMatchObject({
      issued: 0,
      received: 0,
      missing: 0,
      unavailable: 0,
      unmatched: 0,
    });
    expect(checklist.missing).toEqual([]);
  });

  it("lists only open flags of documents in the month", async () => {
    const flagOrg = await seedOrgWithUser(db, "check-flags");
    const inMonth = await seedReceived(db, flagOrg.orgId);
    const otherMonth = await seedReceived(db, flagOrg.orgId, {
      expenseDate: "2026-05-02",
    });
    await db.insert(documentFlags).values([
      {
        orgId: flagOrg.orgId,
        kind: "possible_duplicate",
        documentId: inMonth.id,
      },
      {
        orgId: flagOrg.orgId,
        kind: "possible_duplicate",
        documentId: otherMonth.id,
      },
    ]);
    const inv = await seedInvoice(db, flagOrg, { issueDate: "2026-03-09" });
    const oldInv = await seedInvoice(db, flagOrg, { issueDate: "2026-01-09" });
    const src = (n: string, issueDate: string) => ({
      direction: "purchase" as const,
      orgId: flagOrg.orgId,
      countryCode: "GR",
      kind: "invoice",
      source: "mailbox",
      externalRef: n,
      issueDate,
      status: 2,
    });
    const [srcIn, srcOut] = await db
      .insert(inboundDocuments)
      .values([src("f-in", "2026-03-04"), src("f-out", "2026-02-04")])
      .returning();
    await db.insert(documentFlags).values([
      { orgId: flagOrg.orgId, kind: "possible_duplicate", documentId: inv.id },
      {
        orgId: flagOrg.orgId,
        kind: "possible_duplicate",
        documentId: oldInv.id,
      },
      {
        orgId: flagOrg.orgId,
        kind: "possible_duplicate",
        inboundDocumentId: srcIn.id,
      },
      {
        orgId: flagOrg.orgId,
        kind: "possible_duplicate",
        inboundDocumentId: srcOut.id,
      },
    ]);
    const checklist = await getMonthChecklist(flagOrg.orgId, PERIOD);
    const flags = checklist.exceptions.filter((e) => e.kind === "open_flag");
    expect(
      flags
        .map((f) => f.expenseId ?? f.invoiceId ?? f.inboundDocumentId)
        .sort(),
    ).toEqual([inMonth.id, inv.id, srcIn.id].sort());
  });
});
