/**
 * The draft card's preview as the chat runs it: through `execute`, on the
 * guarded pool, with the exchange rate service faked at `fetch` only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

// The rate look-up opens its own scope: give it the test db.
vi.mock("@/lib/tenancy", async (original) => {
  const real = await original<typeof import("@/lib/tenancy")>();
  return {
    ...real,
    inOrg: (
      who: Parameters<typeof real.inOrg>[0],
      fn: never,
      options?: object,
    ) => real.inOrg(who, fn, { ...options, base: db }),
  };
});

import { contacts } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, registry } from "@/lib/capabilities";
import { currentTenant, guardSharedDb } from "@/lib/tenancy";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ctxFor, ORG, setupDb } from "../helpers/capability-fixtures";

let db: Db;
let teardown: () => Promise<void>;
let contactId: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  const [contact] = await db
    .insert(contacts)
    .values({ orgId: ORG, displayName: "US client" })
    .returning();
  contactId = contact.id;
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await teardown();
});

describe("preview_draft_invoice in a foreign currency", () => {
  it("shows the rate of the issue date, asked for with no transaction open", async () => {
    let tenantAtFetch: unknown = "not fetched";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        tenantAtFetch = currentTenant();
        return new Response(
          JSON.stringify({
            amount: 1,
            base: "USD",
            date: "2026-12-21",
            rates: { EUR: 0.9 },
          }),
        );
      }),
    );
    const result = await createExecutor(registry)(
      "preview_draft_invoice",
      {
        contactId,
        issueDate: "2026-12-21",
        currencyCode: "USD",
        items: [{ name: "Work", quantity: "2", unitPrice: "50", taxRate: "0" }],
      },
      ctxFor(guardSharedDb(db)),
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        currency: "USD",
        baseCurrency: "EUR",
        exchangeRate: "0.900000",
        total: "100.00",
      },
    });
    expect(tenantAtFetch).toBeUndefined();
  });
});
