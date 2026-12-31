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
}));

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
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
// The action runs on the test database, with the role of the test.
vi.mock("@/lib/capabilities", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities")>()),
  runAction: async (n: string, i: unknown) => {
    const { ctxFor } = await import("./helpers/capability-fixtures");
    return h.run!(n, i, ctxFor(h.db as never, { role: h.role as never }));
  },
}));

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { contacts, documents, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { creditFormSchema } from "@/lib/entities";
import {
  saleErrorKey,
  saleFormRefusal,
  toCreditInput,
} from "@/lib/invoicing/client";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { getFxRate } from "@/lib/fx";
import {
  createCreditNote,
  createIssuedCreditNote,
  createIssuedInvoice,
} from "@/app/(app)/invoices/sale-form-actions";
import { said, saleSave } from "./helpers/sale-save";
import { asApp, createDocument } from "./books/writer-fixtures";
import { ctxFor, ORG, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

const createAndPublishSale = saleSave(createIssuedInvoice);

/** A save of the credit form as the browser does it, over the invoice the page read. */
const creditSave =
  (action: typeof createCreditNote) => async (raw: unknown) => {
    const form = creditFormSchema.safeParse(raw);
    if (!form.success) {
      return { ok: false as const, ...saleFormRefusal(form.error.issues) };
    }
    const read = await run(
      "get_invoice",
      { id: form.data.invoiceId },
      ctxFor(db),
    );
    if (!read.ok) return { ok: false as const, ...saleErrorKey(read.error) };
    const invoice = read.data as Doc & {
      contactId: string;
      pricesIncludeTax: boolean;
    };
    const source = { ...invoice, invoiceId: invoice.id };
    return said(action(toCreditInput(form.data, source, "EUR")));
  };
const createCreditDraft = creditSave(createCreditNote);
const createAndPublishCredit = creditSave(createIssuedCreditNote);

const run = createExecutor(
  defineRegistry(documentArea.entities, [
    ...documentKindCapabilities("invoice", { surfaces: ["web"] }),
    ...documentKindCapabilities("credit_note", { surfaces: ["web"] }),
  ]),
);

let db: Db;
let teardown: () => Promise<void>;
let contact: string;
let foreignInvoice: string;

const line = (over = {}) => ({
  name: "Work",
  quantity: "2",
  unitPrice: "100.00",
  taxCategory: "standard",
  taxRate: "24",
  ...over,
});
const invoiceForm = (over = {}) => ({
  contactId: contact,
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  attemptId: randomUUID(),
  lines: [line()],
  ...over,
});
const creditForm = (invoiceId: string, over = {}) => ({
  invoiceId,
  issueDate: "2026-03-11",
  reason: "return",
  attemptId: randomUUID(),
  lines: [line()],
  ...over,
});

type Doc = {
  id: string;
  version: string;
  status: string;
  number: string | null;
  credited: string;
  openBalance: string | null;
  paymentState: string | null;
  currencyCode: string;
  exchangeRate: string;
  deletedAt: string | null;
  totals: { payableTotal: string };
  lines: {
    position: number;
    netAmount: string;
    taxes: {
      taxType: string;
      categoryCode: string | null;
      exemptionReasonCode: string | null;
      exemptionReasonText: string | null;
      amount: string;
    }[];
  }[];
  links: {
    type: string;
    direction: string;
    documentId: string;
    amount: string | null;
  }[];
};
const cap = async (n: string, i: unknown) => {
  const r = (await run(n, i, ctxFor(db))) as { ok: boolean; data: Doc };
  expect(r).toMatchObject({ ok: true });
  return r.data;
};
const readInvoice = (id: string) => cap("get_invoice", { id });
const readCredit = (id: string) => cap("get_credit_note", { id });
const asOwner = (n: string, i: unknown) => run(n, i, ctxFor(db));
/** Saves and gives the id; a refusal fails the test. */
async function idOf(result: Promise<unknown>) {
  const r = (await result) as { ok: boolean; id: string };
  expect(r).toMatchObject({ ok: true });
  return r.id;
}
const docRows = () =>
  asApp(db as unknown as TestDatabase, ORG, (tx) =>
    tx.select().from(documents).where(eq(documents.orgId, ORG)),
  );
/** How many documents `act` added. */
async function added(act: () => Promise<unknown>) {
  const before = (await docRows()).length;
  await act();
  return (await docRows()).length - before;
}
/** Pays an invoice in full. */
const pay = async (id: string, amount: string) => {
  const r = (await asOwner("record_payment_invoice", {
    id,
    amount,
    paidOn: "2026-03-11",
  })) as { ok: boolean };
  expect(r).toMatchObject({ ok: true });
};
/** The base invoice: one line 2 × 100.00 + 24% = 248.00, issued. */
const baseInvoice = async (over = {}) =>
  idOf(createAndPublishSale(invoiceForm(over)));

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
  const [c] = await db
    .insert(contacts)
    .values({ orgId: ORG, displayName: "Client" })
    .returning();
  contact = c.id;
  foreignInvoice = await createDocument(
    db as unknown as TestDatabase,
    other,
    "invoice",
    { payable: "248.00" },
  );
  await asRole(db as unknown as TestDatabase, "opentab_app");
});
afterAll(async () => {
  await resetRole(db as unknown as TestDatabase);
  await teardown();
});
beforeEach(() => {
  h.role = "owner";
  h.run = (n, i, c) => run(n, i, c as never);
});

