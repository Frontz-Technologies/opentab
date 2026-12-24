import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { contactIdentifiers, contacts } from "@opentab/db/schema";
import { frozenCounterparty } from "@/lib/books/counterparty";
import { createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
});
afterAll(() => teardown());

type Id = { scheme: string; value: string; countryCode: string | null };
const freeze = async (
  contact: { countryCode?: string | null; city?: string | null },
  identifiers: Id[],
  own: object = {},
) => {
  const [c] = await db
    .insert(contacts)
    .values({ orgId: org, displayName: "Acme Ltd", ...contact })
    .returning();
  for (const i of identifiers) {
    await db
      .insert(contactIdentifiers)
      .values({ orgId: org, contactId: c.id, ...i });
  }
  return frozenCounterparty(db as never, org, { contactId: c.id, ...own });
};
const vat = (value: string, countryCode: string | null = "GR"): Id => ({
  scheme: "vat",
  value,
  countryCode,
});
const tin = (value: string, countryCode: string | null = "GR"): Id => ({
  scheme: "tin",
  value,
  countryCode,
});

describe("P-2 what an issued document keeps of its counterparty", () => {
  it.each([
    ["the VAT number before the TIN", [tin("T-1"), vat("V-1")], {}, "V-1"],
    ["the TIN when there is no VAT number", [tin("T-1")], {}, "T-1"],
    [
      "no tax ID from a scheme that is neither",
      [{ scheme: "icd:0088", value: "5790000", countryCode: null }],
      {},
      null,
    ],
    [
      "the tax ID the document states",
      [vat("V-1")],
      { counterpartyTaxId: "STATED-1" },
      "STATED-1",
    ],
  ])("takes %s", async (_label, ids, own, taxId) => {
    expect((await freeze({}, ids, own)).counterpartyTaxId).toBe(taxId);
  });

  it.each([
    [
      "from the identifier before the contact",
      { countryCode: "gr" },
      [vat("V", "DE")],
      {},
      "DE",
    ],
    [
      "from the contact, upper case, when the identifier has none",
      { countryCode: "gr" },
      [vat("V", null)],
      {},
      "GR",
    ],
    [
      "from the contact when there is no identifier",
      { countryCode: "fr" },
      [],
      {},
      "FR",
    ],
    [
      "as the document states it",
      { countryCode: "gr" },
      [vat("V", "DE")],
      { counterpartyCountry: "IT" },
      "IT",
    ],
  ])("takes the country %s", async (_label, contact, ids, own, country) => {
    expect((await freeze(contact, ids, own)).counterpartyCountry).toBe(country);
  });

  it("keeps the address the document states, else copies the contact's", async () => {
    const stated = { counterpartyDetails: { city: "Stated" } };
    expect(
      (await freeze({ city: "Athens" }, [], stated)).counterpartyDetails,
    ).toEqual({ city: "Stated" });
    expect((await freeze({ city: "Athens" }, [])).counterpartyDetails).toEqual({
      city: "Athens",
    });
    expect((await freeze({}, [])).counterpartyDetails).toBeNull();
  });

  it("freezes nothing for a document with no contact, and never reads another organisation's contact", async () => {
    expect(await frozenCounterparty(db as never, org, {})).toEqual({});
    const other = await createOrg(db);
    const [theirs] = await db
      .insert(contacts)
      .values({ orgId: other, displayName: "Theirs" })
      .returning();
    expect(
      await frozenCounterparty(db as never, org, { contactId: theirs.id }),
    ).toEqual({});
  });
});
