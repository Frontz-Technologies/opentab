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
import { createBill, createDocument, type NewDocument } from "@/lib/books";
import { asApp, createOrg } from "../books/writer-fixtures";

const h = vi.hoisted(() => ({
  db: null as unknown,
  session: null as unknown,
  execute: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  authorizeSession: async () => h.session,
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: async () => ({ ctx: true }),
  execute: h.execute,
}));
vi.mock("@/lib/tenancy", () => ({
  inOrg: (tenant: { orgId: string }, fn: (tx: never) => Promise<unknown>) =>
    asApp(h.db as TestDatabase, tenant.orgId, fn as never),
}));

const { setExpenseCategory } =
  await import("@/app/(app)/expenses/edit-actions");

const CATEGORY = "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11";
let teardown: () => Promise<void>;
let org: string;
let other: string;
let bill: string;
let credit: string;

const doc = (orgId: string, kind: "bill" | "supplier_credit"): NewDocument => ({
  orgId,
  kind,
  origin: "manual",
  counterpartyName: "Acme",
  issueDate: "2026-12-14",
  currencyCode: "EUR",
  content: {
    mode: "computed",
    lines: [{ name: "Rent", quantity: "1", unitPrice: "100", taxes: [] }],
  },
});

beforeAll(async () => {
  const test = await createTestDb();
  h.db = test.db;
  teardown = test.teardown;
  org = await createOrg(test.db);
  other = await createOrg(test.db);
  bill = (
    await asApp(test.db, org, (tx) =>
      createBill(tx, { document: doc(org, "bill") }),
    )
  ).id;
  credit = (
    await asApp(test.db, org, (tx) =>
      createDocument(tx, doc(org, "supplier_credit")),
    )
  ).id;
});
afterAll(() => teardown());

beforeEach(() => {
  h.session = { org: { id: org }, user: { id: "u1" } };
  h.execute.mockReset();
  h.execute.mockResolvedValue({ ok: true, data: {} });
});

describe("the category of an expense", () => {
  it("changes only the category, by the document's own kind", async () => {
    expect(await setExpenseCategory(bill, CATEGORY)).toEqual({ success: true });
    await setExpenseCategory(credit, CATEGORY);
    expect(h.execute.mock.calls.map((c) => c.slice(0, 2))).toEqual([
      ["update_bill", { id: bill, categoryId: CATEGORY }],
      ["update_supplier_credit", { id: credit, categoryId: CATEGORY }],
    ]);
  });

  it("finds nothing for another organisation or a bad id", async () => {
    h.session = { org: { id: other }, user: { id: "u1" } };
    const notFound = { success: false, error: "notFound" };
    expect(await setExpenseCategory(bill, CATEGORY)).toEqual(notFound);
    expect(await setExpenseCategory("nope", CATEGORY)).toEqual(notFound);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("refuses a role that may not write", async () => {
    h.session = null;
    expect(await setExpenseCategory(bill, CATEGORY)).toEqual({
      success: false,
      error: "forbidden",
    });
  });
});
