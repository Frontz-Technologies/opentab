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

import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { documentSeries, invoiceSequences } from "@opentab/db/schema";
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
