import { describe, it, expect } from "vitest";
import {
  findContact,
  indexContact,
  noteSeveralTaxIds,
  readTaxId,
  type ContactIndex,
  type SavedContact,
  type TaxId,
} from "@/lib/import/sales/contacts";

const ORG_COUNTRY = "GR";

const GR = (number: string): TaxId => ({ number, country: "GR" });

function makeIndex(): ContactIndex {
  return {
    orgCountry: ORG_COUNTRY,
    byKey: new Map(),
    byTax: new Map(),
    severalTaxIds: new Set(),
  };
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

  it("finds the row's spelling among three contacts sharing the name key", () => {
    const index = indexed(
      contact("c1", "Acme", "client"),
      contact("c2", "ACME", "client"),
      contact("c3", "acme", "client"),
    );
    const match = findContact(index, "ACME", null);
    expect(match.kind).toBe("found");
    expect(match.kind === "found" && match.contact.id).toBe("c2");
  });

  it("picks the named one of two contacts sharing a tax ID, and refuses another name", () => {
    const index = indexed(
      contact("c1", "Alpha", "client", [GR("123456789")]),
      contact("c2", "Beta", "client", [GR("123456789")]),
    );
    const named = findContact(index, "Beta", GR("123456789"));
    expect(named.kind).toBe("found");
    expect(named.kind === "found" && named.contact.id).toBe("c2");
    expect(findContact(index, "Gamma", GR("123456789")).kind).toBe("ambiguous");
  });

  it("finds the client over a supplier-only contact sharing the tax ID", () => {
    const index = indexed(
      contact("c1", "Supply Co", "supplier", [GR("123456789")]),
      contact("c2", "Trade Co", "client", [GR("123456789")]),
    );
    const match = findContact(index, "Whatever", GR("123456789"));
    expect(match.kind).toBe("found");
    expect(match.kind === "found" && match.contact.id).toBe("c2");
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

describe("noteSeveralTaxIds", () => {
  const twinRows = [
    { name: "Twin Ltd" },
    { name: "Twin Ltd", taxId: "EL123456789" },
    { name: "TWIN LTD", taxId: "EL987654321" },
  ];

  function notedIndex(saved: SavedContact[]): ContactIndex {
    const index = indexed(...saved);
    noteSeveralTaxIds(index, twinRows);
    return index;
  }

  it("gives taxIdsInFile for every twin row when the saved Twin Ltd has no tax ID", () => {
    const index = notedIndex([contact("t1", "Twin Ltd", "client")]);
    for (const row of twinRows) {
      const match = findContact(
        index,
        row.name,
        row.taxId ? readTaxId(row.taxId, null, ORG_COUNTRY) : null,
      );
      expect(match.kind).toBe("taxIdsInFile");
    }
  });

  it("gives taxIdsInFile for every twin row when nothing is saved", () => {
    const index = notedIndex([]);
    for (const row of twinRows) {
      const match = findContact(
        index,
        row.name,
        row.taxId ? readTaxId(row.taxId, null, ORG_COUNTRY) : null,
      );
      expect(match.kind).toBe("taxIdsInFile");
    }
  });

  it("finds the row whose tax ID a saved contact has, and refuses the other two", () => {
    const index = notedIndex([
      contact("t1", "Twin Ltd", "client", [GR("123456789")]),
    ]);
    const match = findContact(index, "Twin Ltd", GR("123456789"));
    expect(match.kind).toBe("found");
    expect(match.kind === "found" && match.contact.id).toBe("t1");
    expect(findContact(index, "Twin Ltd", null).kind).toBe("taxIdsInFile");
    expect(findContact(index, "TWIN LTD", GR("987654321")).kind).toBe(
      "taxIdsInFile",
    );
  });

  it("does not note one tax ID written three ways for a Greek organisation", () => {
    const index = makeIndex();
    noteSeveralTaxIds(index, [
      { name: "Twin Ltd", taxId: "123456789" },
      { name: "Twin Ltd", taxId: "EL123456789" },
      { name: "TWIN LTD", taxId: "GR 123 456 789" },
    ]);
    expect(index.severalTaxIds.size).toBe(0);
  });

  it("does not note a filler tax ID beside a real one", () => {
    const index = makeIndex();
    noteSeveralTaxIds(index, [
      { name: "Twin Ltd", taxId: "EL123456789" },
      { name: "TWIN LTD", taxId: "000000000" },
    ]);
    expect(index.severalTaxIds.size).toBe(0);
  });
});
