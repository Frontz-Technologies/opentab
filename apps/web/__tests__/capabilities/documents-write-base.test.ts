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
// The rate lookup of `prepare` reads in its own short scope; the test database stands in for the pool.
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

import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { and, asc, eq } from "drizzle-orm";
import {
  activities,
  contacts,
  documents,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS } from "@/lib/books";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, USER, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const caps = [
  ...KINDS.flatMap((k) =>
    documentKindCapabilities(k, { surfaces: ["web", "agent", "mcp"] }),
  ),
  ...paymentCapabilities({ surfaces: ["web", "agent", "mcp"] }),
];
const execute = createExecutor(
  defineRegistry(documentArea.entities, caps as never),
);

let db: Db;
let teardown: () => Promise<void>;
let contactA: string;
let contactB: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
  [contactA, contactB] = (
    await db
      .insert(contacts)
      .values([
        { orgId: ORG, displayName: "Client A" },
        { orgId: OTHER, displayName: "Client B" },
      ])
      .returning()
  ).map((r) => r.id);
});
afterAll(() => teardown());
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await resetRole(db as unknown as TestDatabase);
  try {
    return await fn();
  } finally {
    await asRole(db as unknown as TestDatabase, "opentab_app");
  }
}

const ctx = (org = ORG) => {
  const c = ctxFor(db);
  return { ...c, principal: { ...c.principal, orgId: org } };
};
const run = (name: string, input: unknown, org = ORG, dryRun = false) =>
  execute(name, input, ctx(org), { dryRun });
type Doc = { id: string; version: string; status: string };
async function ok(name: string, input: unknown, org = ORG): Promise<Doc> {
  const r = await run(name, input, org);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: Doc }).data;
}
async function refusal(name: string, input: unknown, org = ORG) {
  const r = await run(name, input, org);
  expect(r.ok).toBe(false);
  return (r as { error: { code: string; message: string } }).error;
}
const trail = (id: string) =>
  asOwner(() =>
    db
      .select()
      .from(activities)
      .where(eq(activities.entityId, id))
      .orderBy(asc(activities.createdAt), asc(activities.id)),
  );
const countAll = (org: string) =>
  asOwner(async () => ({
    docs: (await db.select().from(documents).where(eq(documents.orgId, org)))
      .length,
    acts: (
      await db
        .select()
        .from(activities)
        .where(
          and(eq(activities.orgId, org), eq(activities.entityType, "document")),
        )
    ).length,
  }));

const line = {
  name: "Work",
  quantity: "1",
  unitPrice: "100",
  taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
};
const sale = (over: object = {}) => ({
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  contactId: contactA,
  lines: [line],
  ...over,
});

describe("T-38 one history row per write", () => {
  it("every write of an invoice leaves one row with the user, in the same order as the writes", async () => {
    const made = await ok("create_invoice", sale());
    const id = made.id;
    await ok("update_invoice", { id, notes: "n" });
    await ok("delete_invoice", { id });
    await ok("restore_invoice", { id });
    await ok("issue_invoice", { id });
    await ok("send_invoice", { id });
    const paid = (await run("record_payment_invoice", {
      id,
      paidOn: "2026-03-11",
      amount: "10.00",
    })) as { ok: true; data: { paymentId: string } };
    expect(paid.ok).toBe(true);
    await ok("void_payment", { id: paid.data.paymentId });
    await ok("void_invoice", { id });
    const rows = await trail(id);
    expect(rows.map((r) => r.type)).toEqual([
      "document.created",
      "document.updated",
      "document.deleted",
      "document.restored",
      "document.issued",
      "document.sent",
      "document.paid",
      "document.payment_voided",
      "document.voided",
    ]);
    for (const r of rows) {
      expect(r).toMatchObject({
        orgId: ORG,
        entityType: "document",
        userId: USER,
        isSystem: false,
      });
      expect(r.payload).toMatchObject({ kind: "invoice" });
    }
  });

  it("a quote's accept is an update with its action; a bill and a supplier credit record too", async () => {
    const q = await ok("create_quote", sale({ validUntil: "2026-04-10" }));
    await ok("send_quote", { id: q.id });
    await ok("accept_quote", { id: q.id });
    expect((await trail(q.id)).map((r) => r.type)).toEqual([
      "document.created",
      "document.sent",
      "document.updated",
    ]);
    const bill = await ok("create_bill", {
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      counterpartyName: "Supplier",
      lines: [line],
    });
    await ok("void_bill", { id: bill.id });
    expect((await trail(bill.id)).map((r) => r.type)).toEqual([
      "document.created",
      "document.voided",
    ]);
  });

  it("a refusal and a dry run leave no document row and no history row", async () => {
    const made = await ok("create_invoice", sale());
    const before = await countAll(ORG);
    const rowsBefore = (await trail(made.id)).length;
    expect((await refusal("void_invoice", { id: made.id })).code).toBe(
      "invalid_state",
    );
    expect(
      (await refusal("update_invoice", { id: made.id, currencyCode: "ZZZ" }))
        .code,
    ).toBe("invalid_input");
    await run("create_invoice", sale(), ORG, true);
    await run("issue_invoice", { id: made.id }, ORG, true);
    await run("update_invoice", { id: made.id, notes: "dry" }, ORG, true);
    expect(await countAll(ORG)).toEqual(before);
    expect(await trail(made.id)).toHaveLength(rowsBefore);
  });

  it("another organisation's document is not found and gets no row", async () => {
    const mine = await ok("create_invoice", sale());
    const before = await countAll(OTHER);
    expect((await refusal("issue_invoice", { id: mine.id }, OTHER)).code).toBe(
      "not_found",
    );
    expect(await countAll(OTHER)).toEqual(before);
    const theirs = await ok(
      "create_invoice",
      sale({ contactId: contactB }),
      OTHER,
    );
    expect((await trail(theirs.id)).every((r) => r.orgId === OTHER)).toBe(true);
    expect((await trail(mine.id)).every((r) => r.orgId === ORG)).toBe(true);
  });
});

