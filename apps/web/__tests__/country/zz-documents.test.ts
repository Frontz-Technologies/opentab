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
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/country/countries", async () => {
  const { fixtureCountry } = await import("@opentab/country-fixture");
  return { COUNTRIES: [() => fixtureCountry] };
});

import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import { contacts, organisations } from "@opentab/db/schema";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ctxFor, setupDb } from "../helpers/capability-fixtures";

const ORG = "44444444-4444-4444-8444-444444444444";
const execute = createExecutor(
  defineRegistry(documentArea.entities, [
    ...documentKindCapabilities("invoice", { surfaces: ["web"] }),
    ...documentKindCapabilities("bill", { surfaces: ["web"] }),
  ] as never),
);

let db: Db;
let teardown: () => Promise<void>;
let contactId: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db.insert(organisations).values(
    testOrg({
      id: ORG,
      name: "Fixture",
      slug: "zz-books",
      countryCode: "ZZ",
      defaultCurrency: "EUR",
    }),
  );
  [{ id: contactId }] = await db
    .insert(contacts)
    .values({ orgId: ORG, displayName: "ZZ client", countryCode: "ZZ" })
    .returning();
});
afterAll(() => teardown());
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

async function ok(name: string, input: unknown) {
  const base = ctxFor(db);
  const result = await execute(name, input, {
    ...base,
    principal: { ...base.principal, orgId: ORG },
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  return (result as { data: Record<string, unknown> }).data;
}

const doc = () => ({
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  contactId,
  lines: [
    {
      name: "Work",
      quantity: "1",
      unitPrice: "100",
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "10" }],
    },
  ],
});

describe("a company of another country", () => {
  it("issues an invoice with its own VAT rate", async () => {
    const invoice = await ok("create_issued_invoice", doc());
    expect(invoice).toMatchObject({
      status: "issued",
      totals: { payableTotal: "110.00" },
    });
  });

  it("books a bill", async () => {
    const bill = await ok("create_bill", { ...doc(), number: "ZZ-1" });
    expect(bill).toMatchObject({
      status: "booked",
      totals: { payableTotal: "110.00" },
    });
  });
});
