import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentSeries } from "@opentab/db/schema";
import { applyTransition } from "@/lib/books";
import { readSeries, saveSeries } from "@/lib/books/series-settings";
import { addLine, asApp, createDocument, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => {
  await teardown();
});

const save = (
  orgId: string,
  kind: Parameters<typeof saveSeries>[2],
  fields: Parameters<typeof saveSeries>[3],
) => asApp(db, orgId, (tx) => saveSeries(tx, orgId, kind, fields));
const read = (orgId: string, kind: Parameters<typeof readSeries>[2]) =>
  asApp(db, orgId, (tx) => readSeries(tx, orgId, kind));

/** A draft invoice with a line, so it can be issued. */
async function draftInvoice(orgId: string): Promise<string> {
  const id = await createDocument(db, orgId, "invoice", {
    status: "draft",
    number: null,
  });
  await addLine(db, orgId, id);
  return id;
}
const issue = (orgId: string, documentId: string) =>
  asApp(db, orgId, (tx) =>
    applyTransition(tx, { orgId, documentId, action: "issue" }),
  );
const rowsOf = (orgId: string) =>
  db.select().from(documentSeries).where(eq(documentSeries.orgId, orgId));

describe("saveSeries and readSeries", () => {
  it("a new organisation saves a prefix before any invoice: the first issue uses it", async () => {
    const org = await createOrg(db);
    await save(org, "invoice", { prefix: "A-" });
    const got = await issue(org, await draftInvoice(org));
    expect(got.number).toBe("A-0001");
  });

  it("a saved prefix and digit count apply to the next issue; the credit note series is unchanged", async () => {
    const org = await createOrg(db);
    for (let i = 0; i < 3; i++) {
      expect((await issue(org, await draftInvoice(org))).number).toBe(
        `INV-000${i + 1}`,
      );
    }
    const creditId = await createDocument(db, org, "credit_note", {
      status: "draft",
      number: null,
    });
    await addLine(db, org, creditId);
    expect((await issue(org, creditId)).number).toBe("CN-0001");

    await save(org, "invoice", { prefix: "A-", digitCount: 5 });

    expect((await issue(org, await draftInvoice(org))).number).toBe("A-00004");
    const credit = await read(org, "credit_note");
    expect(credit).toMatchObject({ prefix: "CN-", nextNumber: 2 });
  });

  it("sends only what is given: the rest keeps its stored value", async () => {
    const org = await createOrg(db);
    await save(org, "invoice", { prefix: "X-" });
    const stored = await save(org, "invoice", { digitCount: 6 });
    expect(stored).toMatchObject({ prefix: "X-", digitCount: 6 });
    expect(stored.nextNumber).toBe(1);
  });

  it("sends no field on a new organisation: the default prefix comes back", async () => {
    const org = await createOrg(db);
    const stored = await save(org, "invoice", {});
    expect(stored).toMatchObject({
      prefix: "INV-",
      digitCount: 4,
      isDefault: true,
    });
  });

  it("leaves another organisation's series alone; a missing one reads null", async () => {
    const mine = await createOrg(db);
    const other = await createOrg(db);
    const empty = await createOrg(db);
    await save(other, "invoice", { prefix: "B-" });
    await save(mine, "invoice", { prefix: "A-" });

    const theirs = await read(other, "invoice");
    expect(theirs).toMatchObject({ prefix: "B-" });
    expect(await read(empty, "invoice")).toBeNull();
  });

  it("two first saves at the same time give exactly one row", async () => {
    const org = await createOrg(db);
    await Promise.all([
      save(org, "invoice", { prefix: "A-" }),
      save(org, "invoice", { prefix: "A-" }),
    ]);
    const rows = await rowsOf(org);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ prefix: "A-", isDefault: true });
  });
});