describe("credit notes from the invoice form", () => {
  it("1: the copy published unchanged credits the whole invoice", async () => {
    const inv = await baseInvoice();
    const id = await idOf(createAndPublishCredit(creditForm(inv)));
    const cn = await readCredit(id);
    expect(cn.totals.payableTotal).toBe("248.00");
    expect(cn.status).toBe("issued");
    expect(cn.number).not.toBeNull();
    expect(Number(cn.exchangeRate)).toBe(1);
    expect(cn.links).toContainEqual(
      expect.objectContaining({
        type: "credits",
        direction: "from",
        documentId: inv,
      }),
    );
    const after = await readInvoice(inv);
    expect(after.credited).toBe("248.00");
    expect(after.openBalance).toBe("0.00");
  });

  it("2: half the quantity credits half", async () => {
    const inv = await baseInvoice();
    const id = await idOf(
      createAndPublishCredit(
        creditForm(inv, { lines: [line({ quantity: "0.5" })] }),
      ),
    );
    expect((await readCredit(id)).totals.payableTotal).toBe("62.00");
    const after = await readInvoice(inv);
    expect(after.credited).toBe("62.00");
    expect(after.openBalance).toBe("186.00");
  });

  it("3: a lower price credits less", async () => {
    const inv = await baseInvoice();
    const id = await idOf(
      createAndPublishCredit(
        creditForm(inv, { lines: [line({ unitPrice: "10.00" })] }),
      ),
    );
    expect((await readCredit(id)).totals.payableTotal).toBe("24.80");
    const after = await readInvoice(inv);
    expect(after.credited).toBe("24.80");
    expect(after.openBalance).toBe("223.20");
  });

  it("4a: a credit after the invoice is paid in full is allowed and the state stays paid", async () => {
    const inv = await baseInvoice();
    await pay(inv, "248.00");
    const id = await idOf(
      createAndPublishCredit(
        creditForm(inv, { lines: [line({ quantity: "0.5" })] }),
      ),
    );
    expect((await readCredit(id)).totals.payableTotal).toBe("62.00");
    const after = await readInvoice(inv);
    expect(after.openBalance).toBe("0.00");
    expect(after.paymentState).toBe("paid");
  });

  it("4b: the whole copy after the invoice is paid in full", async () => {
    const inv = await baseInvoice();
    await pay(inv, "248.00");
    const id = await idOf(createAndPublishCredit(creditForm(inv)));
    expect((await readCredit(id)).totals.payableTotal).toBe("248.00");
    const after = await readInvoice(inv);
    expect(after.credited).toBe("248.00");
    expect(after.openBalance).toBe("0.00");
  });

  it("5: a credit over a partly paid invoice leaves the rest open", async () => {
    const inv = await baseInvoice();
    await pay(inv, "100.00");
    const id = await idOf(
      createAndPublishCredit(
        creditForm(inv, { lines: [line({ quantity: "0.5" })] }),
      ),
    );
    expect((await readCredit(id)).totals.payableTotal).toBe("62.00");
    expect((await readInvoice(inv)).openBalance).toBe("86.00");
  });

  it("6: the room left is named, and what fits is accepted", async () => {
    const inv = await baseInvoice();
    await idOf(
      createAndPublishCredit(
        creditForm(inv, { lines: [line({ quantity: "0.5" })] }),
      ),
    );
    expect(await createAndPublishCredit(creditForm(inv))).toEqual({
      ok: false,
      key: "overCredit",
      amount: "186.00",
    });
    const id = await idOf(
      createAndPublishCredit(
        creditForm(inv, { lines: [line({ quantity: "1.5" })] }),
      ),
    );
    expect((await readCredit(id)).totals.payableTotal).toBe("186.00");
    const after = await readInvoice(inv);
    expect(after.credited).toBe("248.00");
    expect(after.openBalance).toBe("0.00");
  });

  it("7: line by line credits to the cent", async () => {
    const one = line({ name: "One", quantity: "1", unitPrice: "10.03" });
    const two = line({ name: "Two", quantity: "1", unitPrice: "10.03" });
    const inv = await idOf(
      createAndPublishSale(invoiceForm({ lines: [one, two] })),
    );
    expect((await readInvoice(inv)).totals.payableTotal).toBe("24.87");
    const c1 = await idOf(
      createAndPublishCredit(creditForm(inv, { lines: [one] })),
    );
    expect((await readCredit(c1)).totals.payableTotal).toBe("12.44");
    expect(
      await createAndPublishCredit(creditForm(inv, { lines: [two] })),
    ).toEqual({
      ok: false,
      key: "overCredit",
      amount: "12.43",
    });
    const c2 = await idOf(
      createAndPublishCredit(
        creditForm(inv, { lines: [line({ ...two, unitPrice: "10.02" })] }),
      ),
    );
    expect((await readCredit(c2)).totals.payableTotal).toBe("12.42");
    expect((await readInvoice(inv)).openBalance).toBe("0.00");

    const inv2 = await idOf(
      createAndPublishSale(invoiceForm({ lines: [one, two] })),
    );
    const both = await idOf(
      createAndPublishCredit(creditForm(inv2, { lines: [one, two] })),
    );
    expect((await readCredit(both)).totals.payableTotal).toBe("24.87");
    expect((await readInvoice(inv2)).openBalance).toBe("0.00");
  });

  it("9: only one of two drafts can be issued, the other stays one", async () => {
    const inv = await baseInvoice();
    const first = await idOf(createCreditDraft(creditForm(inv)));
    const second = await idOf(createCreditDraft(creditForm(inv)));
    expect(second).not.toBe(first);
    expect(
      ((await asOwner("issue_credit_note", { id: first })) as { ok: boolean })
        .ok,
    ).toBe(true);
    expect(
      ((await asOwner("issue_credit_note", { id: second })) as { ok: boolean })
        .ok,
    ).toBe(false);
    expect(await readCredit(second)).toMatchObject({
      status: "draft",
      number: null,
    });
  });

  it("10: a voided invoice takes no credit and nothing is stored", async () => {
    const inv = await baseInvoice();
    expect(
      ((await asOwner("void_invoice", { id: inv })) as { ok: boolean }).ok,
    ).toBe(true);
    const n = await added(async () => {
      expect(await createAndPublishCredit(creditForm(inv))).toMatchObject({
        ok: false,
      });
    });
    expect(n).toBe(0);
  });

  it("14: a USD invoice is copied with its own rate and no lookup runs", async () => {
    vi.mocked(getFxRate).mockImplementation(() => {
      throw new Error("getFxRate must not be called");
    });
    const inv = await baseInvoice({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
    });
    const id = await idOf(
      createAndPublishCredit(
        creditForm(inv, { lines: [line({ quantity: "0.5" })] }),
      ),
    );
    const cn = await readCredit(id);
    expect(cn.totals.payableTotal).toBe("62.00");
    expect(Number(cn.exchangeRate)).toBe(0.92);
  });

  it("17: a draft may wait for its exemption reason, a publish names the line", async () => {
    const inv = await baseInvoice();
    const ex = line({ taxCategory: "exempt", taxRate: "0" });
    const id = await idOf(createCreditDraft(creditForm(inv, { lines: [ex] })));
    expect(await readCredit(id)).toMatchObject({
      status: "draft",
      number: null,
    });
    expect(
      await createAndPublishCredit(creditForm(inv, { lines: [ex] })),
    ).toEqual({ ok: false, key: "exemptionReason", line: 1 });
  });

  it("20: the same attempt published twice is one document, one number", async () => {
    const inv = await baseInvoice();
    const form = creditForm(inv);
    const id = await idOf(createAndPublishCredit(form));
    const n = await added(async () => {
      expect(await createAndPublishCredit(form)).toEqual({
        ok: true,
        id,
        firstContentKept: true,
      });
    });
    expect(n).toBe(0);
    expect((await readCredit(id)).number).not.toBeNull();
  });

  it("21: the same draft attempt with a changed quantity keeps one draft", async () => {
    const inv = await baseInvoice();
    const form = creditForm(inv);
    const id = await idOf(createCreditDraft(form));
    const changed = { ...form, lines: [line({ quantity: "1" })] };
    const n = await added(async () => {
      expect(await createCreditDraft(changed)).toEqual({ ok: true, id });
    });
    expect(n).toBe(0);
    expect(await readCredit(id)).toMatchObject({
      status: "draft",
      number: null,
      totals: { payableTotal: "124.00" },
    });
  });

  it("24: a reader stores nothing", async () => {
    const inv = await baseInvoice();
    h.role = "viewer";
    const n = await added(async () => {
      for (const save of [createCreditDraft, createAndPublishCredit]) {
        expect(await save(creditForm(inv))).toMatchObject({
          ok: false,
          key: "noPermission",
        });
      }
    });
    expect(n).toBe(0);
  });

  it("26: two drafts of the whole invoice leave the second nothing to credit", async () => {
    const inv = await baseInvoice();
    const first = await idOf(createCreditDraft(creditForm(inv)));
    const second = await idOf(createCreditDraft(creditForm(inv)));
    expect(
      ((await asOwner("issue_credit_note", { id: first })) as { ok: boolean })
        .ok,
    ).toBe(true);
    const refusal = (await asOwner("issue_credit_note", {
      id: second,
    })) as { ok: boolean; error?: Parameters<typeof saleErrorKey>[0] };
    expect(refusal.ok).toBe(false);
    expect(saleErrorKey(refusal.error!)).toEqual({
      key: "overCredit",
      amount: "0.00",
    });
  });

  it("27: a cancelled invoice refuses with creditTargetVoid", async () => {
    const inv = await baseInvoice();
    expect(
      ((await asOwner("void_invoice", { id: inv })) as { ok: boolean }).ok,
    ).toBe(true);
    expect(await createAndPublishCredit(creditForm(inv))).toEqual({
      ok: false,
      key: "creditTargetVoid",
    });
  });

  it("28: a repeat over an issued document keeps the first content and revalidates nothing", async () => {
    const inv = await baseInvoice();
    const form = creditForm(inv);
    vi.mocked(revalidatePath).mockClear();
    const id = await idOf(createAndPublishCredit(form));
    expect(revalidatePath).toHaveBeenCalled();
    vi.mocked(revalidatePath).mockClear();
    const changed = { ...form, lines: [line({ quantity: "0.5" })] };
    expect(await createAndPublishCredit(changed)).toEqual({
      ok: true,
      id,
      firstContentKept: true,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect((await readCredit(id)).totals.payableTotal).toBe("248.00");
  });

  it("29: publishing a draft attempt names the draft and stores nothing", async () => {
    const inv = await baseInvoice();
    const form = creditForm(inv);
    const id = await idOf(createCreditDraft(form));
    const n = await added(async () => {
      expect(await createAndPublishCredit(form)).toEqual({
        ok: false,
        key: "savedAsDraft",
        documentId: id,
      });
    });
    expect(n).toBe(0);
  });

  it("30: the USD credit reads 57.04 in the base currency", async () => {
    const inv = await baseInvoice({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
    });
    const id = await idOf(
      createAndPublishCredit(
        creditForm(inv, { lines: [line({ quantity: "0.5" })] }),
      ),
    );
    const cn = await readCredit(id);
    expect(cn.totals.payableTotal).toBe("62.00");
    expect(
      Number(cn.totals.payableTotal) * Number(cn.exchangeRate),
    ).toBeCloseTo(57.04, 2);
  });

  it("31: an inclusive-price credit stores its net and its VAT apart", async () => {
    const inv = await baseInvoice({
      pricesIncludeTax: true,
      lines: [line({ quantity: "2", unitPrice: "124.00" })],
    });
    const id = await idOf(
      createAndPublishCredit(
        creditForm(inv, {
          lines: [line({ quantity: "1", unitPrice: "124.00" })],
        }),
      ),
    );
    const cn = await readCredit(id);
    expect(cn.totals.payableTotal).toBe("124.00");
    expect(cn.lines[0].netAmount).toBe("100.00");
    expect(cn.lines[0].taxes[0].amount).toBe("24.00");
  });

  it("32: the exempt line's own text and the reverse charge carry over to the credit", async () => {
    const ex = line({
      name: "Care",
      taxCategory: "exempt",
      taxRate: "0",
      exemptionReasonText: "our own words",
    });
    const rc = line({
      name: "Service",
      taxCategory: "reverse_charge",
      taxRate: "0",
    });
    const inv = await idOf(
      createAndPublishSale(invoiceForm({ lines: [ex, rc] })),
    );
    const cnId = await idOf(
      createAndPublishCredit(creditForm(inv, { lines: [ex, rc] })),
    );
    const reasonOf = (doc: Doc) =>
      doc.lines.map((l) =>
        l.taxes.map((t) => [
          t.categoryCode,
          t.exemptionReasonCode,
          t.exemptionReasonText,
        ]),
      );
    expect(reasonOf(await readCredit(cnId))).toEqual(
      reasonOf(await readInvoice(inv)),
    );
  });

  it("33: a zero price leaves the credit empty, a draft too", async () => {
    const inv = await baseInvoice();
    const zero = line({ unitPrice: "0.00" });
    expect(
      await createAndPublishCredit(creditForm(inv, { lines: [zero] })),
    ).toEqual({ ok: false, key: "creditEmpty" });
    expect(await createCreditDraft(creditForm(inv, { lines: [zero] }))).toEqual(
      { ok: false, key: "creditEmpty" },
    );
  });

  it("25: an invoice that is not there is refused by the books and stores nothing", async () => {
    const inv = await baseInvoice();
    const cn = await idOf(
      createCreditDraft(
        creditForm(inv, { lines: [line({ quantity: "0.5" })] }),
      ),
    );
    const n = await added(async () => {
      // The page read the invoice: what the action gets is its id, which the books check again.
      // A credit note is no target either; the page never offers one.
      for (const [invoiceId, key] of [
        [foreignInvoice, "notFound"],
        [randomUUID(), "notFound"],
        [cn, "generic"],
      ]) {
        const input = toCreditInput(
          creditFormSchema.parse(creditForm(invoiceId)),
          {
            invoiceId,
            contactId: contact,
            currencyCode: "EUR",
            exchangeRate: "1",
            pricesIncludeTax: false,
          },
          "EUR",
        );
        expect(await said(createCreditNote(input))).toMatchObject({
          ok: false,
          key,
        });
      }
      expect(await createCreditDraft(creditForm("not-a-uuid"))).toMatchObject({
        ok: false,
        key: "invalidValue",
      });
    });
    expect(n).toBe(0);
  });
});
