import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  role: "owner" as string,
  run: undefined as
    undefined | ((n: string, i: unknown, c: unknown) => unknown),
  /** Runs once, just before the named capability. */
  before: undefined as undefined | [string, () => Promise<unknown>],
  calls: [] as string[],
}));

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/fx", () => ({
  getFxRate: vi.fn(),
  isCurrencySupported: (c: string) => c === "EUR",
}));
// The capability reads in its own short scope; the test database stands in for the pool.
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      (
        h.db as {
          transaction: (f: (t: never) => Promise<unknown>) => Promise<unknown>;
        }
      ).transaction(async (tx: never) => {
        await (tx as { execute: (q: unknown) => Promise<unknown> }).execute(
          sql`select set_config('app.org_id', ${id.orgId}, true)`,
        );
        return fn(tx);
      }),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The server action's own pieces: the role of the session, and the web context with the real capabilities behind it.
vi.mock("@/lib/permissions", async (original) => {
  const real = await original<typeof import("@/lib/permissions")>();
  return {
    ...real,
    authorizeSession: async (p: Parameters<typeof real.can>[1]) =>
      real.can(h.role as never, p) ? { org: { defaultCurrency: "EUR" } } : null,
  };
});
vi.mock("@/lib/capabilities", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities")>()),
  contextForWeb: async () =>
    (await import("./helpers/capability-fixtures")).ctxFor(h.db as never, {
      role: h.role as never,
    }),
  execute: (n: string, i: unknown, c: unknown) => {
    h.calls.push(n);
    return h.run!(n, i, c);
  },
}));

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  contacts,
  documents,
  organisations,
  products,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { getFxRate } from "@/lib/fx";
import {
  createAndPublishSale,
  createSaleDraft,
} from "@/app/(app)/invoices/sale-form-actions";
import { asApp, closePeriod } from "./books/writer-fixtures";
import { ctxFor, ORG, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

const run = createExecutor(
  defineRegistry(
    documentArea.entities,
    documentKindCapabilities("invoice", { surfaces: ["web"] }),
  ),
);

let db: Db;
let teardown: () => Promise<void>;
let contact: string;
let contact30: string;
let foreignContact: string;
let foreignProduct: string;

const line = (over = {}) => ({
  name: "Work",
  quantity: "1",
  unitPrice: "100.00",
  taxCategory: "standard",
  taxRate: "24",
  ...over,
});
const exempt = (over = {}) =>
  line({ taxCategory: "exempt", taxRate: "0", ...over });
const formOf = (over = {}) => ({
  contactId: contact,
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  attemptId: randomUUID(),
  lines: [line()],
  ...over,
});
type Form = ReturnType<typeof formOf>;
const at200 = (f: Form) => ({ ...f, lines: [line({ unitPrice: "200.00" })] });

type Sale = {
  id: string;
  version: string;
  status: string;
  number: string | null;
  dueDate: string | null;
  exchangeRate: string;
  notes: string | null;
  totals: { taxExclusiveTotal: string; vatTotal: string; payableTotal: string };
  lines: {
    taxes: { categoryCode: string; exemptionReasonCode: string | null }[];
  }[];
};
const cap = async (n: string, i: unknown) => {
  const r = (await run(n, i, ctxFor(db))) as { ok: boolean; data: Sale };
  expect(r).toMatchObject({ ok: true });
  return r.data;
};
const read = (id: string) => cap("get_invoice", { id });
const rows = () =>
  asApp(db as unknown as TestDatabase, ORG, (tx) =>
    tx.select().from(documents).where(eq(documents.orgId, ORG)),
  );
/** Saves and gives the id; a refusal fails the test. */
async function idOf(result: Promise<unknown>) {
  const r = (await result) as { ok: boolean; id: string };
  expect(r).toMatchObject({ ok: true });
  return r.id;
}
const numberAsInt = (n: string | null) => Number(/(\d+)$/.exec(n ?? "")?.[1]);
const publishedNumber = async () =>
  numberAsInt((await read(await idOf(createAndPublishSale(formOf())))).number);

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  h.db = db;
  const other = randomUUID();
  await db
    .insert(organisations)
    .values(
      testOrg({ id: other, name: "B", slug: "b", defaultCurrency: "EUR" }),
    );
  const made = await db
    .insert(contacts)
    .values([
      { orgId: ORG, displayName: "Client" },
      { orgId: ORG, displayName: "Client 30", defaultPaymentTerms: 30 },
      { orgId: other, displayName: "Client of B" },
    ])
    .returning();
  [contact, contact30, foreignContact] = made.map((c) => c.id);
  const [p] = await db
    .insert(products)
    .values({ orgId: other, name: "Product of B", unitPrice: "1" })
    .returning();
  foreignProduct = p.id;
  await closePeriod(
    db as unknown as TestDatabase,
    ORG,
    "2025-01-01",
    "2025-12-31",
  );
  await asRole(db as unknown as TestDatabase, "opentab_app");
});
afterAll(async () => {
  await resetRole(db as unknown as TestDatabase);
  await teardown();
});
beforeEach(async () => {
  h.role = "owner";
  h.calls = [];
  h.before = undefined;
  h.run = async (n, i, c) => {
    if (h.before?.[0] === n) {
      const [, act] = h.before;
      h.before = undefined;
      await act();
    }
    return run(n, i, c as never);
  };
});

