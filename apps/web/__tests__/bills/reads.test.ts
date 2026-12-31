import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { expenseCategories } from "@opentab/db/schema";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { createBill } from "@/lib/books";
import { asApp, createOrg } from "../books/writer-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";

// What the expense form reads and writes beside saving: the bills a credit can
// lower, the panel for an expense the user has, and the receipt. Each only ever
// reaches the caller's own organisation.

const h = vi.hoisted(() => ({
  session: null as unknown,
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
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
  getFormatter: async () => ({ dateTime: (d: Date) => d.toISOString() }),
}));
vi.mock("@/lib/permissions", async (original) => ({
  ...(await original<typeof import("@/lib/permissions")>()),
  authorizeSession: async () => h.session,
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
const { findBillMatch } = await import("@/app/(app)/expenses/bill-match");
const { uploadReceipt, addReceiptToDocument } =
  await import("@/app/(app)/expenses/bill-receipt-actions");

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;

const signIn = (orgId: string) => {
  h.session = {
    user: { id: "u1" },
    org: { id: orgId, countryCode: "GR" },
  };
  return h.session as Parameters<typeof findBillMatch>[0];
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
  setSharedDb(db);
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

describe("the panel for an expense the user has", () => {
  const check = (number: string) => ({
    kind: "bill" as const,
    attemptId: "0b9e0c57-52c4-4a55-9a5a-0f2f4b6d1c22",
    contactId: null,
    supplierName: "Acme",
    supplierTaxId: "",
    number,
    issueDate: "2026-12-14",
    currencyCode: "EUR",
    pricesIncludeTax: false,
    receiptFields: [],
    lines: [{ quantity: "1", unitPrice: "100", taxRate: "0" }],
  });

  it("finds the same number of the caller's organisation only", async () => {
    const mine = await findBillMatch(signIn(other), check("THEIRS-1"));
    expect(mine?.items.map((i) => i.id)).toEqual([theirs]);
    const elsewhere = await findBillMatch(signIn(org), check("THEIRS-1"));
    expect((elsewhere?.items ?? []).map((i) => i.id)).not.toContain(theirs);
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
      extractedData: { vendorName: "Acme", categoryId: null },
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
    if (!mine.ok) throw new Error(mine.code);
    expect(
      await addReceiptToDocument({ documentId: theirs, fileId: mine.fileId }),
    ).toEqual({ ok: false, code: "notFound" });
    signIn(other);
    const [target] = await targets(org);
    expect(
      await addReceiptToDocument({
        documentId: target.id,
        fileId: mine.fileId,
      }),
    ).toMatchObject({ ok: false });
  });

  it("is refused to a session without the permission", async () => {
    h.session = null;
    expect(await upload("none")).toEqual({ ok: false, code: "forbidden" });
  });
});
