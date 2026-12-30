/**
 * convert_quote as opentab_app: an accepted quote becomes one draft invoice,
 * a second call answers the first invoice and writes no history, and a draft
 * quote is refused with nothing made.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { held } = vi.hoisted(() => ({ held: { db: undefined as unknown } }));
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      (
        held.db as {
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
// The rate service: EUR is the base currency and is found.
vi.mock("@/lib/fx", () => ({
  isCurrencySupported: (c: string) => ["EUR", "USD", "GBP"].includes(c),
  getFxRate: vi.fn(async (_d: Date, from: string) =>
    from === "USD"
      ? { kind: "Hit", value: { rate: { toFixed: () => "0.92000000" } } }
      : { kind: "Miss" },
  ),
}));

import { asRole, resetRole, type TestDatabase } from "@opentab/db/test-utils";
import { and, eq, inArray } from "drizzle-orm";
import { activities, contacts, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS, applyTransition } from "@/lib/books";
import { inOrg } from "@/lib/tenancy";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { convertCapabilities } from "@/lib/capabilities/areas/documents/convert";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const caps = [
  ...KINDS.flatMap((k) =>
    documentKindCapabilities(k, { surfaces: ["web", "agent", "mcp"] }),
  ),
  ...convertCapabilities(["web", "agent", "mcp"]),
];
const execute = createExecutor(
  defineRegistry(documentArea.entities, caps as never),
);

let db: Db;
let teardown: () => Promise<void>;
let contact: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  [contact] = (
    await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Client A" })
      .returning()
  ).map((r) => r.id);
});
afterAll(() => teardown());
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

const run = (name: string, input: unknown) => execute(name, input, ctxFor(db));
type Out = Record<string, any>;
async function ok(name: string, input: unknown): Promise<Out> {
  const r = await run(name, input);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: Out }).data;
}
async function refusal(name: string, input: unknown) {
  const r = await run(name, input);
  expect(r.ok, name).toBe(false);
  return (
    r as {
      error: {
        code: string;
        message: string;
        issues?: { path: string; message: string }[];
      };
    }
  ).error;
}
const quote = (over: object = {}) =>
  ok("create_quote", {
    issueDate: "2026-03-10",
    validUntil: "2026-04-10",
    currencyCode: "EUR",
    contactId: contact,
    lines: [
      {
        name: "Work",
        quantity: "1",
        unitPrice: "100",
        taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
      },
    ],
    ...over,
  });

/** send_quote is not ready yet: the quote moves along the map by hand. */
async function accept(q: Out) {
  await inOrg({ orgId: ORG }, async (tx) => {
    for (const action of ["send", "accept"]) {
      await applyTransition(tx as never, {
        orgId: ORG,
        documentId: q.id,
        action,
      });
    }
  });
}

const asOwner = <T>(fn: () => Promise<T>): Promise<T> =>
  resetRole(db as unknown as TestDatabase).then(async () => {
    try {
      return await fn();
    } finally {
      await asRole(db as unknown as TestDatabase, "opentab_app");
    }
  });
const invoiceCount = () =>
  asOwner(
    async () =>
      (
        await db
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.orgId, ORG), eq(documents.kind, "invoice")))
      ).length,
  );
const rows = (...ids: string[]) =>
  asOwner(() =>
    db
      .select({ id: activities.id })
      .from(activities)
      .where(and(eq(activities.orgId, ORG), inArray(activities.entityId, ids))),
  );

describe("convert_quote", () => {
  it("makes one draft invoice from an accepted quote and marks it converted", async () => {
    const q = await quote();
    await accept(q);
    // The creation of the quote is the one history row that came before.
    expect(await rows(q.id)).toHaveLength(1);
    const invoices = await invoiceCount();
    const made = await ok("convert_quote", { id: q.id });
    expect(made).toMatchObject({ created: true });
    expect(made.invoiceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(await invoiceCount()).toBe(invoices + 1);
    expect((await ok("get_quote", { id: q.id })).status).toBe("converted");
    const invoice = await ok("get_invoice", { id: made.invoiceId });
    expect(invoice.status).toBe("draft");
    expect(invoice.totals.payableTotal).toBe("124.00");
    // Two rows for the conversion: the quote update and the invoice creation.
    expect(await rows(q.id, made.invoiceId)).toHaveLength(3);
  });

  it("answers the same invoice on a second call and writes no history", async () => {
    const q = await quote();
    await accept(q);
    const invoices = await invoiceCount();
    const first = await ok("convert_quote", { id: q.id });
    const second = await ok("convert_quote", { id: q.id });
    expect(second).toEqual({ invoiceId: first.invoiceId, created: false });
    expect(await invoiceCount()).toBe(invoices + 1);
    expect(await rows(q.id, first.invoiceId)).toHaveLength(3);
  });

  it("refuses a draft quote and makes nothing", async () => {
    const q = await quote();
    const invoices = await invoiceCount();
    const before = await rows(q.id);
    const err = await refusal("convert_quote", { id: q.id });
    expect(err.code).toBe("invalid_state");
    expect(err.message).toContain("draft");
    expect(await invoiceCount()).toBe(invoices);
    expect(await rows(q.id)).toHaveLength(before.length);
  });
});