describe("version", () => {
  it("get returns it; an update with the stale one is a conflict and writes nothing", async () => {
    const made = await ok("create_invoice", sale());
    const got = await ok("get_invoice", { id: made.id });
    expect(got.version).toMatch(/^\d{10,16}$/);
    const saved = await ok("update_invoice", {
      id: made.id,
      notes: "first",
      version: got.version,
    });
    expect(saved.version).not.toBe(got.version);
    const before = (await trail(made.id)).length;
    const err = await refusal("update_invoice", {
      id: made.id,
      notes: "second",
      version: got.version,
    });
    expect(err).toMatchObject({ code: "conflict" });
    expect(err.message).toContain("changed elsewhere");
    expect(await trail(made.id)).toHaveLength(before);
    await ok("update_invoice", {
      id: made.id,
      notes: "third",
      version: saved.version,
    });
  });

  it("a dry run of an update answers as the real one does, apart from the version", async () => {
    const made = await ok("create_invoice", sale());
    const input = { id: made.id, notes: "same", version: made.version };
    const dry = (await run("update_invoice", input, ORG, true)) as {
      ok: true;
      dryRun: true;
      data: Doc;
    };
    expect(dry.dryRun).toBe(true);
    const real = await ok("update_invoice", input);
    const { version: dryVersion, ...dryRest } = dry.data;
    const { version: realVersion, ...realRest } = real;
    expect(dryRest).toEqual(realRest);
    expect(dryVersion).toMatch(/^\d+$/);
    expect(realVersion).toMatch(/^\d+$/);
  });

  it("an update that sends only the version has nothing to change", async () => {
    const made = await ok("create_invoice", sale());
    expect(
      (await refusal("update_invoice", { id: made.id, version: made.version }))
        .code,
    ).toBe("invalid_input");
  });

  it.each([null, "", false, [], 0, "12ab", "1".repeat(17)])(
    "refuses %j as a version",
    async (version) => {
      const made = await ok("create_invoice", sale());
      expect(
        (await refusal("update_invoice", { id: made.id, notes: "x", version }))
          .code,
      ).toBe("invalid_input");
    },
  );
});

