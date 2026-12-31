import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  session: null as unknown,
}));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", async (original) => ({
  ...(await original<typeof import("@/lib/permissions")>()),
  authorizeSession: async () => h.session,
}));
// The real capabilities, run as the owner of the test organisation.
vi.mock("@/lib/capabilities/core/context", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities/core/context")>()),
  contextForWeb: async () =>
    (await import("../helpers/capability-fixtures")).ctxFor(h.db as never),
}));

import { eq } from "drizzle-orm";
import {
  contacts,
  documents,
  fiscalPeriods,
  organisations,
  users,
} from "@opentab/db/schema";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { createBill } from "@/lib/books";
import { addContactTaxFields } from "@/lib/contacts";
import { asApp } from "../books/writer-fixtures";
import { ORG, USER } from "../helpers/capability-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";

const { db, teardown } = await createTestDb();
h.db = db;
setSharedDb(db);

const { keepExpenseSupplier } =
  await import("@/app/(app)/expenses/bill-supplier-actions");
const { updateBill } = await import("@/app/(app)/expenses/bill-actions");

const OTHER = "0e6a7c38-52a1-4a39-9d6b-6a1f3c9b7d11";
const CLOSED = { path: "reason", message: "period_closed" };
const TAX_ID = "099999999";
const OTHER_ID = "088888888";
const bill = (issueDate: string, name = "Acme", taxId?: string) =>
  asApp(db, ORG, (tx) =>
    createBill(tx, {
      document: {
        orgId: ORG,
        kind: "bill",
        origin: "manual",
        counterpartyName: name,
        counterpartyTaxId: taxId,
        issueDate,
        currencyCode: "EUR",
        content: {
          mode: "computed",
          lines: [{ name: "Rent", quantity: "1", unitPrice: "100", taxes: [] }],
        },
      },
    }),
  ).then((made) => made.id);
let closed: string;
let categorised: string;
const stored = (id: string) =>
  db
    .select()
    .from(documents)
    .where(eq(documents.id, id))
    .then((r) => r[0]);

beforeAll(async () => {
  h.session = { org: { id: ORG, countryCode: "GR" }, user: { id: USER } };
  await db
    .insert(organisations)
    .values(
      testOrg({ id: ORG, name: "O", slug: "supplier", defaultCurrency: "EUR" }),
    );
  await db
    .insert(organisations)
    .values(
      testOrg({ id: OTHER, name: "P", slug: "other", defaultCurrency: "EUR" }),
    );
  await db
    .insert(users)
    .values({ id: USER, name: "U", email: "u@example.test" } as never);
  closed = await bill("2025-03-01", "Closed Ltd");
  categorised = await bill("2025-04-01");
  await db.insert(fiscalPeriods).values({
    orgId: ORG,
    startsOn: "2025-01-01",
    endsOn: "2025-12-31",
    closedAt: new Date(),
  });
});
afterAll(() => teardown());

describe("keeping the named supplier of an expense as a contact", () => {
  it("makes the contact and puts the expense on it", async () => {
    const id = await bill("2026-12-14");
    expect(await keepExpenseSupplier({ documentId: id })).toMatchObject({
      ok: true,
    });
    const [contact] = await db.select().from(contacts);
    expect(contact).toMatchObject({ company: "Acme", type: "supplier" });
    expect((await stored(id)).contactId).toBe(contact.id);
    expect(await keepExpenseSupplier({ documentId: id })).toMatchObject({
      ok: false,
    });
    expect(await db.select().from(contacts)).toHaveLength(1);
  });

  it("makes no contact when the expense cannot take it", async () => {
    const before = await db.select().from(contacts);
    expect(await keepExpenseSupplier({ documentId: closed })).toMatchObject({
      ok: false,
      error: { issues: expect.arrayContaining([CLOSED]) },
    });
    expect(await db.select().from(contacts)).toHaveLength(before.length);
  });

  it("links the contact that has the tax ID by now", async () => {
    const [existing] = await db
      .insert(contacts)
      .values({ orgId: ORG, type: "supplier", displayName: "Beta, kept" })
      .returning();
    await addContactTaxFields(db, ORG, existing.id, { vatNumber: TAX_ID });
    const id = await bill("2026-12-15", "Beta", TAX_ID);
    const before = await db.select().from(contacts);
    expect(await keepExpenseSupplier({ documentId: id })).toMatchObject({
      ok: true,
    });
    expect((await stored(id)).contactId).toBe(existing.id);
    expect(await db.select().from(contacts)).toHaveLength(before.length);
  });

  it("never links the contact of another organisation", async () => {
    const [theirs] = await db
      .insert(contacts)
      .values({ orgId: OTHER, type: "supplier", displayName: "Gamma, theirs" })
      .returning();
    await addContactTaxFields(db, OTHER, theirs.id, { vatNumber: OTHER_ID });
    const id = await bill("2026-12-16", "Gamma", OTHER_ID);
    expect(await keepExpenseSupplier({ documentId: id })).toMatchObject({
      ok: true,
    });
    const { contactId } = await stored(id);
    expect(contactId).not.toBe(theirs.id);
    const [made] = await db
      .select()
      .from(contacts)
      .where(eq(contacts.id, contactId!));
    expect(made).toMatchObject({ orgId: ORG, company: "Gamma" });
  });

  it("says the period is closed when a category is refused for it", async () => {
    expect(
      await updateBill({
        id: categorised,
        categoryId: "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11",
      }),
    ).toMatchObject({
      ok: false,
      error: { issues: expect.arrayContaining([CLOSED]) },
    });
  });
});
