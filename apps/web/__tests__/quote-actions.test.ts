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

import { and, eq, sql } from "drizzle-orm";
import { asRole, resetRole, type TestDatabase } from "@opentab/db/test-utils";
import { contacts, documentLinks, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { convertCapabilities } from "@/lib/capabilities/areas/documents/convert";
import {
  acceptQuote,
  convertQuoteToInvoice,
  deleteQuote,
  deleteSale,
  rejectQuote,
  restoreQuote,
  restoreSale,
  sendQuote,
} from "@/app/(app)/invoices/sale-actions";
import { ORG, ctxFor, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

const caps = [
  ...documentKindCapabilities("invoice", { surfaces: ["web"] }),
  ...documentKindCapabilities("quote", { surfaces: ["web"] }),
  ...convertCapabilities(["web"]),
];
const run = createExecutor(defineRegistry(documentArea.entities, caps));

let db: Db;
let teardown: () => Promise<void>;
let contact: string;

const asOwner = (n: string, i: unknown) => run(n, i, ctxFor(db));
type Quote = {
  id: string;
  version: string;
  status: string;
  deletedAt: string | null;
};
const readQuote = async (id: string) =>
  ((await asOwner("get_quote", { id })) as { data: Quote }).data;
type Invoice = {
  id: string;
  version: string;
  status: string;
  deletedAt: string | null;
};
const readInvoice = async (id: string) =>
  ((await asOwner("get_invoice", { id })) as { data: Invoice }).data;

/** A draft quote of 1 × 100.00 + 24% = 124.00. */
async function quote() {
  const made = (await asOwner("create_quote", {
    contactId: contact,
    issueDate: "2026-03-10",
    validUntil: "2026-03-31",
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
  return made.data.id;
}

/** The quote sent to "accepted", at the version the page would read then. */
async function acceptedQuote() {
  const id = await quote();
  expect(
    await sendQuote({ id, version: (await readQuote(id)).version }),
  ).toEqual({ ok: true });
  expect(
    await acceptQuote({ id, version: (await readQuote(id)).version }),
  ).toEqual({ ok: true });
  return id;
}

const convert = async (id: string) =>
  convertQuoteToInvoice({ id, version: (await readQuote(id)).version });

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  h.db = db;
  const [c] = await db
    .insert(contacts)
    .values({
      orgId: ORG,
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

describe("the quote buttons", () => {
  it("refuses a reader and changes nothing", async () => {
    const id = await quote();
    h.role = "viewer";
    h.calls = 0;
    expect(
      await sendQuote({ id, version: (await readQuote(id)).version }),
    ).toEqual({
      ok: false,
      key: "noPermission",
      code: "forbidden",
    });
    expect(h.calls).toBe(0);
    h.role = "owner";
    expect((await readQuote(id)).status).toBe("draft");
    expect((await readQuote(id)).deletedAt).toBeNull();
  });

  it("sends, accepts and converts, and answers the invoice", async () => {
    const id = await acceptedQuote();
    expect((await readQuote(id)).status).toBe("accepted");
    const made = await convert(id);
    if (!made.ok) throw new Error(`convert refused: ${made.key}`);
    expect((await readQuote(id)).status).toBe("converted");
    const invoice = await readInvoice(made.invoiceId);
    expect(invoice.status).toBe("draft");
    expect(invoice.deletedAt).toBeNull();
  });

  it("answers the deleted invoice of a quote, never a second one, and converts again after restore", async () => {
    const id = await acceptedQuote();
    const first = await convert(id);
    if (!first.ok) throw new Error(`convert refused: ${first.key}`);
    const invoiceId = first.invoiceId;
    expect(
      await deleteSale({
        id: invoiceId,
        version: (await readInvoice(invoiceId)).version,
      }),
    ).toEqual({ ok: true });
    expect((await readInvoice(invoiceId)).deletedAt).not.toBeNull();
    // What the quote page reads: converted, and its invoice is deleted.
    const invoiceLink = async () =>
      (
        (await readQuote(id)) as unknown as {
          links: { documentId: string; deletedAt: string | null }[];
        }
      ).links.find((l) => l.documentId === invoiceId);
    expect((await invoiceLink())?.deletedAt).toEqual(expect.any(String));
    expect(await convert(id)).toEqual({
      ok: false,
      key: "alreadySavedGone",
      documentId: invoiceId,
    });
    // The document tables are under row level security: the query reads in a scope with the org set.
    const linked = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.org_id', ${ORG}, true)`);
      return tx
        .select({ id: documents.id })
        .from(documentLinks)
        .innerJoin(documents, eq(documents.id, documentLinks.fromDocumentId))
        .where(
          and(
            eq(documentLinks.toDocumentId, id),
            eq(documentLinks.type, "converted_from"),
          ),
        );
    });
    expect(linked).toHaveLength(1);
    expect(await restoreSale({ id: invoiceId })).toEqual({ ok: true });
    expect((await readInvoice(invoiceId)).deletedAt).toBeNull();
    expect((await invoiceLink())?.deletedAt).toBeNull();
    const again = await convert(id);
    if (!again.ok) throw new Error(`convert refused: ${again.key}`);
    expect(again.invoiceId).toBe(invoiceId);
  });

  it("refuses a reader every quote action and runs no capability", async () => {
    const id = await quote();
    const { version } = await readQuote(id);
    h.role = "viewer";
    h.calls = 0;
    const acts = {
      sendQuote: () => sendQuote({ id, version }),
      acceptQuote: () => acceptQuote({ id, version }),
      rejectQuote: () => rejectQuote({ id, version }),
      deleteQuote: () => deleteQuote({ id, version }),
      restoreQuote: () => restoreQuote({ id }),
      convertQuoteToInvoice: () => convertQuoteToInvoice({ id, version }),
    };
    for (const [name, act] of Object.entries(acts)) {
      expect(await act(), name).toMatchObject({
        ok: false,
        key: "noPermission",
      });
    }
    expect(h.calls).toBe(0);
  });
});
