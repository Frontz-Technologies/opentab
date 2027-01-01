import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { eq } from "drizzle-orm";
import { activities, documents } from "@opentab/db/schema";
import { createDocument, createOrg } from "./books/writer-fixtures";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));

import { GET } from "@/app/api/documents/[id]/activity.csv/route";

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

const signedIn = (org: string) =>
  getSessionMock.mockResolvedValue({ org: { id: org }, user: { id: "u" } });

const call = (org: string, id: string): Promise<Response> => {
  signedIn(org);
  return GET(new Request("http://x"), { params: Promise.resolve({ id }) });
};

describe.each(["invoice", "credit_note"] as const)(
  "activity file of a %s in document",
  (kind) => {
    it("lists the actions of the document, named by its number", async () => {
      const id = await createDocument(db, orgA, kind);
      await db.insert(activities).values([
        { orgId: orgA, entityType: "document", entityId: id, type: "issued" },
        // The same id under the old entity type, and another organisation's row.
        { orgId: orgA, entityType: kind, entityId: id, type: "old_row" },
        { orgId: orgB, entityType: "document", entityId: id, type: "b_row" },
      ]);
      const res = await call(orgA, id);
      expect(res.status).toBe(200);
      const csv = await res.text();
      expect(csv).toContain("issued");
      expect(csv).not.toContain("old_row");
      expect(csv).not.toContain("b_row");
    });

    it("writes the whole file as CSV", async () => {
      const id = await createDocument(db, orgA, kind);
      await db.insert(activities).values({
        orgId: orgA,
        entityType: "document",
        entityId: id,
        type: "issued",
        payload: { note: "a, b" },
        createdAt: new Date("2026-03-04T05:06:07.000Z"),
      });
      const res = await call(orgA, id);
      expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
      expect(await res.text()).toMatchInlineSnapshot(`
      "timestamp_iso,actor_email,actor_kind,type,payload_json
      2026-03-04T05:06:07.000Z,,system,issued,"{""note"":""a, b""}"
      "
    `);
    });

    it("answers 401 without a session", async () => {
      getSessionMock.mockResolvedValue(null);
      const res = await GET(new Request("http://x"), {
        params: Promise.resolve({ id: await createDocument(db, orgA, kind) }),
      });
      expect(res.status).toBe(401);
    });

    it("names the file by a Greek number, and by the id of a draft", async () => {
      const numbered = await createDocument(db, orgA, kind, {
        number: "ΤΙΜ-0007",
      });
      const header =
        (await call(orgA, numbered)).headers.get("Content-Disposition") ?? "";
      expect(header).toContain(
        `filename*=UTF-8''${encodeURIComponent("activity-ΤΙΜ-0007.csv")}`,
      );
      expect(header).toMatch(/^[\x20-\x7e]*$/);

      const draft = await createDocument(db, orgA, kind, {
        status: "draft",
        number: null,
      });
      const prefix = kind === "invoice" ? "draft" : "draft-cn";
      expect((await call(orgA, draft)).headers.get("Content-Disposition")).toBe(
        `attachment; filename="activity-${prefix}-${draft.slice(0, 8)}.csv"`,
      );
    });

    it("another organisation gets 404 for it", async () => {
      const id = await createDocument(db, orgA, kind);
      expect((await call(orgB, id)).status).toBe(404);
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
      expect((await call(orgA, id)).status).toBe(404);
    });
  },
);

it.each(["debit_note", "quote", "bill"] as const)(
  "a %s has no activity file",
  async (kind) => {
    const id = await createDocument(db, orgA, kind);
    expect((await call(orgA, id)).status).toBe(404);
  },
);
