import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  documents,
  inboxItems,
  organisations,
  orgMemberships,
  users,
} from "@opentab/db/schema";
import {
  createTestDb,
  testOrg,
  type TestDatabase,
} from "@opentab/db/test-utils";
import { createBill } from "@/lib/books";
import {
  buildContext,
  contextForMcp,
  execute,
  todayFor,
} from "@/lib/capabilities";
import { companyToday } from "@/lib/inbox";
import { prepareBillOfRow } from "@/lib/inbox/settle-purchase";
import { asApp } from "./books/writer-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  setSharedDb(db);
});
afterAll(async () => {
  await teardown();
});

/** An organisation in `timeZone` with its owner, whose own zone differs. */
async function orgIn(timeZone: string) {
  const id = randomUUID();
  await db.insert(organisations).values(
    testOrg({
      id,
      name: "Org",
      slug: `o-${id}`,
      timeZone,
      taxSettings: { vatPeriod: "monthly" },
    }),
  );
  await db.insert(users).values({
    id,
    name: "Owner",
    email: `${id}@example.test`,
    timezone: "Pacific/Auckland",
  });
  await db
    .insert(orgMemberships)
    .values({ userId: id, orgId: id, role: "owner" });
  return id;
}

/** The context an MCP call gets, at `now`. */
async function contextAt(orgId: string, now: Date) {
  const ctx = await contextForMcp(orgId, "client", db);
  return { ...ctx!, now: () => now };
}

// 23:30 UTC on the last day of January: already February in Berlin.
const NIGHT = new Date("2027-01-31T23:30:00Z");

describe.each([
  ["Europe/Lisbon", "2027-01-31", "2027-01-01", null],
  ["Europe/Berlin", "2027-02-01", "2027-02-01", "100.00"],
])("a company in %s at 23:30 UTC", (zone, day, periodStart, paid) => {
  let org: string;
  beforeAll(async () => {
    org = await orgIn(zone);
  });

  it("has its own day, whatever the user's zone", async () => {
    expect(await companyToday(db, org, NIGHT)).toBe(day);
    expect(todayFor(await contextAt(org, NIGHT))).toBe(day);
  });

  it("dates a bill whose record states no date on that day", async () => {
    const [row] = await db
      .insert(inboxItems)
      .values({
        orgId: org,
        direction: "purchase",
        kind: "bill",
        source: "mydata_received",
        externalRef: "no-date",
        counterpartyName: "Acme",
        currency: "EUR",
        amountTotal: "100.00",
      })
      .returning();
    vi.useFakeTimers({ toFake: ["Date"], now: NIGHT });
    try {
      const { bill } = await prepareBillOfRow(row);
      expect(bill.document.issueDate).toBe(day);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the VAT period of that day", async () => {
    const result = await execute(
      "get_vat_position",
      {},
      await contextAt(org, NIGHT),
    );
    expect(result).toMatchObject({
      ok: true,
      data: { period: { start: periodStart } },
    });
  });

  it("pays a bill dated 1 February by itself only from that day", async () => {
    const today = await companyToday(db, org, NIGHT);
    const { id } = await asApp(db, org, (tx) =>
      createBill(tx, {
        document: {
          orgId: org,
          kind: "bill",
          origin: "manual",
          counterpartyName: "Acme",
          issueDate: "2027-02-01",
          currencyCode: "EUR",
          content: {
            mode: "computed",
            lines: [
              { name: "Rent", quantity: "1", unitPrice: "100", taxes: [] },
            ],
          },
        },
        paid: { origin: "record", today },
      }),
    );
    const [bill] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, id));
    expect(bill.paidTotal).toBe(paid ?? "0.00");
  });
});

describe("a change of the company's zone", () => {
  const save = async (orgId: string, timeZone: string) =>
    execute(
      "update_organisation_settings",
      { timeZone },
      buildContext({
        ...(await contextAt(orgId, NIGHT)),
        principal: { orgId, userId: orgId, role: "owner", demo: false },
        countryCode: "CH",
        baseCurrency: "EUR",
        locale: "en",
        timeZone: "UTC",
        db,
      }),
    );

  it("moves today at once, on screens, capabilities and jobs", async () => {
    const org = await orgIn("Europe/Lisbon");
    expect(await save(org, "Europe/Berlin")).toMatchObject({ ok: true });
    expect(await companyToday(db, org, NIGHT)).toBe("2027-02-01");
    expect(todayFor(await contextAt(org, NIGHT))).toBe("2027-02-01");
  });

  it("stores the runtime's name of a zone", async () => {
    const org = await orgIn("UTC");
    await save(org, "Asia/Kolkata");
    const [row] = await db
      .select()
      .from(organisations)
      .where(eq(organisations.id, org));
    expect(row.timeZone).toBe("Asia/Calcutta");
  });

  it.each(["Mars/Olympus", "+02:00", ""])("refuses %j", async (zone) => {
    const org = await orgIn("UTC");
    expect(await save(org, zone)).toMatchObject({
      ok: false,
      error: { issues: [{ message: "time_zone_invalid" }] },
    });
  });
});