describe("history payload and version order", () => {
  it("an update records the names of the fields it changed, never the text typed", async () => {
    const made = await ok("create_invoice", sale());
    const typed = "private words 4711";
    await ok("update_invoice", { id: made.id, notes: typed, terms: typed });
    const rows = await trail(made.id);
    const updated = rows.find((r) => r.type === "document.updated")!;
    expect(updated.payload).toMatchObject({
      fields: ["notes", "terms"],
      lines: false,
    });
    expect(JSON.stringify(rows.map((r) => r.payload))).not.toContain(typed);
    // The other organisation's trail holds nothing of it either.
    const theirs = await ok(
      "create_invoice",
      sale({ contactId: contactB }),
      OTHER,
    );
    await ok("update_invoice", { id: theirs.id, notes: typed }, OTHER);
    expect(JSON.stringify(await trail(theirs.id))).not.toContain(typed);
  });

  it("a stale version is a conflict even when the state would refuse the edit", async () => {
    const made = await ok("create_invoice", sale());
    const read = await ok("get_invoice", { id: made.id });
    await ok("issue_invoice", { id: made.id });
    const stale = await refusal("update_invoice", {
      id: made.id,
      notes: "x",
      version: read.version,
    });
    expect(stale.code).toBe("conflict");
    // With no version the state decides.
    expect(
      (await refusal("update_invoice", { id: made.id, notes: "x" })).code,
    ).toBe("invalid_state");
    // Another organisation's document is not found, whatever the version.
    expect(
      (
        await refusal(
          "update_invoice",
          { id: made.id, notes: "x", version: read.version },
          OTHER,
        )
      ).code,
    ).toBe("not_found");
  });
});

describe("attemptId", () => {
  const ATTEMPT = "5c0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c01";

  it("saving twice with one attempt gives one document and one history row", async () => {
    const before = await countAll(ORG);
    const a = await ok("create_invoice", sale({ attemptId: ATTEMPT }));
    const b = await ok("create_invoice", sale({ attemptId: ATTEMPT }));
    expect(b.id).toBe(a.id);
    // The same content again writes nothing, so an open editor stays current.
    expect(b.version).toBe(a.version);
    expect(await countAll(ORG)).toEqual({
      docs: before.docs + 1,
      acts: before.acts + 1,
    });
    const stored = await asOwner(() =>
      db.select().from(documents).where(eq(documents.id, a.id)),
    );
    expect(stored[0].importIdempotencyKey).toBe(`form:${ATTEMPT}`);
  });

  it("a repeat says it was replayed; the first save and another organisation's do not", async () => {
    const attemptId = "5c0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c04";
    type Made = Doc & { replayed: boolean };
    const first = (await ok("create_invoice", sale({ attemptId }))) as Made;
    const again = (await ok("create_invoice", sale({ attemptId }))) as Made;
    const other = (await ok(
      "create_invoice",
      sale({ contactId: contactB, attemptId }),
      OTHER,
    )) as Made;
    const plain = (await ok("create_invoice", sale())) as Made;
    expect([
      first.replayed,
      again.replayed,
      other.replayed,
      plain.replayed,
    ]).toEqual([false, true, false, false]);
    expect(again.id).toBe(first.id);
    expect(other.id).not.toBe(first.id);
  });

  it("an attempt that belongs to another kind is refused and stores nothing", async () => {
    const attemptId = "5c0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c05";
    await ok("create_invoice", sale({ attemptId }));
    const before = await countAll(ORG);
    const err = await refusal("create_quote", {
      ...sale({ attemptId }),
      validUntil: "2026-04-10",
    });
    expect(err.code).toBe("invalid_input");
    expect(await countAll(ORG)).toEqual(before);
    // The other organisation's key space is its own: the same attempt is free there.
    expect(
      (
        await ok(
          "create_quote",
          {
            ...sale({ contactId: contactB, attemptId }),
            validUntil: "2026-04-10",
          },
          OTHER,
        )
      ).status,
    ).toBe("draft");
  });

  it("another attempt, no attempt, and another organisation each make their own document", async () => {
    const a = await ok(
      "create_invoice",
      sale({ attemptId: "5c0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c02" }),
    );
    const b = await ok(
      "create_invoice",
      sale({ attemptId: "5c0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c03" }),
    );
    const c = await ok("create_invoice", sale());
    const d = await ok("create_invoice", sale());
    const other = await ok(
      "create_invoice",
      sale({
        contactId: contactB,
        attemptId: "5c0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c02",
      }),
      OTHER,
    );
    expect(new Set([a.id, b.id, c.id, d.id, other.id]).size).toBe(5);
  });

  it.each([null, "", false, [], 0, "not-a-uuid"])(
    "refuses %j as an attempt, and stores nothing",
    async (attemptId) => {
      const before = await countAll(ORG);
      expect((await refusal("create_invoice", sale({ attemptId }))).code).toBe(
        "invalid_input",
      );
      expect(await countAll(ORG)).toEqual(before);
    },
  );
});
