import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { expenseCategories, users } from "@opentab/db/schema";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { createBill } from "@/lib/books";
import { asApp, createOrg } from "../books/writer-fixtures";
import { USER } from "../helpers/capability-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";

// What the expense form reads and writes beside saving: the bills a credit can
// lower, and the receipt. Each only ever
// reaches the caller's own organisation.

const h = vi.hoisted(() => ({
  session: null as unknown,
  db: undefined as unknown,
  keys: [] as string[],
  extract: vi.fn(),
}));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", async (original) => ({
  ...(await original<typeof import("@/lib/permissions")>()),
  authorizeSession: async () => h.session,
}));
vi.mock("@/lib/capabilities/core/context", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities/core/context")>()),
  contextForWeb: async () => {
    const { ctxFor } = await import("../helpers/capability-fixtures");
    const ctx = ctxFor(h.db as never);
    const { org } = h.session as { org: { id: string } };
    return { ...ctx, principal: { ...ctx.principal, orgId: org.id } };
  },
}));
vi.mock("@/lib/storage", async (original) => ({
  ...(await original<typeof import("@/lib/storage")>()),
  putObject: async (key: string) => void h.keys.push(key),
}));
vi.mock("@/lib/ai/settings", () => ({
  isReceiptExtractionEnabled: async () => true,
  getAiSettingsSecret: async () => ({ apiKey: "test-key", model: "m" }),
}));
vi.mock("@/lib/expenses/ai-extraction", () => ({
  extractReceiptData: h.extract,
}));

const { creditTargets } = await import("@/lib/expenses/credit-targets");
const { uploadReceipt } = await import("@/app/(app)/expenses/upload-actions");
const { addDocumentFile } = await import("@/app/(app)/expenses/bill-actions");

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;

const signIn = (orgId: string) => {
  h.session = {
    user: { id: "u1" },
    org: { id: orgId, countryCode: "GR" },
  };
};

const bill = (orgId: string, issueDate: string, number: string) =>
  asApp(db, orgId, (tx) =>
    createBill(tx, {
      document: {
        orgId,
        kind: "bill",
        origin: "manual",
        counterpartyName: "Acme",
        number,
        issueDate,
        currencyCode: "EUR",
        content: {
          mode: "computed",
          lines: [{ name: "Rent", quantity: "1", unitPrice: "100", taxes: [] }],
        },
      },
    }),
  ).then((made) => made.id);

const targets = (orgId: string, billId?: string) =>
  asApp(db, orgId, (tx) => creditTargets(tx, orgId, billId));

const upload = (text: string) => {
  const form = new FormData();
  form.set(
    "file",
    new File([`%PDF-1.4 ${text}`], `${text}.pdf`, { type: "application/pdf" }),
  );
  return uploadReceipt(form);
};

let oldest: string;
let theirs: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  h.db = db;
  setSharedDb(db);
  await db.insert(users).values({ id: USER, email: "u@x.test", name: "U" });
  org = await createOrg(db);
  other = await createOrg(db);
  oldest = await bill(org, "2020-01-01", "OLD-1");
  for (let i = 0; i < 100; i++) await bill(org, "2026-12-14", `N-${i}`);
  theirs = await bill(other, "2026-12-14", "THEIRS-1");
});
afterAll(() => teardown());

describe("the bills a supplier credit can lower", () => {
  it("lists the newest, and the named one also when it is older", async () => {
    expect(await targets(org)).toHaveLength(100);
    const named = await targets(org, oldest);
    expect(named).toHaveLength(101);
    expect(named.find((b) => b.id === oldest)).toMatchObject({
      left: "100.00",
    });
  });

  it("never reaches a bill of another organisation", async () => {
    const list = await targets(org, theirs);
    expect(list.map((b) => b.id)).not.toContain(theirs);
    expect((await targets(other)).map((b) => b.id)).toEqual([theirs]);
  });
});

describe("the receipt of an expense", () => {
  it("is read with the categories of the caller's organisation", async () => {
    await db.insert(expenseCategories).values([
      { orgId: org, code: "mine", name: "Mine", groupCode: "other" },
      { orgId: other, code: "theirs", name: "Theirs", groupCode: "other" },
    ] as never);
    h.extract.mockResolvedValue({
      vendorName: "Acme",
      categoryCode: "theirs",
      lineItems: [],
    });
    signIn(org);
    const read = await upload("read");
    expect(read).toMatchObject({
      ok: true,
      data: { extractedData: { vendorName: "Acme", categoryId: null } },
    });
    expect(h.extract.mock.calls[0][4]).toEqual([
      { code: "mine", name: "Mine" },
    ]);
    expect(h.keys.at(-1)?.startsWith(`${org}/`)).toBe(true);
  });

  it("is never attached to an expense of another organisation", async () => {
    h.extract.mockResolvedValue(null);
    signIn(org);
    const mine = await upload("mine");
    if (!mine.ok) throw new Error(mine.error.message);
    const { fileId } = mine.data;
    expect(await addDocumentFile({ documentId: theirs, fileId })).toMatchObject(
      { ok: false, error: { code: "not_found" } },
    );
    signIn(other);
    const [target] = await targets(org);
    expect(
      await addDocumentFile({ documentId: target.id, fileId }),
    ).toMatchObject({ ok: false });
  });

  it("is refused to a session without the permission", async () => {
    h.session = null;
    expect(await upload("none")).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });
});
