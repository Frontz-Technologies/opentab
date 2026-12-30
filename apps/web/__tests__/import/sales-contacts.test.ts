import { describe, it, expect } from "vitest";
import {
  findContact,
  indexContact,
  readTaxId,
  type ContactIndex,
  type SavedContact,
  type TaxId,
} from "@/lib/import/sales/contacts";

const ORG_COUNTRY = "GR";

const GR = (number: string): TaxId => ({ number, country: "GR" });

function makeIndex(): ContactIndex {
  return { orgCountry: ORG_COUNTRY, byKey: new Map(), byTax: new Map() };
}

function contact(
  id: string,
  displayName: string,
  type: SavedContact["type"],
  taxIds: TaxId[] = [],
): SavedContact {
  return { id, displayName, type, taxIds };
}

function indexed(...contacts: SavedContact[]): ContactIndex {
  const index = makeIndex();
  for (const c of contacts) indexContact(index, c);
  return index;
}

describe("readTaxId", () => {
  it("reads an EL prefix as a Greek number", () => {
    expect(readTaxId("EL123456789", null, ORG_COUNTRY)).toEqual(
      GR("123456789"),
    );
  });

  it("reads nine bare digits as Greek for a Greek organisation", () => {
    expect(readTaxId("123456789", null, ORG_COUNTRY)).toEqual(GR("123456789"));
  });

  it.each(["000000000", "N/A"])("gives null for the filler %j", (raw) => {
    expect(readTaxId(raw, null, ORG_COUNTRY)).toBeNull();
  });
});

describe("findContact", () => {
  it("finds a contact whose name key matches, whatever the spelling", () => {
    const index = indexed(
      contact("c1", "Acme Ltd", "client", [GR("123456789")]),
    );
    const match = findContact(index, "ACME  Ltd", null);
    expect(match.kind).toBe("found");
    expect(match.kind === "found" && match.contact.id).toBe("c1");
  });

  it("does not find a contact under a shorter name", () => {
    const index = indexed(
      contact("c1", "Acme Ltd", "client", [GR("123456789")]),
    );
    expect(findContact(index, "Acme", null).kind).toBe("none");
  });

  it("lets a tax ID win over the name", () => {
    const index = indexed(
      contact("c1", "Other Co", "client", [GR("123456789")]),
      contact("c2", "Acme Ltd", "client"),
    );
    const match = findContact(index, "Acme Ltd", GR("123456789"));
    expect(match.kind).toBe("found");
    expect(match.kind === "found" && match.contact.id).toBe("c1");
  });

  it("refuses a known name whose contact has another tax ID", () => {
    const index = indexed(
      contact("c1", "Acme Ltd", "client", [GR("987654321")]),
    );
    const match = findContact(index, "Acme Ltd", GR("123456789"));
    expect(match.kind).toBe("taxIdDiffers");
  });

  it("does not treat the same number in another country as a match", () => {
    const index = indexed(
      contact("c1", "Acme Ltd", "client", [
        { number: "123456789", country: "DE" },
      ]),
    );
    const fr: TaxId = { number: "123456789", country: "FR" };
    const match = findContact(index, "Acme Ltd", fr);
    expect(match.kind).toBe("taxIdDiffers");
  });

  it("finds a contact by any of its tax IDs", () => {
    const index = indexed(
      contact("c1", "Acme Ltd", "client", [
        GR("111111111"),
        { number: "222222222", country: "GR" },
      ]),
    );
    const ids = [GR("111111111"), GR("222222222")];
    for (const taxId of ids) {
      const match = findContact(index, "Acme Ltd", taxId);
      expect(match.kind).toBe("found");
      expect(match.kind === "found" && match.contact.id).toBe("c1");
    }
  });

  it("gives ambiguous when two contacts share the name key", () => {
    const index = indexed(
      contact("c1", "Acme LTD", "client"),
      contact("c2", "acme ltd", "client"),
    );
    expect(findContact(index, "Acme Ltd", null).kind).toBe("ambiguous");
  });

  it("lets a client win over a supplier-only contact of the same name", () => {
    const index = indexed(
      contact("c1", "acme ltd", "supplier"),
      contact("c2", "Acme Ltd", "client"),
    );
    const match = findContact(index, "Acme Ltd", null);
    expect(match.kind).toBe("found");
    expect(match.kind === "found" && match.contact.id).toBe("c2");
  });
});
