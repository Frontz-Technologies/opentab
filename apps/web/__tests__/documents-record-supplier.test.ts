import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  auditEvents,
  contacts,
  documentFlags,
  documents,
  inboxItems,
  users,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg, seedFile } from "./helpers/documents-fixtures";
import {
  FIXTURE_DAY,
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";
import { closePeriod } from "./books/writer-fixtures";
import { USER, ctxFor } from "./helpers/capability-fixtures";

// "Name the supplier" on a tax record without one; the tax authority is mocked.

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: {
    received: vi.fn(),
    transmitted: vi.fn(),
    loadMydataConfig: vi.fn(),
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
// The plan reads the record in a scope of its own: give it the test db.
vi.mock("@/lib/tenancy", async (original) => {
  const real = await original<typeof import("@/lib/tenancy")>();
  return {
    ...real,
    inOrg: (
      who: Parameters<typeof real.inOrg>[0],
      fn: never,
      options?: object,
    ) =>
      real.inOrg(who, fn, {
        ...options,
        base: dbHolder.current as never,
      }),
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({ loadMydataConfig: m.loadMydataConfig }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => {
  const actual = await orig<typeof import("@opentab/country-gr/mydata")>();
  return {
    ...actual,
    requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
      op === "RequestTransmittedDocs"
        ? m.transmitted(c, op, q)
        : m.received(c, op, q),
  };
});

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import(`${base}/sync`);
const { execute } = await import("@/lib/capabilities");

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000001${String(n).padStart(5, "0")}`;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
  await db()
    .insert(users)
    .values({ id: USER, email: "user@example.test", name: "User" });
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `record-supplier-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue({
    aadeUserId: "user1",
    subscriptionKey: "key",
    environment: "production",
  });
});

/** A record that names no supplier, on credit: 100.00 + 24.00, unpaid. */
async function parked(n: number, spec: InvoiceSpec = {}) {
  m.received.mockResolvedValueOnce(
    page([
      invoice(mark(n), {
        aa: String(n),
        issuerVat: null,
        paymentTypes: ["5"],
        ...spec,
      }),
    ]),
  );
  await runMydataSync(orgId, { trigger: "schedule" });
  const row = (await rowsOf()).find((r) => r.externalRef!.includes(mark(n)))!;
  expect(row).toMatchObject({
    status: INBOX_ITEM_STATUS.UNMATCHED,
    buildFailure: "supplier_required",
  });
  return row;
}

const rowsOf = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const billsOf = () =>
  db().select().from(documents).where(eq(documents.orgId, orgId));
const contactsOf = () =>
  db().select().from(contacts).where(eq(contacts.orgId, orgId));

const ctx = (role?: "accountant", org = orgId) => {
  const context = ctxFor(db() as never, { role });
  return { ...context, principal: { ...context.principal, orgId: org } };
};
const name = (input: unknown, role?: "accountant", org?: string) =>
  execute("name_record_supplier", input, ctx(role, org));

describe("name_record_supplier", () => {
  it("makes the contact, books 124.00 and clears the reason", async () => {
    const row = await parked(1);

    const out = await name({
      inboxItemId: row.id,
      name: "Acme",
      taxId: "094014201",
      country: "GR",
    });

    const [bill] = await billsOf();
    const [contact] = await contactsOf();
    expect(out).toMatchObject({
      ok: true,
      data: { kind: "saved", id: bill.id },
    });
    expect(bill).toMatchObject({
      contactId: contact.id,
      counterpartyName: "Acme",
      payableTotal: "124.00",
      paidTotal: "0.00",
    });
    expect(await rowsOf()).toMatchObject([
      {
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: bill.id,
        buildFailure: null,
      },
    ]);
    expect(
      await db().select().from(auditEvents).where(eq(auditEvents.orgId, orgId)),
    ).toMatchObject([
      {
        capability: "name_record_supplier",
        entity: "bill",
        entityId: bill.id,
        causeInboxItemId: row.id,
      },
    ]);
  });

  it("takes the contact that has the tax ID", async () => {
    const row = await parked(2);
    await name({
      inboxItemId: row.id,
      name: "Acme",
      taxId: "094014201",
      country: "GR",
    });
    const next = await parked(3);
    await db()
      .update(inboxItems)
      .set({ buildFailure: "supplier_required" })
      .where(eq(inboxItems.id, next.id));
    const second = (await rowsOf()).find((r) => !r.documentId)!;

    const out = await name({
      inboxItemId: second.id,
      name: "Other spelling",
      taxId: "094014201",
      country: "GR",
      isNew: true,
    });

    expect(out).toMatchObject({ ok: true, data: { kind: "saved" } });
    expect(await contactsOf()).toHaveLength(1);
    expect(await billsOf()).toHaveLength(2);
  });

  it("is refused in a closed month, and no contact is left behind", async () => {
    const row = await parked(4);
    const month = FIXTURE_DAY.slice(0, 7);
    await closePeriod(db(), orgId, `${month}-01`, `${month}-28`);

    const out = await name({ inboxItemId: row.id, name: "Acme" });

    expect(out).toMatchObject({
      ok: false,
      error: {
        issues: expect.arrayContaining([
          { path: "reason", message: "period_closed" },
        ]),
      },
    });
    expect(await billsOf()).toHaveLength(0);
    expect(await contactsOf()).toHaveLength(0);
  });

  it("is refused to an accountant and to another organisation", async () => {
    const row = await parked(5);
    const other = await seedOrg(db(), `record-supplier-other-${slug}`);
    const input = { inboxItemId: row.id, name: "Acme" };

    expect(await name(input, "accountant")).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(await name(input, undefined, other)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await billsOf()).toHaveLength(0);
    expect(await contactsOf()).toHaveLength(0);
  });

  it("is offered on a possible duplicate, and books the record with its card closed", async () => {
    const row = await parked(12);
    await db().insert(documentFlags).values({
      orgId,
      kind: "possible_duplicate",
      inboxItemId: row.id,
    });
    const { describeExceptions, listInbox } =
      await import("./helpers/inbox-readers");
    const [card] = await describeExceptions(orgId, await listInbox(orgId));
    expect(card).toMatchObject({
      kind: "open_flag",
      draftBlockedBy: "supplier_required",
    });

    const out = await name({ inboxItemId: row.id, name: "Acme" });

    expect(out).toMatchObject({ ok: true, data: { kind: "saved" } });
    expect(await billsOf()).toMatchObject([{ payableTotal: "124.00" }]);
    expect(
      await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, orgId)),
    ).toMatchObject([{ status: "resolved" }]);
  });

  it("reads EL as Greece and refuses a country written in Greek letters", async () => {
    const row = await parked(20);
    expect(
      await name({ inboxItemId: row.id, name: "Acme", country: "ΕΛ" }),
    ).toMatchObject({ ok: false, error: { code: "invalid_input" } });

    await name({ inboxItemId: row.id, name: "Acme", country: "el" });

    expect(await contactsOf()).toMatchObject([{ countryCode: "GR" }]);
  });

  it("reuses the contact of exactly that name, and names the one a tax ID has", async () => {
    await name({
      inboxItemId: (await parked(21)).id,
      name: "Acme",
      taxId: "094014201",
    });

    await name({
      inboxItemId: (await parked(22)).id,
      name: " acme ",
      isNew: true,
    });
    const out = await name({
      inboxItemId: (await parked(23)).id,
      name: "Other spelling",
      taxId: "094014201",
      isNew: true,
    });

    expect(await contactsOf()).toHaveLength(1);
    expect(out).toMatchObject({ ok: true, data: { supplier: "Acme" } });
  });

  it("reuses a name only for the country typed, and says which one it owes", async () => {
    const book = async (n: number, country?: string, name_ = "Acme") =>
      name({
        inboxItemId: (await parked(n)).id,
        name: name_,
        ...(country && { country }),
        isNew: true,
      });
    await book(41, "GR");

    const german = await book(42, "DE");
    const again = await book(43, "DE");

    const made = await contactsOf();
    expect(made.map((c) => c.countryCode).sort()).toEqual(["DE", "GR"]);
    expect(german).toMatchObject({ data: { supplier: "Acme (DE)" } });
    expect(again).toMatchObject({ data: { supplier: "Acme (DE)" } });

    await db()
      .insert(contacts)
      .values({
        orgId,
        type: "supplier",
        classification: "business",
        displayName: "Nowhere",
      } as typeof contacts.$inferInsert);
    await book(44, "DE", "Nowhere");
    expect(await contactsOf()).toHaveLength(3);
  });

  it("says why a record cannot be booked: no rate for its currency", async () => {
    const row = await parked(24);
    await db()
      .update(inboxItems)
      .set({ currency: "XXX" })
      .where(eq(inboxItems.id, row.id));

    expect(await name({ inboxItemId: row.id, name: "Acme" })).toMatchObject({
      ok: false,
      error: { issues: [{ path: "reason", message: "currency" }] },
    });
    expect(await contactsOf()).toHaveLength(0);
  });

  it("books nothing when the record changed after it was planned", async () => {
    const row = await parked(25);
    const { bookRecordForSupplier, planRecordWithoutSupplier } =
      await import("@/lib/inbox");
    const { prepareReceivedFromRow } = await import("@/lib/country");
    const planned = await planRecordWithoutSupplier(
      orgId,
      row.id,
      prepareReceivedFromRow,
    );
    await db()
      .update(inboxItems)
      .set({ updatedAt: new Date(row.updatedAt.getTime() + 1000) })
      .where(eq(inboxItems.id, row.id));

    const out = await db().transaction((tx) =>
      bookRecordForSupplier(tx, orgId, row.id, {
        plan: planned as never,
        supplier: async () => {
          throw new Error("no contact is asked for");
        },
      }),
    );

    expect(out).toEqual({ kind: "changed" });
    expect(await billsOf()).toHaveLength(0);
  });

  it("owes no contact of another organisation", async () => {
    const theirs = await seedOrg(db(), `record-supplier-theirs-${slug}`);
    const [foreign] = await db()
      .insert(contacts)
      .values({
        orgId: theirs,
        type: "supplier",
        classification: "business",
        displayName: "Theirs",
      })
      .returning();
    const row = await parked(26);

    const out = await name({
      inboxItemId: row.id,
      contactId: foreign.id,
    });

    expect(out).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await billsOf()).toHaveLength(0);
  });

  it("answers the second tab with the bill the first one made", async () => {
    const row = await parked(27);
    await name({ inboxItemId: row.id, name: "Acme" });

    const second = await name({ inboxItemId: row.id, name: "Acme" });

    const [bill, ...more] = await billsOf();
    expect(more).toHaveLength(0);
    expect(second).toMatchObject({
      ok: true,
      data: { kind: "booked", id: bill.id, own: true },
    });
  });

  it("keeps the country of a tax ID outside the EU", async () => {
    const row = await parked(28);

    await name({
      inboxItemId: row.id,
      name: "Acme Inc",
      taxId: "123456789",
      country: "US",
    });

    expect(await contactsOf()).toMatchObject([{ countryCode: "US" }]);
    expect(await billsOf()).toMatchObject([
      { counterpartyTaxId: "123456789", counterpartyCountry: "US" },
    ]);
  });

  it("books a mail file that named nobody", async () => {
    const [row] = await db()
      .insert(inboxItems)
      .values({
        orgId,
        direction: "purchase",
        kind: "bill",
        source: "mailbox",
        externalRef: `mail-nameless-${slug}`,
        fileId: (
          await seedFile(db(), orgId, {
            sha256: "c".repeat(64),
            originalName: "scan.pdf",
            storageKey: `${orgId}/sources/scan.pdf`,
          })
        ).id,
        amount: "80.00",
        currency: "EUR",
        issueDate: FIXTURE_DAY,
        buildFailure: "supplier_required",
      })
      .returning();

    const out = await name({ inboxItemId: row.id, name: "Acme" });

    expect(out).toMatchObject({ ok: true, data: { kind: "saved" } });
    expect(await billsOf()).toMatchObject([{ payableTotal: "80.00" }]);
  });
});
