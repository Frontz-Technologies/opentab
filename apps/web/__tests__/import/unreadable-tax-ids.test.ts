import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
import { eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { contacts, organisations } from "@opentab/db/schema";

const { dbHolder, getSessionMock, fakeFileBuffer, logMock } = vi.hoisted(
  () => ({
    logMock: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getSessionMock: vi.fn(),
    fakeFileBuffer: { current: Buffer.from("") },
  }),
);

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
vi.mock("@/lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging")>()),
  createLogger: () => logMock,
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

const namesOf = async (org: string) =>
  (
    await dbHolder.current
      .select({ name: contacts.displayName })
      .from(contacts)
      .where(eq(contacts.orgId, org))
  ).map((c) => c.name);

describe("tax IDs that cannot be read are refused with their row", () => {
  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values(
        testOrg({ name: "T", slug: "t-unreadable-ids", countryCode: "GR" }),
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

  it("a contact row is refused with the reason, the rest is saved", async () => {
    const [other] = await dbHolder.current
      .insert(organisations)
      .values(
        testOrg({
          name: "Other",
          slug: "t-unreadable-ids-b",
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
    const names = await namesOf(orgId);
    expect(names).toContain("Gamma");
    expect(names).not.toContain("Delta");
    expect(await namesOf(other.id)).toEqual([]);
  });

  it("the log line of an import holds counters only, no row data", async () => {
    logMock.info.mockClear();
    await importContacts(
      ["name,vat,country", "Epsilon Secret Ltd,n/a,GR"].join("\n"),
    );
    const call = logMock.info.mock.calls.find(
      (c) => c[0] === "import committed",
    );
    expect(call).toBeDefined();
    expect(Object.keys(call![1]).sort()).toEqual([
      "created",
      "entityKey",
      "failed",
      "orgId",
      "skippedByUser",
      "skippedDup",
    ]);
    expect(JSON.stringify(call)).not.toMatch(/Epsilon|n\/a/);
  });

  it("an invoice row whose new client has an unreadable tax ID is refused, and no client is made", async () => {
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
    const names = await namesOf(orgId);
    expect(names).toContain("Readable Ltd");
    expect(names).not.toContain("Unreadable Ltd");
  });

  it("an invoice row whose client exists and whose tax ID cannot be read is refused with the reason", async () => {
    await dbHolder.current.insert(contacts).values({
      orgId,
      displayName: "Known Ltd",
      type: "client",
      classification: "business",
    });
    const header = [
      "invoiceNumber",
      "issueDate",
      "contactName",
      "contactVatNumber",
      "total",
      "itemName",
      "quantity",
      "unitPrice",
      "taxRate",
    ];
    const line = (number: string, vat: string) =>
      [
        number,
        "2026-04-26",
        "Known Ltd",
        vat,
        "100.00",
        "Hours",
        "1",
        "100.00",
        "0",
      ].join(",");
    fakeFileBuffer.current = Buffer.from(
      [header.join(","), line("K-1", "ΑΒΓ"), line("K-2", "EL 777888999")].join(
        "\n",
      ),
    );
    const result = (await commitImport({
      entityKey: "invoices",
      importId: "tmp_00000000-0000-4000-8000-000000000000",
      mapping: Object.fromEntries(header.map((k) => [k, k])),
      skippedByUser: [],
      autoCreateToggles: {},
    })) as { created: number; failed: number; errorCsv: string | null };
    expect(result).toMatchObject({ created: 1, failed: 1 });
    expect(result.errorCsv).toContain("K-1");
    expect(result.errorCsv).toContain("errorContactTaxIdUnreadable");
  });
});