/** How many documents `act` added. */
async function added(act: () => Promise<unknown>) {
  const before = (await rows()).length;
  await act();
  return (await rows()).length - before;
}

describe("one open form, one document", () => {
  it("S1, S2: the same draft saved twice is one draft", async () => {
    const form = formOf();
    const n = await added(async () => {
      const first = await createSaleDraft(form);
      expect(first).toMatchObject({ ok: true });
      expect(await createSaleDraft(form)).toEqual(first);
      expect(
        (await read(await idOf(createSaleDraft(form)))).totals,
      ).toMatchObject({ payableTotal: "124.00" });
    });
    expect(n).toBe(1);
  });

  it("S1: two saves at the same moment are one draft", async () => {
    const form = formOf();
    const n = await added(async () => {
      const both = await Promise.all([
        createSaleDraft(form),
        createSaleDraft(form),
      ]);
      expect(both.every((r) => r.ok)).toBe(true);
    });
    expect(n).toBe(1);
  });

  it("S3: a price changed after a lost answer reaches the one draft", async () => {
    const form = formOf();
    const n = await added(async () => {
      const id = await idOf(createSaleDraft(form));
      expect(await createSaleDraft(at200(form))).toEqual({ ok: true, id });
      expect(await read(id)).toMatchObject({
        status: "draft",
        number: null,
        totals: { payableTotal: "248.00" },
      });
    });
    expect(n).toBe(1);
  });

  it("S4: a published invoice keeps its first content, one number is used, the answer says so", async () => {
    const start = await publishedNumber();
    const form = formOf();
    const n = await added(async () => {
      const id = await idOf(createAndPublishSale(form));
      expect(await createAndPublishSale(at200(form))).toEqual({
        ok: true,
        id,
        firstContentKept: true,
      });
      const sale = await read(id);
      expect(sale.status).not.toBe("draft");
      expect(sale.totals.payableTotal).toBe("124.00");
      expect(numberAsInt(sale.number)).toBe(start + 1);
    });
    expect(n).toBe(1);
    expect(await publishedNumber()).toBe(start + 2);
  });

  it("S4: 'Save as draft' after a lost publish leaves the issued invoice alone and says so", async () => {
    const form = formOf();
    const id = await idOf(createAndPublishSale(form));
    expect(await createSaleDraft(at200(form))).toEqual({
      ok: true,
      id,
      firstContentKept: true,
    });
    expect((await read(id)).totals.payableTotal).toBe("124.00");
  });

  it("S5: publishing a form whose draft was saved names that draft and issues nothing", async () => {
    const start = await publishedNumber();
    const form = formOf();
    const n = await added(async () => {
      const id = await idOf(createSaleDraft(form));
      expect(await createAndPublishSale(form)).toEqual({
        ok: false,
        key: "savedAsDraft",
        documentId: id,
      });
      expect(await read(id)).toMatchObject({ status: "draft", number: null });
    });
    expect(n).toBe(1);
    expect(await publishedNumber()).toBe(start + 1);
  });

  it("S6: a deleted draft is not made again", async () => {
    const form = formOf();
    const id = await idOf(createSaleDraft(form));
    await cap("delete_invoice", { id, version: (await read(id)).version });
    const n = await added(async () => {
      for (const save of [createSaleDraft, createAndPublishSale]) {
        expect(await save(form)).toMatchObject({
          ok: false,
          key: "alreadySavedGone",
        });
      }
    });
    expect(n).toBe(0);
  });

  it("S7: refused in a closed period, corrected and published with the same key: one invoice", async () => {
    const start = await publishedNumber();
    const form = formOf({ issueDate: "2025-12-10" });
    const n = await added(async () => {
      expect(await createAndPublishSale(form)).toEqual({
        ok: false,
        key: "periodClosed",
        start: expect.stringMatching(/^\d{2}\/\d{2}\/2025$/),
        end: expect.stringMatching(/^\d{2}\/\d{2}\/2025$/),
      });
      const id = await idOf(
        createAndPublishSale({ ...form, issueDate: "2026-03-10" }),
      );
      expect(numberAsInt((await read(id)).number)).toBe(start + 1);
    });
    expect(n).toBe(1);
  });

  it("two drafts at the same time with different content: one draft, whole content of one of them", async () => {
    const form = formOf();
    const n = await added(async () => {
      const both = await Promise.all([
        createSaleDraft(form),
        createSaleDraft(at200(form)),
      ]);
      const id = both.flatMap((r) => (r.ok ? [r.id] : []))[0];
      expect(["124.00", "248.00"]).toContain(
        (await read(id)).totals.payableTotal,
      );
    });
    expect(n).toBe(1);
  });

  it("two publishes at the same time with different content: one invoice, one number, the loser is told", async () => {
    const start = await publishedNumber();
    const form = formOf();
    const n = await added(async () => {
      const both = await Promise.all([
        createAndPublishSale(form),
        createAndPublishSale(at200(form)),
      ]);
      expect(
        both.filter((r) => r.ok && r.firstContentKept === true),
      ).toHaveLength(1);
    });
    expect(n).toBe(1);
    expect(await publishedNumber()).toBe(start + 2);
  });
});

