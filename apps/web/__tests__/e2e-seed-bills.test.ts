import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  documentAttachments,
  documents,
  orgMemberships,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { seedBills } from "../scripts/e2e-bills/write";
import { ORG, USER, setupDb } from "./helpers/capability-fixtures";

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  await db
    .insert(orgMemberships)
    .values({ orgId: ORG, userId: USER, role: "owner" });
});
afterAll(async () => {
  await teardown();
});

const row = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];

describe("the bills of the e2e seeds", () => {
  it("books the rows of the account's organisation, in the order given", async () => {
    const [user] = await db.select().from(users).where(eq(users.id, USER));

    const [typed, synced, credit, mismatch] = await seedBills(
      db,
      { email: user.email },
      [
        { supplier: "Acme", number: "A-1", date: "2031-05-10", net: "100.00" },
        {
          supplier: "Beta",
          date: "2031-05-11",
          net: "80.65",
          vat: "19.35",
          origin: "integration",
          file: { storageKey: "k/beta.pdf", name: "beta.pdf", sha256: "c" },
        },
        {
          supplier: "Acme",
          date: "2031-05-12",
          net: "-806.45",
          vat: "-193.55",
        },
        // A 24% line that states no VAT: not a "missing VAT" case.
        { supplier: "Acme", date: "2031-05-13", net: "55.00", rate: "24.00" },
      ],
    );

    expect(await row(typed)).toMatchObject({
      kind: "bill",
      status: "booked",
      origin: "manual",
      number: "A-1",
      counterpartyName: "Acme",
      payableTotal: "100.00",
      vatTotal: "0.00",
    });
    expect(await row(synced)).toMatchObject({
      origin: "integration",
      payableTotal: "100.00",
      vatTotal: "19.35",
    });
    expect(await row(credit)).toMatchObject({
      kind: "supplier_credit",
      payableTotal: "1000.00",
    });
    expect((await row(mismatch)).payableTotal).toBe("55.00");
    expect(
      await db
        .select()
        .from(documentAttachments)
        .where(eq(documentAttachments.documentId, synced)),
    ).toHaveLength(1);
  });

  it("fails for an account with no organisation", async () => {
    await expect(
      seedBills(db, { email: "nobody@example.test" }, []),
    ).rejects.toThrow("no organisation");
  });
});
