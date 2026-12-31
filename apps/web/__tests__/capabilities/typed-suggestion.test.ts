/**
 * A typed bill that may be one the user already has gets the card mail and sync
 * give. Every figure is by hand: net 50.00 at 24% is VAT 12.00, payable 62.00.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq, ne } from "drizzle-orm";
import { documentFlags, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS } from "@/lib/books";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";
import { resolveFlag } from "../helpers/inbox-writers";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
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
vi.mock("@/lib/business-lookup/orchestrator", () => ({
  lookupCompany: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  isCurrencySupported: () => true,
  getFxRate: vi.fn(async () => ({ kind: "Miss" })),
}));

const execute = createExecutor(
  defineRegistry(
    [...documentArea.entities],
    KINDS.flatMap((k) =>
      documentKindCapabilities(k, { surfaces: ["web"] }),
    ) as never,
  ),
);

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.delete(documentFlags).where(eq(documentFlags.orgId, ORG));
  await db.delete(documents).where(eq(documents.orgId, ORG));
});

const bill = (over: {
  number?: string;
  issueDate?: string;
  price?: string;
}) => ({
  issueDate: over.issueDate ?? "2026-03-10",
  currencyCode: "EUR",
  counterpartyName: "Supplier SA",
  ...(over.number && { number: over.number }),
  lines: [
    {
      name: "Goods",
      quantity: "1",
      unitPrice: over.price ?? "50",
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
    },
  ],
});
async function save(input: object): Promise<string> {
  const r = await execute("create_bill", input, ctxFor(db));
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: { id: string } }).data.id;
}
const cards = () =>
  db.select().from(documentFlags).where(eq(documentFlags.orgId, ORG));
const older = () => save(bill({ number: "A-77", issueDate: "2026-03-07" }));

describe("a typed bill that may be one the user has", () => {
  it("is saved with a card naming the older one", async () => {
    const first = await older();
    const second = await save(bill({}));

    expect(await cards()).toMatchObject([
      {
        kind: "suggested_match",
        status: "open",
        documentId: second,
        relatedDocumentId: first,
        inboxItemId: null,
        detailJson: { documentAmount: "62.00", canonicalAmount: "62.00" },
      },
    ]);
  });

  it.each([
    ["another amount (74.40)", { price: "60" }],
    ["eleven days later", { issueDate: "2026-03-18" }],
    ["its own number", { number: "B-5" }],
    ["the same number: the form's panel asks", { number: "A-77" }],
  ])("gets none for %s", async (_name, over) => {
    await older();
    await save(bill(over));
    expect(await cards()).toEqual([]);
  });

  it("raises nothing in a dry run", async () => {
    await older();
    await execute("create_bill", bill({}), ctxFor(db), { dryRun: true });
    expect(await cards()).toEqual([]);
  });

  it("Same document on a typed card keeps the older bill alone", async () => {
    const first = await older();
    await save(bill({}));
    const [card] = await cards();

    expect(await resolveFlag(ORG, card.id, "same_document")).toEqual({
      kind: "resolved",
    });

    const live = await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, ORG), ne(documents.status, "void")));
    expect(live.map((d) => d.id)).toEqual([first]);
  });
});
