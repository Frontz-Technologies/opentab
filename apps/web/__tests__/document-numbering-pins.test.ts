import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import {
  organisations,
  contacts,
  documentSeries,
  users,
} from "@opentab/db/schema";

// Exact numbers quotes get for each numbering setup.
// Pins output so allocation changes cannot alter them.

import { buildContext, execute } from "@/lib/capabilities";
import { USER } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
// The activity log opens its own organisation scope; it runs on the test database.
const h = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      (h.db as Db).transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('app.org_id', ${id.orgId}, true)`,
        );
        return fn(tx);
      }),
  };
});

type SeqType = "quote";
type Setup = {
  name: string;
  row: Partial<typeof documentSeries.$inferInsert> | null;
  expected: (year: number) => [string, string];
};

// The year of a number is the issue date's.
const year = 2026;

const SETUPS: Record<SeqType, Setup[]> = {
  quote: [
    {
      name: "default prefix",
      row: null,
      expected: () => ["QTE-0001", "QTE-0002"],
    },
    {
      name: "custom prefix",
      row: { prefix: "Q-" },
      expected: () => ["Q-0001", "Q-0002"],
    },
    {
      name: "digit count and start number",
      row: { prefix: "A", digitCount: 6, nextNumber: 41 },
      expected: () => ["A000041", "A000042"],
    },
    {
      name: "include year",
      row: { prefix: "QTE-", includeYear: true },
      expected: (y) => [`QTE-${y}-0001`, `QTE-${y}-0002`],
    },
    {
      name: "pattern",
      row: { prefix: "QT", pattern: "{prefix}/{counter:3}" },
      expected: () => ["QT/001", "QT/002"],
    },
  ],
};

describe("document numbers by numbering setup", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let n = 0;

  beforeAll(async () => {
    const test = await createTestDb();
    db = test.db as unknown as Db;
    teardown = test.teardown;
    setSharedDb(db);
    h.db = db;
    // The history entry names its user by foreign key.
    await db
      .insert(users)
      .values({ id: USER, email: "user@example.test", name: "User" });
  });
  afterAll(async () => teardown());

  async function newOrg(type: SeqType, row: Setup["row"]) {
    n += 1;
    const [org] = await db
      .insert(organisations)
      .values({ name: "Org", slug: `pin-${type}-${n}`, countryCode: "GR" })
      .returning();
    const [contact] = await db
      .insert(contacts)
      .values({ orgId: org.id, displayName: "Client" })
      .returning();
    if (row) {
      await db.insert(documentSeries).values({
        orgId: org.id,
        kind: type,
        prefix: "",
        isDefault: true,
        ...row,
      });
    }
    return { orgId: org.id, contactId: contact.id };
  }

  // A quote takes its number when it is marked sent.
  async function nextQuote(orgId: string, contactId: string) {
    const ctx = buildContext({
      principal: { orgId, userId: USER, role: "owner", demo: false },
      countryCode: "GR",
      baseCurrency: "EUR",
      locale: "en",
      timeZone: "UTC",
      now: () => new Date("2026-04-01T12:00:00Z"),
      db,
    });
    const made = await execute(
      "create_quote",
      {
        contactId,
        issueDate: "2026-04-01",
        validUntil: "2026-05-01",
        currencyCode: "EUR",
        lines: [
          {
            name: "Item",
            quantity: "1",
            unitPrice: "10.00",
            taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
          },
        ],
      },
      ctx,
    );
    if (!made.ok) throw new Error(JSON.stringify(made.error));
    const { id } = made.data as { id: string };
    const sent = await execute("send_quote", { id }, ctx);
    if (!sent.ok) throw new Error("send failed");
    return (sent.data as { number: string }).number;
  }

  const allocators = { quote: nextQuote } as const;

  for (const type of Object.keys(SETUPS) as SeqType[]) {
    describe(type, () => {
      for (const setup of SETUPS[type]) {
        it(`${setup.name}`, async () => {
          const { orgId, contactId } = await newOrg(type, setup.row);
          const alloc = allocators[type];
          const first = await alloc(orgId, contactId);
          const second = await alloc(orgId, contactId);
          expect([first, second]).toEqual(setup.expected(year));
          const [seq] = await db
            .select()
            .from(documentSeries)
            .where(
              and(
                eq(documentSeries.orgId, orgId),
                eq(documentSeries.kind, type),
              ),
            );
          expect(seq.nextNumber).toBe((setup.row?.nextNumber ?? 1) + 2);
        });
      }
    });
  }
});