describe("a draft changed by someone else", () => {
  const elsewhere = async (id: string) =>
    cap("update_invoice", {
      id,
      version: (await read(id)).version,
      notes: "from a colleague",
    });

  it("is not overwritten when the change lands between the two steps of the save", async () => {
    const form = formOf();
    const id = await idOf(createSaleDraft(form));
    h.before = ["update_invoice", () => elsewhere(id)];
    expect(await createSaleDraft(at200(form))).toMatchObject({
      ok: false,
      key: "changedElsewhere",
    });
    expect(await read(id)).toMatchObject({
      notes: "from a colleague",
      totals: { payableTotal: "124.00" },
    });
  });

  it("issued between the two steps: the issued invoice stays as issued", async () => {
    const form = formOf();
    const id = await idOf(createSaleDraft(form));
    h.before = ["update_invoice", () => cap("issue_invoice", { id })];
    expect(await createSaleDraft(at200(form))).toMatchObject({ ok: false });
    expect((await read(id)).totals.payableTotal).toBe("124.00");
  });
});

describe("header fields left out on the repeat", () => {
  it("S3 + D1: an untouched due date follows a changed issue date", async () => {
    const form = formOf({ contactId: contact30, issueDate: "2026-12-01" });
    const id = await idOf(createSaleDraft(form));
    expect((await read(id)).dueDate).toBe("2026-12-31");
    await createSaleDraft({ ...form, issueDate: "2026-12-02" });
    expect(await read(id)).toMatchObject({ dueDate: "2027-01-01" });
  });

  it("S3 + D1: an untouched due date does not block a much later issue date", async () => {
    const form = formOf({ contactId: contact30, issueDate: "2026-03-10" });
    await idOf(createSaleDraft(form));
    expect(
      await createSaleDraft({ ...form, issueDate: "2026-05-10" }),
    ).toMatchObject({ ok: true });
  });

  it("S3 + D1: an untouched due date follows a changed client", async () => {
    const form = formOf({ contactId: contact30 });
    const id = await idOf(createSaleDraft(form));
    await createSaleDraft({ ...form, contactId: contact });
    expect((await read(id)).dueDate).toBeNull();
  });

  it("S3 + D10: a draft moved from USD to EUR stores the rate 1", async () => {
    const usd = formOf({ currencyCode: "USD", exchangeRate: "0.92" });
    const id = await idOf(createSaleDraft(usd));
    expect(Number((await read(id)).exchangeRate)).toBe(0.92);
    await idOf(createSaleDraft({ ...usd, currencyCode: "EUR" }));
    expect(Number((await read(id)).exchangeRate)).toBe(1);
  });

  it("notes emptied before the repeat are emptied in the draft", async () => {
    const form = formOf({ notes: "old" });
    const id = await idOf(createSaleDraft(form));
    await idOf(createSaleDraft({ ...form, notes: "" }));
    expect((await read(id)).notes).toBeNull();
  });
});

