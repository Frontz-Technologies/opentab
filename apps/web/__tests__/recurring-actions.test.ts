import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  recurringInvoices,
  recurringInvoiceItems,
} from "@opentab/db/schema";

// updateRecurring and createRecurring write a header plus N item rows.
// They must do it in one transaction, so a failing item insert leaves
// the database exactly as it was. The failure is injected with a
// trigger that rejects any item named FAIL_NAME, so the second insert
// throws regardless of how the action issues its queries.

const FAIL_NAME = "FAIL-INSERT";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/session", () => ({
  getSession: getSessionMock,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  createRecurring,
  updateRecurring,
} from "@/app/(app)/recurring/actions";

describe("recurring invoice actions: atomic writes", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    await ctx.db.execute(
      sql.raw(`
        CREATE FUNCTION fail_recurring_item() RETURNS trigger AS $$
        BEGIN
          IF NEW.name = '${FAIL_NAME}' THEN
            RAISE EXCEPTION 'injected item insert failure';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql
      `),
    );
    await ctx.db.execute(
      sql.raw(`
        CREATE TRIGGER fail_recurring_item_trg
        BEFORE INSERT ON recurring_invoice_item
        FOR EACH ROW EXECUTE FUNCTION fail_recurring_item()
      `),
    );

    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-r-348", countryCode: "GR" })
      .returning();
    orgId = org.id;
    const [contact] = await ctx.db
      .insert(contacts)
      .values({
        orgId,
        type: "client",
        classification: "business",
        displayName: "Client",
      })
      .returning();
    contactId = contact.id;
  });

  afterAll(async () => {
    await teardown();
  });

  function ownerSession() {
    return {
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: {
        id: orgId,
        name: "Org",
        slug: "org",
        countryCode: "GR",
        defaultCurrency: "EUR",
        fiscalYearStart: 1,
        taxId: null,
        taxAuthority: null,
        addressLine1: null,
        addressLine2: null,
        city: null,
        postalCode: null,
        region: null,
        phone: null,
        setupCompletedSteps: [],
        isDemo: false,
      },
    };
  }

  function item(name: string, sortOrder: number) {
    return {
      sortOrder,
      name,
      quantity: "1",
      unitPrice: "10.00",
      taxRate: "0.00",
    };
  }

  // `notes` doubles as the marker that tells rows of one test apart.
  function recurringForm(items: ReturnType<typeof item>[], notes: string) {
    const fd = new FormData();
    fd.set("contactId", contactId);
    fd.set("frequency", "4");
    fd.set("startDate", "2026-04-01");
    fd.set("nextSendDate", "2026-05-01");
    fd.set("currencyCode", "EUR");
    fd.set("notes", notes);
    fd.set("items", JSON.stringify(items));
    return fd;
  }

  async function seedRecurring() {
    getSessionMock.mockResolvedValue(ownerSession());
    const [rec] = await dbHolder.current
      .insert(recurringInvoices)
      .values({
        orgId,
        contactId,
        startDate: "2026-04-01",
        nextSendDate: "2026-05-01",
        notes: "original notes",
      })
      .returning();
    await dbHolder.current.insert(recurringInvoiceItems).values([
      {
        recurringInvoiceId: rec.id,
        sortOrder: 0,
        name: "Original A",
        quantity: "1",
        unitPrice: "10.00",
        lineTotal: "10.00",
      },
      {
        recurringInvoiceId: rec.id,
        sortOrder: 1,
        name: "Original B",
        quantity: "1",
        unitPrice: "20.00",
        lineTotal: "20.00",
      },
    ]);
    return rec;
  }

  async function itemNames(recurringId: string) {
    const rows = await dbHolder.current
      .select()
      .from(recurringInvoiceItems)
      .where(eq(recurringInvoiceItems.recurringInvoiceId, recurringId));
    return rows.sort((a, b) => a.sortOrder - b.sortOrder).map((r) => r.name);
  }

  it("updateRecurring replaces header and items on success", async () => {
    const rec = await seedRecurring();

    const result = await updateRecurring(
      rec.id,
      recurringForm([item("New 1", 0), item("New 2", 1)], "new notes"),
    );
    expect(result.success).toBe(true);

    const [row] = await dbHolder.current
      .select()
      .from(recurringInvoices)
      .where(eq(recurringInvoices.id, rec.id));
    expect(row.notes).toBe("new notes");
    expect(await itemNames(rec.id)).toEqual(["New 1", "New 2"]);
  });

  it("updateRecurring leaves header and items untouched when the second item insert fails", async () => {
    const rec = await seedRecurring();

    await expect(
      updateRecurring(
        rec.id,
        recurringForm([item("New 1", 0), item(FAIL_NAME, 1)], "new notes"),
      ),
    ).rejects.toThrow();

    const [row] = await dbHolder.current
      .select()
      .from(recurringInvoices)
      .where(eq(recurringInvoices.id, rec.id));
    expect(row.notes).toBe("original notes");
    expect(await itemNames(rec.id)).toEqual(["Original A", "Original B"]);
  });

  it("createRecurring stores header and items on success", async () => {
    getSessionMock.mockResolvedValue(ownerSession());

    const result = await createRecurring(
      recurringForm([item("One", 0), item("Two", 1)], "create ok"),
    );
    expect(result.success).toBe(true);
    if (!result.success || !result.recurring) {
      throw new Error("create failed");
    }
    expect(await itemNames(result.recurring.id)).toEqual(["One", "Two"]);
  });

  it("createRecurring leaves no header row when the second item insert fails", async () => {
    getSessionMock.mockResolvedValue(ownerSession());

    await expect(
      createRecurring(
        recurringForm([item("One", 0), item(FAIL_NAME, 1)], "create failing"),
      ),
    ).rejects.toThrow();

    const rows = await dbHolder.current
      .select()
      .from(recurringInvoices)
      .where(eq(recurringInvoices.notes, "create failing"));
    expect(rows).toHaveLength(0);
  });
});
