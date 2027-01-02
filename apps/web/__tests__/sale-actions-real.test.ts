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
vi.mock("@/lib/web-context", async (original) => ({
  ...(await original<typeof import("@/lib/web-context")>()),
  runAction: async (n: string, i: unknown, o?: { idempotencyKey?: string }) => {
    const { ctxFor } = await import("./helpers/capability-fixtures");
    return h.run!(n, i, {
      ...ctxFor(h.db as never, { role: h.role as never }),
      idempotencyKey: o?.idempotencyKey ?? null,
    });
  },
}));

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { contacts, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { submissionCapabilities } from "@/lib/capabilities/areas/documents/submissions";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import * as actions from "@/app/(app)/invoices/sale-actions";
import type { CapabilityResult } from "@/lib/capabilities";
import { saleErrorKey } from "@/lib/invoicing/client";
import { ctxFor, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

/** A result as the screen reads it: done, or the key of the text. */
const said = async (result: Promise<CapabilityResult<unknown>>) => {
  const r = await result;
  return r.ok ? { ok: true } : { ok: false, ...saleErrorKey(r.error) };
};
type Act = { id: string; version: string; kind?: "credit_note" };
const byKind =
  (
    invoice: (i: unknown) => Promise<CapabilityResult<unknown>>,
    credit: (i: unknown) => Promise<CapabilityResult<unknown>>,
  ) =>
  ({ kind, ...input }: Act) =>
    said((kind ? credit : invoice)(input));
const issueSale = byKind(actions.issueInvoice, actions.issueCreditNote);
const sendSale = byKind(actions.sendInvoice, actions.sendCreditNote);
const cancelSale = byKind(actions.voidInvoice, actions.voidCreditNote);
const deleteSale = byKind(actions.deleteInvoice, actions.deleteCreditNote);
const restoreSale = ({
  kind,
  ...input
}: {
  id: string;
  kind?: "credit_note";
}) => said((kind ? actions.restoreCreditNote : actions.restoreInvoice)(input));
const recordSalePayment = ({
  attemptKey,
  ...input
}: {
  id: string;
  amount: string;
  paidOn: string;
  attemptKey: string;
}) => said(actions.recordInvoicePayment(input, attemptKey));
const voidPayment = (id: string) => said(actions.voidPayment({ id }));
const resolveSend = (input: { id: string; answer: "absent" }) =>
  said(actions.resolveSendInvoice({ ...input, integration: "mydata" }));
const cancelCopyAgain = (input: { id: string }) =>
  said(actions.cancelCopyInvoice(input));

const caps = [
  ...["invoice", "credit_note"].flatMap((k) =>
    documentKindCapabilities(k as "invoice", { surfaces: ["web"] }),
  ),
  ...paymentCapabilities({ surfaces: ["web"] }),
  ...submissionCapabilities(["web"]),
];
const run = createExecutor(defineRegistry(documentArea.entities, caps));

let db: Db;
let teardown: () => Promise<void>;
let contact: string;

const asOwner = (n: string, i: unknown) => run(n, i, ctxFor(db));
type Sale = {
  id: string;
  version: string;
  status: string;
  openBalance: string | null;
  deletedAt: string | null;
  payments: { paymentId: string; voidedAt: string | null }[];
};
const read = async (id: string) =>
  ((await asOwner("get_invoice", { id })) as { data: Sale }).data;

/** A draft of 100.00 + 24% = 124.00, or the same issued. */
async function invoice(issued = false) {
  const made = (await asOwner("create_invoice", {
    contactId: contact,
    issueDate: "2026-03-10",
    currencyCode: "EUR",
    lines: [
      {
        name: "Work",
        quantity: "1",
        unitPrice: "100",
        taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
      },
    ],
  })) as { ok: boolean; data: { id: string } };
  expect(made.ok).toBe(true);
  const id = made.data.id;
  if (issued) await expectIssued(id);
  return id;
}
async function expectIssued(id: string) {
  const version = (await read(id)).version;
  expect(await issueSale({ id, version })).toEqual({ ok: true });
}
const pay = (id: string, amount: string, attemptKey: string) =>
  recordSalePayment({ id, amount, attemptKey, paidOn: "2026-03-11" });

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  h.db = db;
  const [c] = await db
    .insert(contacts)
    .values({
      orgId: (await import("./helpers/capability-fixtures")).ORG,
      displayName: "Client",
    })
    .returning();
  contact = c.id;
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

describe("recording a payment", () => {
  it("books 50.00 once when the same attempt arrives twice, also after a lost answer", async () => {
    const id = await invoice(true);
    const key = randomUUID();
    expect(await pay(id, "50.00", key)).toEqual({ ok: true });
    expect(await pay(id, "50.00", key)).toEqual({ ok: true });
    const sale = await read(id);
    expect(sale.openBalance).toBe("74.00");
    expect(sale.payments).toHaveLength(1);
  });

  it("refuses another amount under the key of a saved payment", async () => {
    const id = await invoice(true);
    const key = randomUUID();
    expect(await pay(id, "50.00", key)).toEqual({ ok: true });
    expect(await pay(id, "60.00", key)).toMatchObject({
      ok: false,
      key: "changedElsewhere",
    });
    expect((await read(id)).openBalance).toBe("74.00");
  });

  it("books two payments for two dialogs", async () => {
    const id = await invoice(true);
    await pay(id, "50.00", randomUUID());
    await pay(id, "50.00", randomUUID());
    expect((await read(id)).openBalance).toBe("24.00");
  });

  it("refuses more than is open and names the open amount", async () => {
    const id = await invoice(true);
    await pay(id, "50.00", randomUUID());
    const r = await pay(id, "74.01", randomUUID());
    expect(r).toEqual({ ok: false, key: "exceedsOpen", amount: "74.00" });
    expect((await read(id)).openBalance).toBe("74.00");
  });

  it("is refused for a reader", async () => {
    const id = await invoice(true);
    h.role = "viewer";
    expect(await pay(id, "50.00", randomUUID())).toEqual({
      ok: false,
      key: "noPermission",
    });
    h.role = "owner";
    expect((await read(id)).openBalance).toBe("124.00");
  });
});

describe("acting on the version the page read", () => {
  it("writes nothing when the invoice changed since", async () => {
    const id = await invoice(true);
    const seen = (await read(id)).version;
    await pay(id, "10.00", randomUUID());
    const r = await sendSale({ id, version: seen });
    expect(r).toEqual({ ok: false, key: "changedElsewhere" });
    const r2 = await cancelSale({ id, version: seen });
    expect(r2.ok).toBe(false);
    expect((await read(id)).status).toBe("issued");
  });

  it("refuses an issue at an old version and leaves the draft", async () => {
    const id = await invoice();
    const r = await issueSale({ id, version: "999" });
    expect(r).toEqual({ ok: false, key: "changedElsewhere" });
    expect((await read(id)).status).toBe("draft");
  });
});

describe("cancel, take back, delete", () => {
  it("says to cancel the payment first, then cancels", async () => {
    const id = await invoice(true);
    await pay(id, "50.00", randomUUID());
    const paid = await read(id);
    expect(await cancelSale({ id, version: paid.version })).toEqual({
      ok: false,
      key: "voidPaymentFirst",
    });
    vi.mocked(revalidatePath).mockClear();
    expect(await voidPayment(paid.payments[0].paymentId)).toEqual({ ok: true });
    // A payment can be on an invoice or a bill: both sides are read again.
    expect(revalidatePath).toHaveBeenCalledWith("/invoices", "layout");
    expect(revalidatePath).toHaveBeenCalledWith("/expenses", "layout");
    const open = await read(id);
    expect(open.openBalance).toBe("124.00");
    expect(await cancelSale({ id, version: open.version })).toEqual({
      ok: true,
    });
    expect((await read(id)).status).toBe("void");
  });

  it("revalidates the invoice list and the invoice, and no layout, after a cancel", async () => {
    const id = await invoice(true);
    const seen = await read(id);
    vi.mocked(revalidatePath).mockClear();
    expect(await cancelSale({ id, version: seen.version })).toEqual({
      ok: true,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/invoices");
    expect(revalidatePath).toHaveBeenCalledWith(`/invoices/${id}`);
    expect(revalidatePath).not.toHaveBeenCalledWith(
      expect.any(String),
      "layout",
    );
  });

  it("deletes a draft softly and brings it back", async () => {
    const id = await invoice();
    expect(await deleteSale({ id, version: (await read(id)).version })).toEqual(
      { ok: true },
    );
    expect((await read(id)).deletedAt).not.toBeNull();
    expect(await restoreSale({ id })).toEqual({ ok: true });
    expect((await read(id)).deletedAt).toBeNull();
  });
});

describe("the tax authority copy", () => {
  it("refuses a decision and a new cancel where there is nothing to decide or cancel", async () => {
    const id = await invoice(true);
    expect((await resolveSend({ id, answer: "absent" })).ok).toBe(false);
    expect((await cancelCopyAgain({ id })).ok).toBe(false);
  });

  it("is refused for a reader", async () => {
    const id = await invoice(true);
    h.role = "viewer";
    expect(await resolveSend({ id, answer: "absent" })).toMatchObject({
      key: "noPermission",
    });
  });
});

describe("credit notes", () => {
  type CreditNote = {
    id: string;
    version: string;
    status: string;
    number: string | null;
    deletedAt: string | null;
  };
  const readCN = async (id: string) =>
    ((await asOwner("get_credit_note", { id })) as { data: CreditNote }).data;

  /** An issued invoice of 2 × 100.00 + 24% VAT = 248.00. */
  async function bigInvoice() {
    const made = (await asOwner("create_invoice", {
      contactId: contact,
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      lines: [
        {
          name: "Work",
          quantity: "2",
          unitPrice: "100.00",
          taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
        },
      ],
    })) as { ok: boolean; data: { id: string } };
    expect(made.ok).toBe(true);
    const id = made.data.id;
    expect(await issueSale({ id, version: (await read(id)).version })).toEqual({
      ok: true,
    });
    return id;
  }

  /** A credit note of 0.5 × 100.00 + 24% VAT = 62.00, credited to the invoice; a draft unless issued. */
  async function credit62(invoiceId: string, issued = true) {
    const made = (await asOwner(
      issued ? "create_issued_credit_note" : "create_credit_note",
      {
        contactId: contact,
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        reason: "return",
        lines: [
          {
            name: "Credit",
            quantity: "0.5",
            unitPrice: "100.00",
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
          },
        ],
        credits: [{ documentId: invoiceId }],
      },
    )) as { ok: boolean; data: { id: string } };
    expect(made.ok).toBe(true);
    return made.data.id;
  }

  it("voids an issued credit note and gives the open amount back", async () => {
    const inv = await bigInvoice();
    const cn = await credit62(inv);
    expect((await read(inv)).openBalance).toBe("186.00");
    const seen = await readCN(cn);
    expect(
      await cancelSale({ id: cn, version: seen.version, kind: "credit_note" }),
    ).toEqual({ ok: true });
    const after = await readCN(cn);
    expect(after.status).toBe("void");
    expect(after.number).not.toBeNull();
    expect((await read(inv)).openBalance).toBe("248.00");
  });

  it("revalidates the credit note list, the note itself and the invoice layout after a cancel", async () => {
    const inv = await bigInvoice();
    const cn = await credit62(inv);
    const seen = await readCN(cn);
    vi.mocked(revalidatePath).mockClear();
    expect(
      await cancelSale({ id: cn, version: seen.version, kind: "credit_note" }),
    ).toEqual({ ok: true });
    expect(revalidatePath).toHaveBeenCalledWith("/credit-notes");
    expect(revalidatePath).toHaveBeenCalledWith(`/credit-notes/${cn}`);
    expect(revalidatePath).toHaveBeenCalledWith("/invoices", "layout");
  });

  it("refuses a second tab's cancel at the old version", async () => {
    const inv = await bigInvoice();
    const cn = await credit62(inv);
    const seen = (await readCN(cn)).version;
    expect(
      await cancelSale({ id: cn, version: seen, kind: "credit_note" }),
    ).toEqual({ ok: true });
    expect(
      await cancelSale({ id: cn, version: seen, kind: "credit_note" }),
    ).toEqual({ ok: false, key: "changedElsewhere" });
  });

  it("is refused for a reader", async () => {
    const inv = await bigInvoice();
    const cn = await credit62(inv, false);
    h.role = "viewer";
    expect(
      await issueSale({
        id: cn,
        version: (await readCN(cn)).version,
        kind: "credit_note",
      }),
    ).toEqual({ ok: false, key: "noPermission" });
    h.role = "owner";
  });

  it("answers notFound for another organisation's credit note and an unknown id", async () => {
    const other = randomUUID();
    await resetRole(db as unknown as TestDatabase);
    let foreign: string;
    try {
      await db.insert(organisations).values(
        testOrg({
          id: other,
          name: "Other",
          slug: `other-${other}`,
          defaultCurrency: "EUR",
        }),
      );
      const [c] = await db
        .insert(contacts)
        .values({ orgId: other, displayName: "Foreign" })
        .returning();
      foreign = c.id;
    } finally {
      await asRole(db as unknown as TestDatabase, "opentab_app");
    }
    const otherCtx = {
      ...ctxFor(db),
      principal: { ...ctxFor(db).principal, orgId: other },
    };
    const made = (await run(
      "create_credit_note",
      {
        contactId: foreign,
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        reason: "return",
        lines: [
          {
            name: "Credit",
            quantity: "1",
            unitPrice: "10.00",
            taxes: [],
          },
        ],
      },
      otherCtx as never,
    )) as { ok: boolean; data: { id: string } };
    expect(made.ok).toBe(true);
    expect(
      await cancelSale({
        id: made.data.id,
        version: "1",
        kind: "credit_note",
      }),
    ).toEqual({ ok: false, key: "notFound" });
    expect(
      await cancelSale({
        id: randomUUID(),
        version: "1",
        kind: "credit_note",
      }),
    ).toEqual({ ok: false, key: "notFound" });
    const after = (await run(
      "get_credit_note",
      { id: made.data.id },
      otherCtx as never,
    )) as { ok: boolean; data: CreditNote };
    expect(after.data.status).toBe("draft");
    expect(after.data.deletedAt).toBeNull();
  });

  it("refuses a credit note id sent without the kind", async () => {
    const inv = await bigInvoice();
    const cn = await credit62(inv);
    const seen = await readCN(cn);
    expect(await cancelSale({ id: cn, version: seen.version })).toEqual({
      ok: false,
      key: "notFound",
    });
    const after = await readCN(cn);
    expect(after.status).toBe("issued");
    expect(after.deletedAt).toBeNull();
  });

  it("deletes a draft credit note softly and brings it back", async () => {
    const inv = await bigInvoice();
    const cn = await credit62(inv, false);
    expect(
      await deleteSale({
        id: cn,
        version: (await readCN(cn)).version,
        kind: "credit_note",
      }),
    ).toEqual({ ok: true });
    expect((await readCN(cn)).deletedAt).not.toBeNull();
    expect(await restoreSale({ id: cn, kind: "credit_note" })).toEqual({
      ok: true,
    });
    expect((await readCN(cn)).deletedAt).toBeNull();
  });
});
