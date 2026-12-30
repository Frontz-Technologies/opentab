import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  INVOICE_STATUS,
} from "@opentab/db/schema";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));

import { GET } from "@/app/api/invoices/[id]/activity.csv/route";

const call = (id: string) =>
  GET(new Request("http://x"), { params: Promise.resolve({ id }) });

describe("GET /api/invoices/[id]/activity.csv", () => {
  let teardown: () => Promise<void>;
  let asciiId: string;
  let greekId: string;
  let draftId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const db = ctx.db;
    const [org] = await db
      .insert(organisations)
      .values({ name: "csv-a", slug: "csv-a", countryCode: "GR" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ orgId: org.id, displayName: "Client" })
      .returning();
    const mkInvoice = async (invoiceNumber: string | null, status: number) =>
      (
        await db
          .insert(invoices)
          .values({
            orgId: org.id,
            contactId: contact.id,
            contactName: "Client",
            invoiceNumber,
            issueDate: "2026-04-25",
            status,
          })
          .returning()
      )[0].id;
    asciiId = await mkInvoice("INV-0001", INVOICE_STATUS.SENT);
    greekId = await mkInvoice("ΤΙΜ-0001", INVOICE_STATUS.SENT);
    draftId = await mkInvoice(null, INVOICE_STATUS.DRAFT);
    getSessionMock.mockResolvedValue({ org: { id: org.id } });
  });

  afterAll(async () => {
    await teardown();
  });

  it("keeps the same file name for an ASCII number", async () => {
    const res = await call(asciiId);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toBe(
      `attachment; filename="activity-INV-0001.csv"`,
    );
  });

  it("sends an encoded header for a Greek number", async () => {
    const res = await call(greekId);
    expect(res.status).toBe(200);
    const header = res.headers.get("Content-Disposition") ?? "";
    expect(header).toContain("filename=");
    expect(header).toContain(
      `filename*=UTF-8''activity-${encodeURIComponent("ΤΙΜ-0001")}.csv`,
    );
    expect(header).toMatch(/^[\x20-\x7e]*$/);
  });

  it("names a draft draft-<id8> instead of null", async () => {
    const res = await call(draftId);
    expect(res.headers.get("Content-Disposition")).toBe(
      `attachment; filename="activity-draft-${draftId.slice(0, 8)}.csv"`,
    );
  });
});
