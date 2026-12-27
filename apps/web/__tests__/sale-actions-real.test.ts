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
  calls: 0,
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
    h.calls++;
    return h.run!(n, i, c);
  },
}));

import { randomUUID } from "node:crypto";
import { asRole, resetRole, type TestDatabase } from "@opentab/db/test-utils";
import { contacts } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { submissionCapabilities } from "@/lib/capabilities/areas/documents/submissions";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import {
  cancelCopyAgain,
  cancelSale,
  deleteSale,
  issueSale,
  recordSalePayment,
  resolveSend,
  restoreSale,
  sendSale,
  voidSalePayment,
} from "@/app/(app)/invoices/sale-actions";
import { ctxFor, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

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
  if (issued) {
    expect(await issueSale({ id, version: (await read(id)).version })).toEqual({
      ok: true,
    });
  }
  return id;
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
  h.calls = 0;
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

  it("is refused for a reader before the capability runs", async () => {
    const id = await invoice(true);
    h.role = "viewer";
    h.calls = 0;
    expect(await pay(id, "50.00", randomUUID())).toEqual({
      ok: false,
      key: "noPermission",
      code: "forbidden",
    });
    expect(h.calls).toBe(0);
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
    expect(
      await voidSalePayment({ id: paid.payments[0].paymentId, invoiceId: id }),
    ).toEqual({ ok: true });
    const open = await read(id);
    expect(open.openBalance).toBe("124.00");
    expect(await cancelSale({ id, version: open.version })).toEqual({
      ok: true,
    });
    expect((await read(id)).status).toBe("void");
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

  it("is refused for a reader before the capability runs", async () => {
    const id = await invoice(true);
    h.role = "viewer";
    h.calls = 0;
    expect(await resolveSend({ id, answer: "absent" })).toMatchObject({
      key: "noPermission",
    });
    expect(h.calls).toBe(0);
  });
});
