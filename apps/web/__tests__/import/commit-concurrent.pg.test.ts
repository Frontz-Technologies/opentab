/**
 * Two imports of the same file at the same moment, on real PostgreSQL: every
 * invoice, line and VAT total exists once. Runs only when TENANCY_PG=1 and
 * DATABASE_URL names a migrated database owned by a superuser (see
 * tenancy.pg.test.ts). The imports run as a temporary member of the runtime role.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, ilike, inArray, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  INVOICE_STATUS,
  activities,
  contacts,
  expenses,
  invoiceItems,
  invoices,
  organisations,
  users,
} from "@opentab/db/schema";

const { holder, getSessionMock, fakeFiles } = vi.hoisted(() => ({
  holder: { owner: null as unknown, app: null as unknown },
  getSessionMock: vi.fn(),
  // One file per import id, so imports at the same moment read their own.
  fakeFiles: new Map<string, Buffer>(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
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
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async (key: string) =>
    fakeFiles.get(key.split("/").pop()!.replace(".csv", ""))!,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));

import { commitImport } from "../../app/(app)/import/[entity]/actions";

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "import-pg-test";
const ROLE = `import_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;
const orgId = randomUUID();
const userId = `u-${randomUUID()}`;

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("two imports of one file at the same moment", () => {
  let owner: ReturnType<typeof createDb>;
  let appPool: ReturnType<typeof createDb>;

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
    // imports overlap on every run.
    await owner.execute(
      sql.raw(`
        create function slow_import_item() returns trigger as $$
        begin
          if new.name like 'SLOW-%' then perform pg_sleep(0.5); end if;
          if new.name = 'BAD' then
            raise exception 'refused line' using errcode = '23514';
          end if;
          return new;
        end;
        $$ language plpgsql`),
    );
    await owner.execute(
      sql.raw(`
        create trigger slow_import_item_trg before insert on invoice_item
        for each row execute function slow_import_item()`),
    );

    // A header named O-* takes a moment to insert, so two files that list the
    // same documents in opposite order meet in the middle on every run.
    await owner.execute(
      sql.raw(`
        create function slow_import_header() returns trigger as $$
        begin
          if to_jsonb(new)::text like '%"O-%' then perform pg_sleep(0.2); end if;
          return new;
        end;
        $$ language plpgsql`),
    );
    for (const table of ["invoice", "expense"]) {
      await owner.execute(
        sql.raw(`
          create trigger slow_import_header_trg before insert on ${table}
          for each row execute function slow_import_header()`),
      );
    }

    // A repair keeps its transaction open for a moment, so a second import
    // reads the header before the first has committed unless the row is locked.
    await owner.execute(
      sql.raw(`
        create function slow_import_repair() returns trigger as $$
        begin
          if new.tax_amount <> old.tax_amount then perform pg_sleep(0.5); end if;
          return new;
        end;
        $$ language plpgsql`),
    );
    await owner.execute(
      sql.raw(`
        create trigger slow_import_repair_trg before update on invoice
        for each row execute function slow_import_repair()`),
    );

    // A new contact named Slow* takes a moment to insert, so two files that
    // both lack it meet in the middle unless contact lookups take turns.
    await owner.execute(
      sql.raw(`
        create function slow_import_contact() returns trigger as $$
        begin
          if new.display_name ilike 'slow%' then perform pg_sleep(0.5); end if;
          return new;
        end;
        $$ language plpgsql`),
    );
    await owner.execute(
      sql.raw(`
        create trigger slow_import_contact_trg before insert on contact
        for each row execute function slow_import_contact()`),
    );

    await owner
      .insert(users)
      .values({ id: userId, email: `${userId}@e.test`, name: "User" });
    await owner
      .insert(organisations)
      .values({ id: orgId, name: "Org", slug: `org-${orgId}` });
    await owner.insert(contacts).values({ orgId, displayName: "Acme Co" });
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: userId },
      role: "owner",
    });
  });

  afterAll(async () => {
    await owner.delete(expenses).where(eq(expenses.orgId, orgId));
    await owner.delete(invoices).where(eq(invoices.orgId, orgId));
    await owner.delete(activities).where(eq(activities.orgId, orgId));
    await owner.delete(contacts).where(inArray(contacts.orgId, [orgId]));
    await owner.execute(
      sql.raw("drop trigger if exists slow_import_contact_trg on contact"),
    );
    await owner.execute(
      sql.raw("drop function if exists slow_import_contact()"),
    );
    await owner.delete(organisations).where(eq(organisations.id, orgId));
    await owner.delete(users).where(eq(users.id, userId));
    await owner.execute(
      sql.raw("drop trigger if exists slow_import_item_trg on invoice_item"),
    );
    await owner.execute(sql.raw("drop function if exists slow_import_item()"));
    for (const table of ["invoice", "expense"]) {
      await owner.execute(
        sql.raw(`drop trigger if exists slow_import_header_trg on ${table}`),
      );
    }
    await owner.execute(
      sql.raw("drop function if exists slow_import_header()"),
    );
    await owner.execute(
      sql.raw("drop trigger if exists slow_import_repair_trg on invoice"),
    );
    await owner.execute(
      sql.raw("drop function if exists slow_import_repair()"),
    );
    await appPool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  const mapping = {
    invoiceNumber: "invoiceNumber",
    issueDate: "issueDate",
    contactName: "contactName",
    total: "total",
    itemName: "itemName",
    quantity: "quantity",
    unitPrice: "unitPrice",
    taxRate: "taxRate",
  };

  function importFile(
    numbers: string[],
    item = (n: string) => `SLOW-${n}`,
    contact = "Acme Co",
  ) {
    const lines = [
      Object.keys(mapping).join(","),
      ...numbers.map((n) =>
        [n, "2026-04-25", contact, "124.00", item(n), "1", "100.00", "24"].join(
          ",",
        ),
      ),
    ];
    const importId = `tmp_${randomUUID()}`;
    fakeFiles.set(importId, Buffer.from(lines.join("\n")));
    return commitImport({
      entityKey: "invoices",
      importId,
      mapping,
      skippedByUser: [],
      autoCreateToggles: {},
    });
  }

  async function stateOf(numbers: string[]) {
    const headers = await owner
      .select()
      .from(invoices)
      .where(inArray(invoices.invoiceNumber, numbers));
    const lines = await owner
      .select()
      .from(invoiceItems)
      .where(
        inArray(
          invoiceItems.invoiceId,
          headers.map((h) => h.id),
        ),
      );
    return { headers, lines };
  }

  it("a new file is saved once", async () => {
    const numbers = ["P-1", "P-2", "P-3"];
    const [a, b] = await Promise.all([
      importFile(numbers),
      importFile(numbers),
    ]);
    expect(a.created + b.created).toBe(3);
    expect(a.skippedDup + b.skippedDup).toBe(3);

    const { headers, lines } = await stateOf(numbers);
    expect(headers).toHaveLength(3);
    expect(lines).toHaveLength(3);
    expect(headers.map((h) => h.taxAmount)).toEqual([
      "24.00",
      "24.00",
      "24.00",
    ]);
  });

  it("two files that name a new customer in two spellings make one contact", async () => {
    const [a, b] = await Promise.all([
      importFile(["C-1"], () => "Hours", "Slow Co"),
      importFile(["C-2"], () => "Hours", "SLOW CO"),
    ]);
    expect([a.created, a.failed, b.created, b.failed]).toEqual([1, 0, 1, 0]);
    const made = await owner
      .select()
      .from(contacts)
      .where(
        and(eq(contacts.orgId, orgId), ilike(contacts.displayName, "slow%")),
      );
    expect(made).toHaveLength(1);
    const { headers } = await stateOf(["C-1", "C-2"]);
    expect(new Set(headers.map((h) => h.contactId))).toEqual(
      new Set([made[0].id]),
    );
  });

  it("a refused document in the middle of a file leaves the others saved, with no error", async () => {
    // Retrying the batch by document needs a savepoint that postgres.js accepts:
    // a raw one fails the whole transaction here, though PGlite lets it pass.
    const numbers = ["R-1", "R-2", "R-3"];
    const result = await importFile(numbers, (n) =>
      n === "R-2" ? "BAD" : "Hours",
    );
    expect(result).toMatchObject({ created: 2, failed: 1 });
    const { headers, lines } = await stateOf(numbers);
    expect(headers.map((h) => h.invoiceNumber).sort()).toEqual(["R-1", "R-3"]);
    expect(lines).toHaveLength(2);
  });

  it("files with the same documents in opposite order are saved once, with no deadlock", async () => {
    const numbers = ["O-1", "O-2", "O-3", "O-4"];
    const hours = () => "Hours";
    const [a, b] = await Promise.all([
      importFile(numbers, hours),
      importFile([...numbers].reverse(), hours),
    ]);
    expect(a.created + b.created).toBe(4);
    expect(a.skippedDup + b.skippedDup).toBe(4);
    expect([a.failed, b.failed]).toEqual([0, 0]);
    const { headers, lines } = await stateOf(numbers);
    expect(headers).toHaveLength(4);
    expect(lines).toHaveLength(4);
    expect(headers.map((h) => h.taxAmount)).toEqual(Array(4).fill("24.00"));
    expect(await importFile(numbers, hours)).toMatchObject({
      created: 0,
      skippedDup: 4,
    });
  });

  it("expense files with the same rows in opposite order are saved once, with no deadlock", async () => {
    const refs = ["O-1", "O-2", "O-3", "O-4"];
    const importExpenses = (list: string[]) => {
      const head = "expenseDate,total,supplierInvoiceNumber";
      const importId = `tmp_${randomUUID()}`;
      fakeFiles.set(
        importId,
        Buffer.from(
          [head, ...list.map((r) => `2026-04-25,100.00,${r}`)].join("\n"),
        ),
      );
      return commitImport({
        entityKey: "expenses",
        importId,
        mapping: {
          expenseDate: "expenseDate",
          total: "total",
          supplierInvoiceNumber: "supplierInvoiceNumber",
        },
        skippedByUser: [],
        autoCreateToggles: {},
      });
    };
    const [a, b] = await Promise.all([
      importExpenses(refs),
      importExpenses([...refs].reverse()),
    ]);
    expect(a.created + b.created).toBe(4);
    expect([a.failed, b.failed]).toEqual([0, 0]);
    const rows = await owner
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((r) => r.expenseNumber)).size).toBe(4);
    expect(await importExpenses(refs)).toMatchObject({ created: 0 });
  });

  it("a VAT total of 0 is repaired once, with one activity, by two imports at once", async () => {
    const [contact] = await owner
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgId));
    const { getImporter } = await import("@/lib/import/importers");
    const { computeIdempotencyKey } =
      await import("@/lib/import/core/idempotency");
    const [h] = await owner
      .insert(invoices)
      .values({
        orgId,
        contactId: contact.id,
        status: 2,
        invoiceNumber: "V-1",
        issueDate: "2026-04-25",
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: "124.00",
        taxAmount: "0.00",
        total: "124.00",
        balance: "124.00",
        contactName: "Acme Co",
        importIdempotencyKey: computeIdempotencyKey(
          getImporter("invoices").idempotencyKeyParts(
            { invoiceNumber: "V-1" } as never,
            orgId,
          ),
        ),
      })
      .returning();
    await owner.insert(invoiceItems).values({
      invoiceId: h.id,
      sortOrder: 0,
      name: "Hours",
      quantity: "1",
      unitPrice: "100.00",
      taxRate: "24.00",
      taxAmount: "24.00",
      lineTotal: "124.00",
    });
    const results = await Promise.all([
      importFile(["V-1"], () => "Hours"),
      importFile(["V-1"], () => "Hours"),
    ]);
    expect(
      results.reduce(
        (n, r) => n + ((r as { completed?: number }).completed ?? 0),
        0,
      ),
    ).toBe(1);
    const entries = await owner
      .select()
      .from(activities)
      .where(eq(activities.entityId, h.id));
    expect(entries.map((a) => a.type)).toEqual(["invoice.updated"]);
    const [after] = await owner
      .select()
      .from(invoices)
      .where(eq(invoices.id, h.id));
    expect(after.taxAmount).toBe("24.00");
  });

  it("a header left without lines by the old import gets its lines once", async () => {
    const [contact] = await owner
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgId));
    const { getImporter } = await import("@/lib/import/importers");
    const { computeIdempotencyKey } =
      await import("@/lib/import/core/idempotency");
    const numbers = ["Q-1", "Q-2"];
    for (const n of numbers) {
      await owner.insert(invoices).values({
        orgId,
        contactId: contact.id,
        status: 2,
        invoiceNumber: n,
        issueDate: "2026-04-25",
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: "124.00",
        taxAmount: "0.00",
        total: "124.00",
        balance: "124.00",
        contactName: "Acme Co",
        importIdempotencyKey: computeIdempotencyKey(
          getImporter("invoices").idempotencyKeyParts(
            { invoiceNumber: n } as never,
            orgId,
          ),
        ),
      });
    }
    await Promise.all([importFile(numbers), importFile(numbers)]);

    const { headers, lines } = await stateOf(numbers);
    expect(headers).toHaveLength(2);
    expect(lines).toHaveLength(2);
    expect(headers.map((h) => h.taxAmount)).toEqual(["24.00", "24.00"]);
  });

  it("an edit made while the import runs is not overwritten by the repair", async () => {
    const [contact] = await owner
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgId));
    const { getImporter } = await import("@/lib/import/importers");
    const { computeIdempotencyKey } =
      await import("@/lib/import/core/idempotency");
    const [h] = await owner
      .insert(invoices)
      .values({
        orgId,
        contactId: contact.id,
        status: 2,
        invoiceNumber: "E-1",
        issueDate: "2026-04-25",
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: "124.00",
        taxAmount: "0.00",
        total: "124.00",
        balance: "124.00",
        contactName: "Acme Co",
        importIdempotencyKey: computeIdempotencyKey(
          getImporter("invoices").idempotencyKeyParts(
            { invoiceNumber: "E-1" } as never,
            orgId,
          ),
        ),
      })
      .returning();
    await owner.insert(invoiceItems).values({
      invoiceId: h.id,
      sortOrder: 0,
      name: "Hours",
      quantity: "1",
      unitPrice: "100.00",
      taxRate: "24.00",
      taxAmount: "24.00",
      lineTotal: "124.00",
    });
    // The user opens the invoice for an edit: it takes the row lock a plain
    // UPDATE takes, without changing the row yet (an UPDATE would already make
    // the import wait at its header insert). Once the import is seen waiting on
    // the row, the edit cancels the invoice and commits.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let editing!: () => void;
    const started = new Promise<void>((resolve) => (editing = resolve));
    const edit = owner.transaction(async (tx) => {
      await tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(eq(invoices.id, h.id))
        .for("no key update");
      editing();
      await held;
      await tx
        .update(invoices)
        .set({ status: INVOICE_STATUS.CANCELLED })
        .where(eq(invoices.id, h.id));
    });
    await started;
    const running = importFile(["E-1"], () => "Hours");
    await vi.waitFor(
      async () => {
        const waiting = await owner.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
              where wait_event_type = 'Lock' and datname = current_database()`,
        );
        expect((waiting as unknown as { n: number }[])[0].n).toBeGreaterThan(0);
      },
      { timeout: 5_000 },
    );
    release();
    const result = await running;
    await edit;

    expect(result).toMatchObject({ completed: 0, failed: 1 });
    const [after] = await owner
      .select()
      .from(invoices)
      .where(eq(invoices.id, h.id));
    expect(after.status).toBe(INVOICE_STATUS.CANCELLED);
    expect(after.taxAmount).toBe("0.00");
    const entries = await owner
      .select()
      .from(activities)
      .where(eq(activities.entityId, h.id));
    expect(entries).toEqual([]);
  });
});
