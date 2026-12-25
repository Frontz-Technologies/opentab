import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  documents,
  organisations,
} from "@opentab/db/schema";
import { applyTransition, createDocument, updateDocument } from "@/lib/books";
import { asApp, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
  await db
    .update(organisations)
    .set({ countryCode: "GR" })
    .where(eq(organisations.id, org));
});
afterAll(() => teardown());

const contactIn = async (orgId: string, countryCode: string | null) => {
  const [c] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Client", countryCode })
    .returning();
  return c.id;
};
const line = {
  name: "A",
  quantity: "1",
  unitPrice: "10.00",
  taxes: [{ taxType: "vat" as const, categoryCode: "S", rate: "24" }],
};
const make = (orgId: string, over: Record<string, unknown> = {}) =>
  asApp(db, orgId, (tx) =>
    createDocument(tx, {
      orgId,
      // A document with a contact is an invoice draft; one without is a bill that names its supplier.
      ...(over.contactId
        ? { kind: "invoice" }
        : { kind: "bill", counterpartyName: "Acme" }),
      origin: "manual",
      issueDate: "2026-02-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      content: { mode: "computed", lines: [line] },
      ...over,
    } as never),
  );
const change = (orgId: string, documentId: string, changes: object) =>
  asApp(db, orgId, (tx) =>
    updateDocument(tx, { orgId, documentId, changes } as never),
  );
const rowOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];

describe("a bare tax ID is read in the contact's country", () => {
  it("create and update read it as the contact's, not the organisation's", async () => {
    const pt = await contactIn(org, "PT");
    const { id } = await make(org, {
      contactId: pt,
      counterpartyTaxId: "501234567",
    });
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: "501234567",
      counterpartyCountry: "PT",
    });
    const { id: later } = await make(org, { contactId: pt });
    await change(org, later, { counterpartyTaxId: "501234567" });
    expect((await rowOf(later)).counterpartyCountry).toBe("PT");
  });

  it("a stated country wins over the contact's; no contact country is guessed as the organisation's", async () => {
    const pt = await contactIn(org, "PT");
    const { id } = await make(org, {
      contactId: pt,
      counterpartyTaxId: "501234567",
      counterpartyCountry: "FR",
    });
    expect((await rowOf(id)).counterpartyCountry).toBe("FR");
    const none = await contactIn(org, null);
    const { id: bare } = await make(org, {
      contactId: none,
      counterpartyTaxId: "501234567",
    });
    expect((await rowOf(bare)).counterpartyCountry).toBe("GR");
  });

  it("another organisation's contact is never read", async () => {
    const theirs = await contactIn(other, "PT");
    const { id } = await make(org, {
      contactId: undefined,
      counterpartyTaxId: "501234567",
    });
    await change(org, id, { counterpartyTaxId: "501234567" });
    expect((await rowOf(id)).counterpartyCountry).toBe("GR");
    // Their own organisation reads it as theirs: no country is guessed there.
    const { id: mine } = await make(other, {
      contactId: theirs,
      counterpartyTaxId: "501234567",
    });
    expect((await rowOf(mine)).counterpartyCountry).toBe("PT");
  });
});

describe("changing the tax ID of a stored document", () => {
  it("clearing it without a country clears the country, so the issue copies the contact's pair", async () => {
    const fr = await contactIn(org, "FR");
    await db.insert(contactIdentifiers).values({
      orgId: org,
      contactId: fr,
      scheme: "vat",
      value: "12345678901",
      countryCode: "FR",
    });
    const { id } = await make(org, {
      contactId: fr,
      counterpartyTaxId: "EL123456783",
    });
    expect((await rowOf(id)).counterpartyCountry).toBe("GR");
    await change(org, id, { counterpartyTaxId: null });
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: null,
      counterpartyCountry: null,
    });
    await asApp(db, org, (tx) =>
      applyTransition(tx, { orgId: org, documentId: id, action: "issue" }),
    );
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: "12345678901",
      counterpartyCountry: "FR",
    });
  });

  it("a new tax ID does not keep the old number's country", async () => {
    const { id } = await make(org, { counterpartyTaxId: "DE 811111111" });
    expect((await rowOf(id)).counterpartyCountry).toBe("DE");
    await change(org, id, { counterpartyTaxId: "123456783" });
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: "123456783",
      counterpartyCountry: "GR",
    });
    await change(org, id, {
      counterpartyTaxId: "811111111",
      counterpartyCountry: "DE",
    });
    expect((await rowOf(id)).counterpartyCountry).toBe("DE");
  });

  it("a country sent alone applies to the stored number", async () => {
    const { id } = await make(org, { counterpartyTaxId: "811111111" });
    await change(org, id, { counterpartyCountry: "DE" });
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: "811111111",
      counterpartyCountry: "DE",
    });
  });
});
