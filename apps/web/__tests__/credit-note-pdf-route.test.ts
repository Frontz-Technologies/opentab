import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { createOrg } from "./books/writer-fixtures";

const { dbHolder, getSessionMock, generatePdfMock } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
  getSessionMock: vi.fn(),
  generatePdfMock: vi.fn(),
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
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/invoicing/pdf", () => ({
  generatePdfFromHtml: generatePdfMock,
}));

import { GET } from "@/app/api/credit-notes/[id]/pdf/route";

const call = (id: string) =>
  GET(new Request("http://x"), { params: Promise.resolve({ id }) });

describe("GET /api/credit-notes/[id]/pdf", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let greek: string;
  let draft: string;
  let foreign: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgA = await createOrg(ctx.db);
    const orgB = await createOrg(ctx.db);
    const credit = (orgId: string, number: string | null, status = "issued") =>
      seedSaleDocument(ctx.db, orgId, {
        kind: "credit_note",
        number,
        status,
      });
    greek = await credit(orgA, "ΠΙΣ-0001");
    draft = await credit(orgA, null, "draft");
    foreign = await credit(orgB, "CN-B-1");
  });
  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    generatePdfMock.mockReset().mockResolvedValue(Buffer.from("%PDF-fake"));
    getSessionMock.mockReset().mockResolvedValue({ org: { id: orgA } });
  });

  it("401 without a session", async () => {
    getSessionMock.mockResolvedValue(null);
    const res = await call(greek);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
    expect(generatePdfMock).not.toHaveBeenCalled();
  });

  it("404 for an unknown id and for another organisation's credit note", async () => {
    for (const id of ["00000000-0000-4000-8000-000000000000", foreign]) {
      const res = await call(id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found" });
    }
    expect(generatePdfMock).not.toHaveBeenCalled();
  });

  it("500 with a requestId and no detail when the generator throws", async () => {
    generatePdfMock.mockRejectedValue(new Error("gotenberg down"));
    const res = await call(greek);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("PDF generation failed. Please try again.");
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(body)).not.toContain("gotenberg");
  });

  it("a Greek number is the encoded file name", async () => {
    const res = await call(greek);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    const header = res.headers.get("Content-Disposition") ?? "";
    expect(header).toContain(
      `filename*=UTF-8''${encodeURIComponent("ΠΙΣ-0001.pdf")}`,
    );
    expect(header).toMatch(/^[\x20-\x7e]*$/);
  });

  it("a draft is named draft-cn-<id8>.pdf", async () => {
    const res = await call(draft);
    expect(res.headers.get("Content-Disposition")).toBe(
      `attachment; filename="draft-cn-${draft.slice(0, 8)}.pdf"`,
    );
  });
});
