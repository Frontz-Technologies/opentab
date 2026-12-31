import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
import { and, count, eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  organisations,
} from "@opentab/db/schema";

const { dbHolder, getSessionMock, fakeFileBuffer } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  fakeFileBuffer: { current: Buffer.from("") },
}));

vi.mock("next-intl/server", () => ({
  // A schema's own text stays as it is.
  getTranslations: async () => (key: string, values?: { message?: string }) =>
    key === "errorSchema" ? values?.message : key,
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
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));

import { commitImport } from "../../app/(app)/import/[entity]/actions";

let teardown: () => Promise<void>;
let orgId: string;

function importContacts(csv: string) {
  fakeFileBuffer.current = Buffer.from(csv);
  return commitImport({
    entityKey: "contacts",
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping: { name: "company", vat: "vatNumber", country: "countryCode" },
    skippedByUser: [],
    autoCreateToggles: {},
  });
}

const identifiersOf = (org: string) =>
  dbHolder.current
    .select()
    .from(contactIdentifiers)
    .where(eq(contactIdentifiers.orgId, org));

describe("contact import stores tax IDs as identifiers", () => {
  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values(
        testOrg({ name: "T", slug: "t-import-tax-ids", countryCode: "GR" }),
      )
      .returning();
    orgId = org.id;
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
  });
  afterAll(async () => {
    await teardown();
  });

  it("saves each tax ID with its contact, once even when the file is imported twice", async () => {
    const csv = [
      "name,vat,country",
      "Alpha,EL 123456789,GR",
      "Beta,DE811111111,DE",
    ].join("\n");
    const first = await importContacts(csv);
    expect(first).toMatchObject({ created: 2 });
    expect(await importContacts(csv)).toMatchObject({ created: 0 });
    const rows = await identifiersOf(orgId);
    expect(rows.map((r) => r.value).sort()).toEqual(["123456789", "811111111"]);
    const [{ n }] = await dbHolder.current
      .select({ n: count() })
      .from(contacts)
      .where(and(eq(contacts.orgId, orgId)));
    expect(n).toBe(2);
    const [alpha] = await dbHolder.current
      .select()
      .from(contacts)
      .where(eq(contacts.displayName, "Alpha"));
    expect(rows.find((r) => r.contactId === alpha.id)?.scheme).toBe("vat");
  });

  it("refuses a contact row whose tax ID cannot be read, with the reason, and saves the rest", async () => {
    const [other] = await dbHolder.current
      .insert(organisations)
      .values(
        testOrg({
          name: "Other",
          slug: "t-import-tax-ids-b",
          countryCode: "GR",
        }),
      )
      .returning();
    const result = (await importContacts(
      ["name,vat,country", "Gamma,EL 111222333,GR", "Delta,n/a,GR"].join("\n"),
    )) as { created: number; failed: number; errorCsv: string | null };
    expect(result).toMatchObject({ created: 1, failed: 1 });
    expect(result.errorCsv).toContain("Delta");
    expect(result.errorCsv).toContain("not part of a tax ID");
    const names = (
      await dbHolder.current
        .select({ name: contacts.displayName })
        .from(contacts)
        .where(eq(contacts.orgId, orgId))
    ).map((c) => c.name);
    expect(names).toContain("Gamma");
    expect(names).not.toContain("Delta");
    expect(await identifiersOf(other.id)).toHaveLength(0);
  });

  it("refuses an invoice row whose new client has an unreadable tax ID, and makes no client", async () => {
    const row = (name: string, vat: string, number: string) => ({
      invoiceNumber: number,
      issueDate: "2026-04-25",
      contactName: name,
      contactVatNumber: vat,
      total: "100.00",
      itemName: "Hours",
      quantity: "1",
      unitPrice: "100.00",
      taxRate: "0",
    });
    const rows = [
      row("Unreadable Ltd", "ΑΒΓ", "T-1"),
      row("Readable Ltd", "EL 444555666", "T-2"),
    ];
    const keys = Object.keys(rows[0]) as (keyof (typeof rows)[0])[];
    fakeFileBuffer.current = Buffer.from(
      [
        keys.join(","),
        ...rows.map((r) => keys.map((k) => r[k]).join(",")),
      ].join("\n"),
    );
    const result = (await commitImport({
      entityKey: "invoices",
      importId: "tmp_00000000-0000-4000-8000-000000000000",
      mapping: Object.fromEntries(keys.map((k) => [k, k])),
      skippedByUser: [],
      autoCreateToggles: {},
    })) as { created: number; failed: number; errorCsv: string | null };
    expect(result).toMatchObject({ created: 1, failed: 1 });
    expect(result.errorCsv).toContain("errorContactTaxIdUnreadable");
    const names = (
      await dbHolder.current
        .select({ name: contacts.displayName })
        .from(contacts)
        .where(eq(contacts.orgId, orgId))
    ).map((c) => c.name);
    expect(names).toContain("Readable Ltd");
    expect(names).not.toContain("Unreadable Ltd");
  });
});