describe("rights and other organisations", () => {
  it("P2: a reader stores nothing", async () => {
    h.role = "viewer";
    const n = await added(async () => {
      for (const save of [createSaleDraft, createAndPublishSale]) {
        expect(await save(formOf())).toMatchObject({
          ok: false,
          key: "noPermission",
        });
      }
    });
    expect(n).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it("P4: a contact or product of another organisation is refused with the text of a missing one", async () => {
    const n = await added(async () => {
      for (const save of [createSaleDraft, createAndPublishSale]) {
        for (const over of [
          { contactId: foreignContact },
          { contactId: randomUUID() },
          { lines: [line({ productId: foreignProduct })] },
          { lines: [line({ productId: randomUUID() })] },
        ]) {
          expect(await save(formOf(over))).toMatchObject({
            ok: false,
            key: "referenceGone",
          });
        }
      }
    });
    expect(n).toBe(0);
  });

  it("V13: totals and unknown keys from the client are refused", async () => {
    const n = await added(async () => {
      for (const over of [
        { totals: { payableTotal: "1.00" } },
        { payableTotal: "1.00" },
        { orgId: ORG },
        { status: "issued" },
        { number: "1" },
        { lines: [line({ netAmount: "1.00" })] },
        { lines: [line({ taxes: [] })] },
      ]) {
        expect((await createSaleDraft(formOf(over))).ok).toBe(false);
      }
    });
    expect(n).toBe(0);
  });
});

describe("lines at 0% VAT", () => {
  it("Z1, Z2: a draft may wait for its reason, a publish names the line and uses no number", async () => {
    const start = await publishedNumber();
    const lines = [line(), exempt()];
    const n = await added(async () => {
      expect(await createAndPublishSale(formOf({ lines }))).toEqual({
        ok: false,
        key: "exemptionReason",
        line: 2,
      });
    });
    expect(n).toBe(0);
    await idOf(createSaleDraft(formOf({ lines })));
    expect(await publishedNumber()).toBe(start + 1);
  });

  it("Z3: the export reason is stored as G with VATEX-EU-G", async () => {
    const id = await idOf(
      createAndPublishSale(
        formOf({
          lines: [
            exempt({
              exemptionReasonCode: "VATEX-EU-G",
              exemptionReasonText: "Export outside the EU",
            }),
          ],
        }),
      ),
    );
    expect((await read(id)).lines[0].taxes[0]).toMatchObject({
      categoryCode: "G",
      exemptionReasonCode: "VATEX-EU-G",
    });
  });

  it("Z3: a line outside the scope of VAT is stored as O without a rate", async () => {
    const id = await idOf(
      createAndPublishSale(
        formOf({
          lines: [
            exempt({
              exemptionReasonCode: "VATEX-EU-O",
            }),
          ],
        }),
      ),
    );
    expect((await read(id)).lines[0].taxes[0]).toMatchObject({
      categoryCode: "O",
      exemptionReasonCode: "VATEX-EU-O",
      rate: null,
      amount: "0.00",
    });
  });

  it("Z3: reverse charge reason is stored as AE", async () => {
    const id = await idOf(
      createAndPublishSale(
        formOf({
          lines: [exempt({ exemptionReasonCode: "VATEX-EU-AE" })],
        }),
      ),
    );
    expect((await read(id)).lines[0].taxes[0]).toMatchObject({
      categoryCode: "AE",
      exemptionReasonCode: "VATEX-EU-AE",
    });
  });

  it("Z6 with decision O1: 0% typed on a normal line is not published without a reason", async () => {
    const r = await createAndPublishSale(
      formOf({ lines: [line({ taxRate: "0" })] }),
    );
    expect(r).toMatchObject({ ok: false, key: "exemptionReason", line: 1 });
  });

  it("O1: a product marked zero rated is published without a reason", async () => {
    await idOf(
      createAndPublishSale(
        formOf({ lines: [line({ taxCategory: "zero_rated", taxRate: "0" })] }),
      ),
    );
  });
});

describe("stored totals", () => {
  const cent = line({ unitPrice: "0.10" });
  const euro = line({ unitPrice: "1.00" });
  it.each([
    ["T1", { lines: [cent, cent, cent] }, "0.30", "0.07", "0.37"],
    [
      "T3",
      { pricesIncludeTax: true, lines: [euro, euro, euro] },
      "2.42",
      "0.58",
      "3.00",
    ],
    [
      "T4",
      {
        lines: [
          line({ quantity: "2.5", unitPrice: "19.99" }),
          line({ unitPrice: "10.05", taxCategory: "reduced", taxRate: "13" }),
        ],
      },
      "60.03",
      "13.31",
      "73.34",
    ],
  ])("%s", async (_name, over, net, vat, total) => {
    const id = await idOf(createSaleDraft(formOf(over)));
    expect((await read(id)).totals).toMatchObject({
      taxExclusiveTotal: net,
      vatTotal: vat,
      payableTotal: total,
    });
  });

  it("D7: a foreign currency without any rate stores nothing", async () => {
    vi.mocked(getFxRate).mockResolvedValue({ kind: "Miss" } as never);
    const n = await added(async () => {
      expect(
        await createSaleDraft(formOf({ currencyCode: "USD" })),
      ).toMatchObject({ ok: false, key: "rateRequired" });
    });
    expect(n).toBe(0);
  });
});

describe("refused input gets a text that says what is wrong", () => {
  it.each([
    ["V4: price -5", { lines: [line({ unitPrice: "-5" })] }, "invalidAmount"],
    ["V10: notes too long", { notes: "x".repeat(50001) }, "textInvalid"],
    [
      "V12: 1,001 lines",
      { lines: Array.from({ length: 1001 }, () => line()) },
      "tooManyLines",
    ],
  ])("%s", async (_name, over, key) => {
    const n = await added(async () => {
      expect(await createSaleDraft(formOf(over))).toMatchObject({
        ok: false,
        key,
      });
    });
    expect(n).toBe(0);
  });

  it("a blank name and a quantity of 0 name their line", async () => {
    expect(
      await createSaleDraft(formOf({ lines: [line(), line({ name: "  " })] })),
    ).toEqual({ ok: false, key: "textInvalid", line: 2 });
    expect(
      await createSaleDraft(
        formOf({ lines: [line(), line({ quantity: "0" })] }),
      ),
    ).toEqual({ ok: false, key: "quantityNotPositive", line: 2 });
  });
});
