import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTestDb,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { contacts, organisations } from "@opentab/db/schema";
import { matchSupplier } from "@/lib/expenses/supplier-matching";
import { insertContact } from "../helpers/contact-tax";

// A name suggests a supplier only when the tax ID agrees.

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;
const ids: Record<string, string> = {};

async function add(
  org: string,
  key: string,
  name: string,
  vat: string | null,
  countryCode: string | null = "GR",
) {
  const row = await insertContact(
    db,
    { orgId: org, displayName: name, type: "supplier", countryCode },
    { vatNumber: vat },
  );
  ids[key] = row.id;
}

describe("matchSupplier by name", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    const mk = async (slug: string) =>
      (
        await db
          .insert(organisations)
          .values(testOrg({ name: slug, slug, countryCode: "GR" }))
          .returning()
      )[0].id;
    orgA = await mk("suggest-a");
    orgB = await mk("suggest-b");
    await add(orgA, "bolt", "Bolt Ltd", "111111111");
    await add(orgA, "acme", "Acme Supplies", null);
    await add(orgB, "acmeB", "Acme Supplies", null);
    await add(orgA, "oldTwin", "Twin Trading", null);
    await add(orgA, "newTwin", "Twin Trading Co", null);
  });
  afterAll(async () => teardown());

  const by = (vat: string | null, name: string, org = orgA) =>
    matchSupplier(db, org, vat, name);

  it("suggests nothing when another tax ID is stated", async () => {
    expect(await by("222222222", "Bolt")).toBeNull();
  });

  it("suggests nothing when the stated text cannot be read", async () => {
    expect(await by("n/a", "Bolt")).toBeNull();
    expect(await by("n/a", "Acme")).toBeNull();
  });

  it("suggests the supplier when the tax ID agrees, none is stated, or the contact has none", async () => {
    expect(await by("EL111111111", "Bolt")).toMatchObject({
      contactId: ids.bolt,
    });
    expect(await by(null, "Bolt")).toMatchObject({
      contactId: ids.bolt,
      confidence: "fuzzy_name",
    });
    expect(await by("333333333", "Acme")).toMatchObject({
      contactId: ids.acme,
    });
  });

  it("never suggests a Greek supplier for the same number in another country", async () => {
    expect(await by("DE111111111", "Bolt")).toBeNull();
    expect(await by("EL111111111", "Bolt")).toMatchObject({
      contactId: ids.bolt,
    });
  });

  it("takes the oldest of two name matches", async () => {
    expect((await by(null, "Twin"))?.contactId).toBe(ids.oldTwin);
  });

  it("never suggests a supplier of another organisation", async () => {
    expect((await by(null, "Acme"))?.contactId).toBe(ids.acme);
    expect((await by(null, "Acme", orgB))?.contactId).toBe(ids.acmeB);
  });
});
