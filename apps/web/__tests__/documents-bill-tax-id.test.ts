import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { identityFromFields } from "@/lib/documents/identity";
import { loadBills, identityOfBill } from "@/lib/documents/bill-candidates";
import { documentTaxIdKey } from "@/lib/documents/tax-id-key";
import { reconcileDocument } from "@/lib/documents/reconcile";
import { asApp, createDocument } from "./books/writer-fixtures";
import { seedOrg } from "./helpers/documents-fixtures";
import { BASE_BILL } from "./helpers/bill-matching-fixtures";

const OPEN = ["bill", "supplier_credit"] as const;
let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => teardown());

const arriving = (partyTaxId: string, issueDate = "2026-03-10") =>
  identityFromFields(
    {
      direction: "purchase",
      partyTaxId,
      partyName: "Supplier SA",
      number: "INV-77",
      issueDate,
      currency: "EUR",
      amount: "100.00",
      bookedVat: "0.00",
    },
    "GR",
  );

const bill = (org: string, over: Record<string, unknown> = {}) =>
  createDocument(db, org, "bill", { ...BASE_BILL, ...over });

describe("N-2: the tax ID of a bill carries its country", () => {
  it("builds one key in TypeScript", () => {
    expect(documentTaxIdKey("123456789", "DE", "GR")).toBe("DE123456789");
    expect(documentTaxIdKey("DE123456789", "DE", "GR")).toBe("DE123456789");
    expect(documentTaxIdKey("123456789", "GR", "GR")).toBe("123456789");
    expect(documentTaxIdKey("EL123456789", null, "GR")).toBe("123456789");
    expect(documentTaxIdKey("123456789", null, "GR")).toBe("123456789");
    expect(documentTaxIdKey("123456789", "GR", "DE")).toBe("GR123456789");
    expect(documentTaxIdKey("GR123456789", null, "DE")).toBe("GR123456789");
    expect(documentTaxIdKey(" 12 3456789", " de ", "GR")).toBe("DE123456789");
    expect(documentTaxIdKey("", "DE", "GR")).toBe("");
  });

  it("a German 123456789 never links to a Greek 123456789", async () => {
    const org = await seedOrg(db, "tk-link");
    await bill(org, { counterpartyCountry: "DE" });
    const bare = await asApp(db, org, (tx) =>
      reconcileDocument(tx, org, arriving("123456789"), {
        documentKinds: OPEN as never,
      }),
    );
    expect(bare.kind).not.toBe("link");
    const prefixed = await asApp(db, org, (tx) =>
      reconcileDocument(tx, org, arriving("DE123456789"), {
        documentKinds: OPEN as never,
      }),
    );
    expect(prefixed.kind).toBe("link");
  });

  it("the SQL key selects the same bills as the TypeScript key", async () => {
    const org = await seedOrg(db, "tk-sql");
    const other = await seedOrg(db, "tk-sql-other");
    // Two months before the arriving date: only the supplier narrows the search.
    const old = { issueDate: "2026-01-20" };
    const german = await bill(org, { ...old, counterpartyCountry: "DE" });
    const greek = await bill(org, { ...old, counterpartyCountry: "GR" });
    const unstated = await bill(org, {
      ...old,
      counterpartyTaxId: "555555555",
    });
    await bill(other, { ...old, counterpartyCountry: "DE" });
    const ids = async (taxId: string) =>
      (await loadBills(db, org, arriving(taxId), "GR", OPEN)).map((b) => b.id);
    expect(await ids("123456789")).toEqual([greek]);
    expect(await ids("DE123456789")).toEqual([german]);
    expect(await ids("EL123456789")).toEqual([greek]);
    expect(await ids("")).toEqual([]);
    // No country stated: the key is the bare number, as before.
    expect(await ids("555555555")).toEqual([unstated]);
  });

  it("identityOfBill keeps the key of the bill's country", async () => {
    const org = await seedOrg(db, "tk-identity");
    const id = await bill(org, { counterpartyCountry: "DE" });
    const [found] = await loadBills(
      db,
      org,
      arriving("DE123456789"),
      "GR",
      OPEN,
    );
    expect(found.id).toBe(id);
    expect(identityOfBill(found, "GR").partyTaxId).toBe("DE123456789");
  });
});
