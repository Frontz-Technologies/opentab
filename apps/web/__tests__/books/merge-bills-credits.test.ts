/** Merging bills and credits that other documents are linked to. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentLinks, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { mergeBills } from "@/lib/books";
import { asApp, createDocument, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(() => teardown());

const bill = (org: string, payable = "124.00") =>
  createDocument(db, org, "bill", { payable });
const credit = (org: string, payable = "62.00") =>
  createDocument(db, org, "supplier_credit", { payable });
const link = (org: string, from: string, to: string, amount: string) =>
  db.insert(documentLinks).values({
    orgId: org,
    fromDocumentId: from,
    toDocumentId: to,
    type: "credits",
    amount,
  });
const linksOf = async (org: string) =>
  (await db.select().from(documentLinks).where(eq(documentLinks.orgId, org)))
    .map((l) => [l.fromDocumentId, l.toDocumentId, l.amount])
    .sort();
const merge = (org: string, keepId: string, dropId: string) =>
  asApp(db, org, (tx: Db) => mergeBills(tx, { orgId: org, keepId, dropId }));
const statusOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0].status;

describe("merging two supplier credits", () => {
  it("moves the newer credit's link to the older one", async () => {
    const org = await createOrg(db);
    const target = await bill(org);
    const [keep, drop] = [await credit(org), await credit(org)];
    await link(org, drop, target, "62.00");

    await merge(org, keep, drop);

    expect(await linksOf(org)).toEqual([[keep, target, "62.00"]]);
  });

  it("is refused when both are linked", async () => {
    const org = await createOrg(db);
    const target = await bill(org);
    const [keep, drop] = [await credit(org), await credit(org)];
    await link(org, keep, target, "62.00");
    await link(org, drop, target, "62.00");

    await expect(merge(org, keep, drop)).rejects.toMatchObject({
      code: "cannot_merge",
    });
    expect(await statusOf(drop)).toBe("booked");
  });

  it("is refused when the link is larger than the credit that stays", async () => {
    const org = await createOrg(db);
    const target = await bill(org);
    const keep = await credit(org, "50.00");
    const drop = await credit(org);
    await link(org, drop, target, "62.00");

    await expect(merge(org, keep, drop)).rejects.toMatchObject({
      code: "cannot_merge",
    });
  });
});

describe("merging two bills one credit is linked to", () => {
  it("adds the two parts into one link", async () => {
    const org = await createOrg(db);
    const [keep, drop] = [await bill(org), await bill(org)];
    const note = await credit(org, "124.00");
    await link(org, note, keep, "62.00");
    await link(org, note, drop, "62.00");

    await merge(org, keep, drop);

    expect(await linksOf(org)).toEqual([[note, keep, "124.00"]]);
  });
});

describe("credits against the bill that stays", () => {
  it("may exceed it by 0.05, as a credit from a source may", async () => {
    const org = await createOrg(db);
    const [keep, drop] = [await bill(org), await bill(org)];
    const note = await credit(org, "124.05");
    await link(org, note, drop, "124.05");

    await merge(org, keep, drop);

    expect(await statusOf(drop)).toBe("void");
  });

  it("may not exceed it by 0.06", async () => {
    const org = await createOrg(db);
    const [keep, drop] = [await bill(org), await bill(org)];
    const note = await credit(org, "124.06");
    await link(org, note, drop, "124.06");

    await expect(merge(org, keep, drop)).rejects.toMatchObject({
      code: "cannot_merge",
    });
  });
});
