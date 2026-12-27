import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { eq } from "drizzle-orm";
import { activities, documents } from "@opentab/db/schema";
import { createDocument, createOrg } from "./books/writer-fixtures";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/documents", () => ({
  DOCUMENT_READ_KINDS: ["invoice", "credit_note"],
}));

import { GET as invoiceCsv } from "@/app/api/invoices/[id]/activity.csv/route";
import { GET as creditCsv } from "@/app/api/credit-notes/[id]/activity.csv/route";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
  orgA = await createOrg(db);
  orgB = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const call = (
  route: typeof invoiceCsv,
  org: string,
  id: string,
): Promise<Response> => {
  getSessionMock.mockResolvedValue({ org: { id: org } });
  return route(new Request("http://x"), { params: Promise.resolve({ id }) });
};

describe.each([
  ["invoice", invoiceCsv],
  ["credit_note", creditCsv],
] as const)("activity file of a %s in document", (kind, route) => {
  it("lists the actions of the document, named by its number", async () => {
    const id = await createDocument(db, orgA, kind);
    await db.insert(activities).values([
      { orgId: orgA, entityType: "document", entityId: id, type: "issued" },
      // The same id under the old entity type, and another organisation's row.
      { orgId: orgA, entityType: kind, entityId: id, type: "old_row" },
      { orgId: orgB, entityType: "document", entityId: id, type: "b_row" },
    ]);
    const res = await call(route, orgA, id);
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toContain("issued");
    expect(csv).not.toContain("old_row");
    expect(csv).not.toContain("b_row");
  });

  it("another organisation gets 404 for it", async () => {
    const id = await createDocument(db, orgA, kind);
    expect((await call(route, orgB, id)).status).toBe(404);
  });

  it("a deleted document gets 404, like its PDF", async () => {
    const id = await createDocument(db, orgA, kind, {
      status: "draft",
      number: null,
    });
    await db
      .update(documents)
      .set({ deletedAt: new Date() })
      .where(eq(documents.id, id));
    expect((await call(route, orgA, id)).status).toBe(404);
  });

  it("a document of the other kind gets 404", async () => {
    const other = await createDocument(
      db,
      orgA,
      kind === "invoice" ? "credit_note" : "invoice",
    );
    expect((await call(route, orgA, other)).status).toBe(404);
  });
});
