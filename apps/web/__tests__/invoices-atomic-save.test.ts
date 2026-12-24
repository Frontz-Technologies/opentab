import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  users,
  contacts,
  invoices,
  invoiceItems,
  invoiceSequences,
  activities,
  quotes,
  quoteItems,
  QUOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import { INVOICE_SAVE_FAILED_CODE, RATE_UNAVAILABLE_CODE } from "@/lib/config";
import { getFxRateWithFallback } from "@/lib/fx";
import { ACTIVITY_TYPE } from "@/lib/entities";

// An invoice and its lines are saved together or not at all. A trigger makes
// the second line (or the activity entry) fail, and every table is compared
// before and after.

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
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/country/submit-invoice", () => ({
  submitInvoiceThroughPlugins: vi.fn().mockResolvedValue([]),
  cancelInvoiceOnPlugins: vi.fn().mockResolvedValue([]),
}));

import {
  createInvoice,
  updateInvoice,
  publishInvoice,
} from "@/app/(app)/invoices/actions";
import { convertToInvoice } from "@/app/(app)/quotes/actions";

describe("invoice saves are atomic", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const ddl = [
      `CREATE FUNCTION fail_invoice_item() RETURNS trigger AS $$
        BEGIN
          IF NEW.name = '${FAIL_NAME}' THEN
            RAISE EXCEPTION 'injected line insert failure';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql`,
      `CREATE TRIGGER fail_invoice_item_trg BEFORE INSERT ON invoice_item
        FOR EACH ROW EXECUTE FUNCTION fail_invoice_item()`,
      `CREATE FUNCTION fail_activity() RETURNS trigger AS $$
        BEGIN
          IF current_setting('test.fail_activity', true) = '1' THEN
            RAISE EXCEPTION 'injected activity failure';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql`,
      `CREATE TRIGGER fail_activity_trg BEFORE INSERT ON activities
        FOR EACH ROW EXECUTE FUNCTION fail_activity()`,
    ];
    for (const statement of ddl) await ctx.db.execute(sql.raw(statement));

    await ctx.db
      .insert(users)
      .values({ id: "u1", email: "u1@e.test", name: "User" });
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-963", countryCode: "GR" })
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
    getSessionMock.mockResolvedValue({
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
    });
  });

  afterAll(async () => {
    await teardown();
  });

  async function snapshot() {
    const db = dbHolder.current;
    const sorted = (rows: unknown[]) =>
      rows.map((r) => JSON.stringify(r)).sort();
    return {
      invoices: sorted(await db.select().from(invoices)),
      lines: sorted(await db.select().from(invoiceItems)),
      activities: sorted(await db.select().from(activities)),
      quotes: sorted(await db.select().from(quotes)),
      sequences: sorted(await db.select().from(invoiceSequences)),
    };
  }

  async function failActivities<T>(run: () => Promise<T>): Promise<T> {
    await dbHolder.current.execute(
      sql`select set_config('test.fail_activity', '1', false)`,
    );
    try {
      return await run();
    } finally {
      await dbHolder.current.execute(
        sql`select set_config('test.fail_activity', '0', false)`,
      );
    }
  }

  function line(
    name: string,
    sortOrder: number,
    taxRate = "0.00",
    productId?: string,
  ) {
    return {
      sortOrder,
      name,
      quantity: "1",
      unitPrice: "10.00",
      taxRate,
      ...(productId ? { productId } : {}),
    };
  }

  function invoiceForm(
    items: ReturnType<typeof line>[],
    publish = false,
    over: { currencyCode?: string; contactId?: string } = {},
  ) {
    const fd = new FormData();
    fd.set("contactId", over.contactId ?? contactId);
    fd.set("issueDate", "2026-04-01");
    fd.set("currencyCode", over.currencyCode ?? "EUR");
    fd.set("contactName", "Client");
    fd.set("items", JSON.stringify(items));
    if (publish) fd.set("publish", "true");
    return fd;
  }

  async function seedDraft() {
    const [invoice] = await dbHolder.current
      .insert(invoices)
      .values({
        orgId,
        contactId,
        issueDate: "2026-04-01",
        currencyCode: "EUR",
        contactName: "Original",
        subtotal: "20.00",
        total: "20.00",
        balance: "20.00",
      })
      .returning();
    await dbHolder.current.insert(invoiceItems).values(
      ["Old A", "Old B"].map((name, i) => ({
        invoiceId: invoice.id,
        sortOrder: i,
        name,
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0.00",
        taxAmount: "0.00",
        lineTotal: "10.00",
      })),
    );
    return invoice;
  }

  const saveFailed = { _: [INVOICE_SAVE_FAILED_CODE] };

  it("create: a failing second line leaves nothing behind", async () => {
    const before = await snapshot();
    const result = await createInvoice(
      invoiceForm([line("Fine", 0), line(FAIL_NAME, 1)]),
    );
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({ success: false, error: saveFailed });
  });

  it("create and publish: a failing line uses up no number", async () => {
    const before = await snapshot();
    const result = await createInvoice(
      invoiceForm([line("Fine", 0), line(FAIL_NAME, 1)], true),
    );
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({ success: false, error: saveFailed });
  });

  it("a failed save logs the error code, not the customer data", async () => {
    const lines: string[] = [];
    const spies = (["log", "error", "warn", "info"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a) => {
        lines.push(a.map(String).join(" "));
      }),
    );
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        lines.push(String(chunk));
        return true;
      });
    const result = await createInvoice(
      invoiceForm([line("Secret Customer Ltd", 0), line(FAIL_NAME, 1)]),
    );
    spies.forEach((s) => s.mockRestore());
    write.mockRestore();
    expect(result).toMatchObject({ success: false });
    const logged = lines.join("\n");
    expect(logged).toContain("invoice save failed");
    expect(logged).not.toContain("Secret Customer Ltd");
  });

  it("create with a line total past the column is refused up front and writes nothing", async () => {
    const before = await snapshot();
    const huge = {
      sortOrder: 0,
      name: "Huge",
      quantity: "1000000",
      unitPrice: "1000000.00",
      taxRate: "0.00",
    };
    const result = await createInvoice(invoiceForm([huge]));
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({ success: false });
    expect(result).not.toMatchObject({ error: saveFailed });
  });

  it("create: no exchange rate gives a code, not a thrown error", async () => {
    const before = await snapshot();
    vi.mocked(getFxRateWithFallback).mockRejectedValueOnce(
      new Error("getFxRate: no rate available for USD to EUR"),
    );
    const result = await createInvoice(
      invoiceForm([line("A", 0)], false, { currencyCode: "USD" }),
    );
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({
      success: false,
      error: { _: [RATE_UNAVAILABLE_CODE] },
    });
  });

  it("edit: no exchange rate gives a code and keeps the draft", async () => {
    const draft = await seedDraft();
    const before = await snapshot();
    vi.mocked(getFxRateWithFallback).mockRejectedValueOnce(
      new Error("getFxRate: no rate available for USD to EUR"),
    );
    const result = await updateInvoice(
      draft.id,
      invoiceForm([line("A", 0)], false, { currencyCode: "USD" }),
    );
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({
      success: false,
      error: { _: [RATE_UNAVAILABLE_CODE] },
    });
  });

  it("create with a missing contact or product names the cause", async () => {
    const before = await snapshot();
    const notFound = {
      success: false,
      error: { _: ["Referenced contact or product not found"] },
    };
    const noContact = await createInvoice(
      invoiceForm([line("A", 0)], false, { contactId: crypto.randomUUID() }),
    );
    expect(noContact).toMatchObject(notFound);
    const noProduct = await createInvoice(
      invoiceForm([line("A", 0, "0.00", crypto.randomUUID())]),
    );
    expect(noProduct).toMatchObject(notFound);
    expect(await snapshot()).toEqual(before);
  });

  it("create and publish: created sorts before published", async () => {
    const result = await createInvoice(invoiceForm([line("A", 0)], true));
    if (!result.success || !result.invoice) throw new Error("not saved");
    const acts = (await snapshot()).activities
      .map((r) => JSON.parse(r))
      .filter((a) => a.entityId === result.invoice.id);
    const at = (type: string) =>
      Date.parse(acts.find((a) => a.type === type).createdAt);
    expect(at(ACTIVITY_TYPE.INVOICE_CREATED)).toBeLessThan(
      at(ACTIVITY_TYPE.INVOICE_PUBLISHED),
    );
  });

  it("create: header, lines and both activities land together", async () => {
    const result = await createInvoice(
      invoiceForm([line("A", 0), line("B", 1)], true),
    );
    if (!result.success || !result.invoice) throw new Error("not saved");
    const snap = await snapshot();
    const created = snap.invoices
      .map((r) => JSON.parse(r))
      .find((r) => r.id === result.invoice.id);
    expect(created.status).toBe(INVOICE_STATUS.PUBLISHED);
    expect(created.invoiceNumber).toMatch(/^INV-/);
    const lines = snap.lines.map((r) => JSON.parse(r));
    expect(lines.filter((l) => l.invoiceId === created.id)).toHaveLength(2);
    const acts = snap.activities.map((r) => JSON.parse(r));
    expect(
      acts.filter((a) => a.entityId === created.id).map((a) => a.type),
    ).toEqual(
      expect.arrayContaining([
        ACTIVITY_TYPE.INVOICE_CREATED,
        ACTIVITY_TYPE.INVOICE_PUBLISHED,
      ]),
    );
  });

  it("edit: a failing second line keeps the old lines and header", async () => {
    const draft = await seedDraft();
    const before = await snapshot();
    const result = await updateInvoice(
      draft.id,
      invoiceForm([line("New A", 0), line(FAIL_NAME, 1)]),
    );
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({ success: false, error: saveFailed });
  });

  it("edit: a failing activity entry rolls the edit back", async () => {
    const draft = await seedDraft();
    const before = await snapshot();
    const result = await failActivities(() =>
      updateInvoice(draft.id, invoiceForm([line("New A", 0)])),
    );
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({ success: false, error: saveFailed });
  });

  it("edit: replaces the lines and writes the activity", async () => {
    const draft = await seedDraft();
    const result = await updateInvoice(
      draft.id,
      invoiceForm([line("Only", 0)]),
    );
    expect(result).toEqual({ success: true });
    const snap = await snapshot();
    const names = snap.lines
      .map((r) => JSON.parse(r))
      .filter((l) => l.invoiceId === draft.id)
      .map((l) => l.name);
    expect(names).toEqual(["Only"]);
    expect(
      snap.activities
        .map((r) => JSON.parse(r))
        .some(
          (a) =>
            a.entityId === draft.id && a.type === ACTIVITY_TYPE.INVOICE_UPDATED,
        ),
    ).toBe(true);
  });

  it("publish: a failing activity entry keeps the draft and its number free", async () => {
    const draft = await seedDraft();
    const before = await snapshot();
    const result = await failActivities(() => publishInvoice(draft.id));
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({
      success: false,
      error: INVOICE_SAVE_FAILED_CODE,
    });

    // The number the failed publish would have taken is still free.
    const again = await publishInvoice(draft.id);
    expect(again).toEqual({ success: true });
    const [row] = (await snapshot()).invoices
      .map((r) => JSON.parse(r))
      .filter((r) => r.id === draft.id);
    const [seq] = (await snapshot()).sequences.map((r) => JSON.parse(r));
    expect(row.invoiceNumber).toBe(
      `INV-${String(seq.nextNumber - 1).padStart(4, "0")}`,
    );
  });

  it("convert: a failing second line leaves the quote accepted and no invoice", async () => {
    const [quote] = await dbHolder.current
      .insert(quotes)
      .values({
        orgId,
        contactId,
        quoteNumber: "QTE-0963",
        status: QUOTE_STATUS.ACCEPTED,
        issueDate: "2026-04-01",
        currencyCode: "EUR",
        contactName: "Client",
      })
      .returning();
    await dbHolder.current.insert(quoteItems).values(
      ["Fine", FAIL_NAME].map((name, i) => ({
        quoteId: quote.id,
        sortOrder: i,
        name,
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0.00",
        taxAmount: "0.00",
        lineTotal: "10.00",
      })),
    );
    const before = await snapshot();
    const result = await convertToInvoice(quote.id);
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({
      success: false,
      error: INVOICE_SAVE_FAILED_CODE,
    });
  });
});
