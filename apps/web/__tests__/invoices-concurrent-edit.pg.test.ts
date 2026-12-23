/**
 * Two edits of one draft invoice at the same moment, on real PostgreSQL: the
 * result is one of the two, never lines of one with the header of the other.
 * Runs only when TENANCY_PG=1 and DATABASE_URL names a migrated database owned
 * by a superuser (see tenancy.pg.test.ts). The edits run as a temporary member
 * of the runtime role.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  contacts,
  invoiceItems,
  invoices,
  organisations,
  users,
} from "@opentab/db/schema";

const { holder, getSessionMock } = vi.hoisted(() => ({
  holder: { owner: null as unknown, app: null as unknown },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return holder.owner;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.app;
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

import { updateInvoice } from "@/app/(app)/invoices/actions";

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "invoice-edit-pg-test";
const ROLE = `invoice_edit_${randomUUID().slice(0, 8).replace(/-/g, "")}`;
const orgId = randomUUID();
const userId = `u-${randomUUID()}`;

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("two edits of one invoice at the same moment", () => {
  let owner: ReturnType<typeof createDb>;
  let appPool: ReturnType<typeof createDb>;
  let contactId: string;
  let invoiceId: string;

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 2 });
    holder.owner = owner;
    await owner.execute(
      sql.raw(
        `create role ${ROLE} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    const url = new URL(process.env.DATABASE_URL!);
    url.username = ROLE;
    url.password = PASSWORD;
    appPool = createDb(url.toString(), { max: 4 });
    holder.app = appPool as unknown as Db;

    // A line named SLOW-* keeps its transaction open for a moment, so the two
    // edits overlap on every run.
    await owner.execute(
      sql.raw(`
        create function slow_invoice_item() returns trigger as $$
        begin
          if new.name like 'SLOW-%' then perform pg_sleep(0.4); end if;
          return new;
        end;
        $$ language plpgsql`),
    );
    await owner.execute(
      sql.raw(`
        create trigger slow_invoice_item_trg before insert on invoice_item
        for each row execute function slow_invoice_item()`),
    );

    await owner
      .insert(users)
      .values({ id: userId, email: `${userId}@e.test`, name: "User" });
    await owner
      .insert(organisations)
      .values({ id: orgId, name: "Org", slug: `org-${orgId}` });
    const [contact] = await owner
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    contactId = contact.id;
    const [invoice] = await owner
      .insert(invoices)
      .values({
        orgId,
        contactId,
        issueDate: "2026-04-01",
        currencyCode: "EUR",
        contactName: "Client",
        notes: "original",
      })
      .returning();
    invoiceId = invoice.id;
    await owner.insert(invoiceItems).values(
      ["Old A", "Old B"].map((name, sortOrder) => ({
        invoiceId,
        sortOrder,
        name,
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0.00",
        taxAmount: "0.00",
        lineTotal: "10.00",
      })),
    );
    getSessionMock.mockResolvedValue({
      user: {
        id: userId,
        email: `${userId}@e.test`,
        name: "User",
        locale: "en",
      },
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
    await owner.delete(invoices).where(eq(invoices.orgId, orgId));
    await owner.delete(contacts).where(inArray(contacts.orgId, [orgId]));
    await owner.delete(organisations).where(eq(organisations.id, orgId));
    await owner.delete(users).where(eq(users.id, userId));
    await owner.execute(
      sql.raw("drop trigger if exists slow_invoice_item_trg on invoice_item"),
    );
    await owner.execute(sql.raw("drop function if exists slow_invoice_item()"));
    await appPool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  function form(notes: string, names: string[]) {
    const fd = new FormData();
    fd.set("contactId", contactId);
    fd.set("issueDate", "2026-04-01");
    fd.set("currencyCode", "EUR");
    fd.set("contactName", "Client");
    fd.set("notes", notes);
    fd.set(
      "items",
      JSON.stringify(
        names.map((name, sortOrder) => ({
          sortOrder,
          name,
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "0.00",
        })),
      ),
    );
    return fd;
  }

  it("keeps the header and all lines of one edit", async () => {
    const a = ["SLOW-A1", "A2"];
    const b = ["SLOW-B1", "B2", "B3"];
    const [first, second] = await Promise.all([
      updateInvoice(invoiceId, form("A", a)),
      updateInvoice(invoiceId, form("B", b)),
    ]);
    expect([first.success, second.success]).toEqual([true, true]);

    const [header] = await owner
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoiceId));
    const lines = await owner
      .select()
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, invoiceId));
    const names = lines
      .sort((x, y) => x.sortOrder - y.sortOrder)
      .map((l) => l.name);
    const winner = header.notes === "A" ? a : b;
    expect(["A", "B"], "the header is one of the two edits").toContain(
      header.notes,
    );
    expect(names, "the lines are exactly those of the edit that won").toEqual(
      winner,
    );
    expect(header.total).toBe(`${winner.length * 10}.00`);
  });
});
