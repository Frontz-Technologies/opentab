import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags } from "@opentab/db/schema";
import { saleRow, seedCreditNote, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { createFlag } from "@/lib/inbox/create-flag";
import { describeExceptions, listExceptions } from "./helpers/inbox-readers";

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { applyCancelledTarget } = await import(`${base}/record-dispatch`);

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `card-target-${++slug}`);
});

const flagsOf = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));

describe("a flag names its credit note", () => {
  it("CT-1 createFlag stores the credit note and the credit note's own amounts", async () => {
    const cn = await seedCreditNote(db(), orgId, {
      total: "50.00",
      vat: "9.68",
    });
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    await createFlag(
      dbHolder.current,
      orgId,
      "number_conflict",
      { type: "credit_note", id: cn.id },
      { id: row.id, amount: "50.00", bookedVat: "9.68" },
    );
    const [flag] = await flagsOf();
    expect(flag).toMatchObject({
      documentId: cn.id,
    });
    expect(flag.detailJson).toMatchObject({
      canonicalAmount: "50.00",
      canonicalVat: "9.68",
    });
  });

  it("CT-3 the card has the credit note's number, counterparty and amount, and links to it", async () => {
    const cn = await seedCreditNote(db(), orgId, { total: "60.00" });
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    await createFlag(
      dbHolder.current,
      orgId,
      "number_conflict",
      { type: "credit_note", id: cn.id },
      { id: row.id, amount: "50.00" },
    );
    const { cardHref } = await import("@/app/(app)/documents/card-href");
    const [view] = await describeExceptions(orgId, await listExceptions(orgId));
    expect(view).toMatchObject({
      creditNoteId: cn.id,
      number: "A 0040",
      counterparty: "Fictional Client",
      amount: "60.00",
    });
    expect(cardHref(view)).toBe(`/credit-notes/${cn.id}`);
  });

  it("CT-4 a cancellation of an own credit note flags it, once", async () => {
    const cn = await seedCreditNote(db(), orgId, {});
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    const target = { inboxItemId: row.id, creditNoteId: cn.id };
    await applyCancelledTarget(orgId, target);
    await applyCancelledTarget(orgId, target);
    expect(await flagsOf()).toMatchObject([
      { kind: "cancelled_in_source", documentId: cn.id },
    ]);
  });
});
