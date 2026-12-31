import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { documents, files, organisations } from "@opentab/db/schema";
import { createBill } from "@/lib/books";
import type { Db } from "@opentab/db";
import { asApp } from "../books/writer-fixtures";
import { execute, getCapability } from "@/lib/capabilities";
import { seedOrg } from "../helpers/documents-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

// What the expense form asked of its server action and the capabilities now
// answer: the check for an expense the user has, and a receipt of 0.00.

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let db: Db;
let teardown: () => Promise<void>;
let other: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db
    .update(organisations)
    .set({ countryCode: "GR" })
    .where(eq(organisations.id, ORG));
  other = await seedOrg(db as never, "bill-screens-other");
});
afterAll(async () => {
  await teardown();
});

const billsOf = (name: string) =>
  db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, ORG), eq(documents.counterpartyName, name)));

const bill = (name: string, price: string, over: object = {}) => ({
  counterpartyName: name,
  issueDate: "2026-07-14",
  currencyCode: "EUR",
  attemptId: crypto.randomUUID(),
  lines: [{ name: "Paper", quantity: "1", unitPrice: price, taxes: [] }],
  ...over,
});

const check = (name: string, number: string, over: object = {}) => ({
  kind: "bill",
  attemptId: crypto.randomUUID(),
  contactId: null,
  supplierName: name,
  supplierTaxId: "",
  number,
  issueDate: "2026-07-14",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  lines: [{ quantity: "1", unitPrice: "100", taxRate: "0" }],
  ...over,
});

const run = (input: unknown, role?: "accountant") =>
  execute("check_bill_match", input, ctxFor(db, { role }));

const taxId = { supplierTaxId: "090000045" };

describe("check_bill_match", () => {
  it("names the expense with the typed number, and what differs", async () => {
    const made = await execute(
      "create_bill",
      bill("Match Acme", "100.00", {
        number: "M-1",
        counterpartyTaxId: "090000045",
      }),
      ctxFor(db),
    );
    if (!made.ok) throw new Error(made.error.message);

    expect(await run(check("Match Acme", "M-1", taxId))).toMatchObject({
      ok: true,
      data: {
        match: {
          kind: "same",
          intro: "introSame",
          more: 0,
          items: [
            {
              id: made.data.id,
              type: "expense",
              number: "M-1",
              day: "2026-07-14",
              amount: "100.00",
              currency: "EUR",
              differences: [],
            },
          ],
        },
      },
    });

    const differs = await run(
      check("Match Acme", "M-1", {
        ...taxId,
        lines: [{ quantity: "1", unitPrice: "150", taxRate: "0" }],
      }),
    );
    expect(differs).toMatchObject({
      ok: true,
      data: {
        match: {
          kind: "similar",
          items: [{ differences: [{ field: "amount", ours: "100.00" }] }],
        },
      },
    });
  });

  it("does not compare an open form with the expense it saved", async () => {
    const attemptId = crypto.randomUUID();
    await execute(
      "create_bill",
      bill("Match Own", "100.00", { number: "O-1", attemptId }),
      ctxFor(db),
    );
    expect(await run(check("Match Own", "O-1", { attemptId }))).toMatchObject({
      ok: true,
      data: { match: null },
    });
  });

  it("never reaches another organisation", async () => {
    await asApp(db as never, other, (tx) =>
      createBill(tx, {
        document: {
          orgId: other,
          kind: "bill",
          origin: "manual",
          counterpartyName: "Match Theirs",
          number: "T-1",
          issueDate: "2026-07-14",
          currencyCode: "EUR",
          content: {
            mode: "computed",
            lines: [
              { name: "Rent", quantity: "1", unitPrice: "100", taxes: [] },
            ],
          },
        },
      }),
    );
    expect(await run(check("Match Theirs", "T-1"))).toMatchObject({
      ok: true,
      data: { match: null },
    });
  });

  it("is refused to a role without books.write", async () => {
    expect(await run(check("A", "1"), "accountant")).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  });
});

describe("a receipt with total zero", () => {
  it("is refused by the capability, and nothing is written", async () => {
    const [{ id: fileId }] = await db
      .insert(files)
      .values({
        orgId: ORG,
        storageKey: `${ORG}/receipts/zero.pdf`,
        originalName: "zero.pdf",
        mimeType: "application/pdf",
        size: 10,
        storedAt: new Date(),
        sha256: "f".repeat(64),
      } as never)
      .returning();
    const out = await execute(
      "create_bill",
      bill("Zero Receipt", "0", { fileId }),
      ctxFor(db),
    );
    expect(out).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: "reason", message: "zero_total" }],
      },
    });
    expect(await billsOf("Zero Receipt")).toHaveLength(0);
  });

  it("is still a bill when it was typed without a receipt", async () => {
    const out = await execute(
      "create_bill",
      bill("Zero Typed", "0"),
      ctxFor(db),
    );
    expect(out.ok).toBe(true);
  });
});

describe("a write on an expense", () => {
  const names = [
    "create_bill",
    "update_bill",
    "void_bill",
    "record_payment_bill",
    "create_supplier_credit",
    "update_supplier_credit",
    "void_supplier_credit",
  ];
  it.each(names)("%s reads the expense pages and figures again", (name) => {
    expect(getCapability(name)!.revalidate!({ id: "x" }, {})).toEqual(
      expect.arrayContaining([
        { path: "/expenses", layout: true },
        "/inbox",
        "/dashboard",
        "/reports",
      ]),
    );
  });
});
