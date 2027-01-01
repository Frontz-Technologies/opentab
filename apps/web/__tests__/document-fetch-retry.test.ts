import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  auditEvents,
  inboxItems,
  INBOX_ITEM_STATUS,
  type InboxItemPdfState,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, sessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  sessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: sessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { createBill } from "@/lib/books";
import { registry } from "@/lib/capabilities";
import { getPdfStateForExpense, retryPdfFetch } from "@/lib/document-fetch";
import { retryPdfFetchAction } from "../app/(app)/expenses/[id]/pdf-fetch-actions";

describe("retry and status of a PDF fetch", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;
  let n = 0;
  const db = () => dbHolder.current;
  const billOf = (orgId: string) => ({
    orgId,
    kind: "bill" as const,
    origin: "manual" as const,
    counterpartyName: "Acme",
    issueDate: "2026-12-14",
    currencyCode: "EUR",
    content: {
      mode: "computed" as const,
      lines: [{ name: "Rent", quantity: "1", unitPrice: "100", taxes: [] }],
    },
  });

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgA = await seedOrg(ctx.db, "retry-a");
    orgB = await seedOrg(ctx.db, "retry-b");
  });
  afterAll(async () => {
    await teardown();
  });

  async function failedDoc(orgId: string, state: InboxItemPdfState = "failed") {
    n += 1;
    const expense = await createBill(db(), {
      document: billOf(orgId),
    });
    const [doc] = await db()
      .insert(inboxItems)
      .values({
        direction: "purchase",
        source: "mydata_received" as const,
        orgId,
        kind: "bill",
        externalRef: `6000${n}`,
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: expense.id,
        pdfState: state,
        pdfReason: "timeout",
        pdfAttempts: 5,
        pdfHost: "p.example",
      })
      .returning();
    return { doc, expense };
  }
  const row = async (id: string) =>
    (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

  it("is an action on one record, so the registry checks its id", () => {
    expect(
      registry.entities.find((e) => e.name === "document_pdf")?.singleton,
    ).toBe(false);
  });

  it("reads the state for an expense, only in its own org", async () => {
    const { doc, expense } = await failedDoc(orgA);
    expect(await getPdfStateForExpense(orgA, expense.id)).toEqual({
      documentId: doc.id,
      state: "failed",
      reason: "timeout",
      host: "p.example",
    });
    expect(await getPdfStateForExpense(orgB, expense.id)).toBeNull();
    expect(await getPdfStateForExpense(orgA, "nope")).toBeNull();
  });

  it("resets a failed document, and only that", async () => {
    const failed = await failedDoc(orgA);
    const unavailable = await failedDoc(orgA, "unavailable");
    expect(await retryPdfFetch(db(), orgA, failed.doc.id)).toBe(true);
    expect(await row(failed.doc.id)).toMatchObject({
      pdfState: "pending",
      pdfAttempts: 0,
      pdfNextAttemptAt: null,
    });
    expect(await retryPdfFetch(db(), orgA, unavailable.doc.id)).toBe(false);
    expect(await row(unavailable.doc.id)).toMatchObject({
      pdfState: "unavailable",
    });
  });

  it("succeeds when the document is already waiting, as in a second tab", async () => {
    const { doc } = await failedDoc(orgA);
    expect(await retryPdfFetch(db(), orgA, doc.id)).toBe(true);
    expect(await retryPdfFetch(db(), orgA, doc.id)).toBe(true);
    expect(await row(doc.id)).toMatchObject({
      pdfState: "pending",
      pdfAttempts: 0,
    });
    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: orgA },
      role: "owner",
    });
    expect(await retryPdfFetchAction({ id: doc.id })).toMatchObject({
      ok: true,
    });
    expect(await retryPdfFetch(db(), orgB, doc.id)).toBe(false);
  });

  it("refuses another organisation and a bad id", async () => {
    const { doc } = await failedDoc(orgA);
    expect(await retryPdfFetch(db(), orgB, doc.id)).toBe(false);
    expect(await retryPdfFetch(db(), orgA, "not-a-uuid")).toBe(false);
    expect((await row(doc.id)).pdfState).toBe("failed");
  });

  it("the action needs a session, a role of owner or admin, and a uuid", async () => {
    const { doc } = await failedDoc(orgA);
    sessionMock.mockResolvedValue(null);
    await expect(retryPdfFetchAction({ id: doc.id })).rejects.toThrow();

    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: orgA },
      role: "member",
    });
    expect(await retryPdfFetchAction({ id: doc.id })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: orgA },
      role: "owner",
    });
    expect(await retryPdfFetchAction({ id: "x" })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect((await row(doc.id)).pdfState).toBe("failed");

    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: orgB },
      role: "owner",
    });
    expect(await retryPdfFetchAction({ id: doc.id })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      org: { id: orgA },
      role: "admin",
    });
    expect(await retryPdfFetchAction({ id: doc.id })).toMatchObject({
      ok: true,
    });
    expect(
      await db()
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.outcome, "ok")),
    ).toContainEqual(
      expect.objectContaining({
        capability: "retry_document_pdf",
        orgId: orgA,
        entityId: doc.id,
      }),
    );
    expect((await row(doc.id)).pdfState).toBe("pending");
  });
});
