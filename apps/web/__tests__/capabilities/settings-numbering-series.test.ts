import {
  afterAll,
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

const { cookieSet, cookieGet } = vi.hoisted(() => ({
  cookieSet: vi.fn(),
  cookieGet: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ set: cookieSet, get: cookieGet }),
}));

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  documentSeries,
  documents,
  invoiceSequences,
  organisations,
} from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const execute = createExecutor(registry);

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());
beforeEach(async () => {
  cookieSet.mockReset();
  cookieGet.mockReset();
  await db.delete(documents);
  await db.delete(documentSeries);
  await db.delete(invoiceSequences);
});

const seqRow = async () =>
  (
    await db
      .select()
      .from(invoiceSequences)
      .where(eq(invoiceSequences.orgId, ORG))
  )[0];
const seriesRow = async () =>
  (
    await db.select().from(documentSeries).where(eq(documentSeries.orgId, ORG))
  )[0];

describe("update_invoice_numbering", () => {
  const valid = {
    prefix: "INV-",
    digitCount: "4",
    includeYear: "true",
    pattern: "{prefix}{year}-{counter:4}",
  };

  it("writes a document_series row and no invoice_number_sequence row", async () => {
    const r = await execute("update_invoice_numbering", valid, ctxFor(db));
    expect(r.ok && r.data).toMatchObject({
      prefix: "INV-",
      digitCount: 4,
      includeYear: true,
      pattern: "{prefix}{year}-{counter:4}",
    });
    expect(await seriesRow()).toMatchObject({
      orgId: ORG,
      kind: "invoice",
      prefix: "INV-",
      digitCount: 4,
      includeYear: true,
      pattern: "{prefix}{year}-{counter:4}",
      isDefault: true,
    });
    expect(await seqRow()).toBeUndefined();
  });

  it("a patch keeps the fields it does not send", async () => {
    await execute("update_invoice_numbering", valid, ctxFor(db));
    await execute("update_invoice_numbering", { prefix: "X-" }, ctxFor(db));
    expect(await seriesRow()).toMatchObject({
      prefix: "X-",
      digitCount: 4,
      includeYear: true,
      pattern: "{prefix}{year}-{counter:4}",
    });
  });
});

/** 57 numbers imported, INV-0001 to INV-0057, no series row: the counter is 1. */
const import57 = () =>
  db.insert(documents).values(
    Array.from({ length: 57 }, (_, i) => ({
      orgId: ORG,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      origin: "integration",
      integration: "mydata",
      issuer: "external",
      status: "issued",
      number: `INV-${String(i + 1).padStart(4, "0")}`,
      issueDate: "2026-02-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
    })),
  );

describe("preview_invoice_numbering", () => {
  it("numbers the imported series with the typed pattern", async () => {
    await import57();
    const r = await execute(
      "preview_invoice_numbering",
      {
        prefix: "INV-",
        digitCount: 4,
        includeYear: false,
        pattern: "{prefix}{counter:4}",
      },
      ctxFor(db),
    );
    expect(r.ok && r.data).toEqual({ number: "INV-0058", counter: 58 });
  });

  it("starts at the stored counter for a prefix that holds no number", async () => {
    await import57();
    const r = await execute(
      "preview_invoice_numbering",
      { prefix: "A-" },
      ctxFor(db),
    );
    expect(r.ok && r.data).toEqual({ number: "A-0001", counter: 1 });
  });

  it("takes the first of the month in the user's zone while the server is still on the 31st", async () => {
    const ctx = ctxFor(db, {
      timeZone: "Europe/Athens",
      now: () => new Date("2026-12-31T22:30:00Z"),
    });
    const r = await execute(
      "preview_invoice_numbering",
      {
        prefix: "INV-",
        digitCount: 4,
        includeYear: false,
        pattern: "{prefix}{month}-{counter:2}",
      },
      ctx,
    );
    expect(r.ok && r.data).toEqual({ number: "INV-01-01", counter: 1 });
  });

  it("does not count another organisation's numbers", async () => {
    const other = randomUUID();
    await db.insert(organisations).values({
      id: other,
      name: "Other",
      slug: `other-${other}`,
      defaultCurrency: "EUR",
    });
    await db.insert(documents).values({
      orgId: other,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      origin: "integration",
      integration: "mydata",
      issuer: "external",
      status: "issued",
      number: "INV-0057",
      issueDate: "2026-02-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
    });
    const r = await execute(
      "preview_invoice_numbering",
      { prefix: "INV-", digitCount: 4, includeYear: false, pattern: null },
      ctxFor(db),
    );
    expect(r.ok && r.data).toEqual({ number: "INV-0001", counter: 1 });
  });

  it("refuses a member without settings.manage", async () => {
    const r = await execute(
      "preview_invoice_numbering",
      { prefix: "INV-" },
      ctxFor(db, { role: "member" }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("forbidden");
  });
});
