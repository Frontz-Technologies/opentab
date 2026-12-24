import { describe, expect, it } from "vitest";
import { decide, saleAgrees } from "@/lib/documents/decide";
import { partyTaxIdKey } from "@/lib/documents/normalize-number";
import { storedIdentityOf } from "@/lib/documents/stored-identity";
import type { DocumentIdentity } from "@/lib/documents/reconcile-types";

// "None stated" and "stated but unreadable" are different states: text that
// cannot be read never agrees with anything, another unreadable text included.

const idn = (taxText: string): DocumentIdentity => ({
  direction: "sale",
  docType: "invoice",
  partyTaxId: partyTaxIdKey(taxText, "GR"),
  partyName: "Fictional Client",
  number: "A40",
  bareNumber: "40",
  issueDate: "2026-03-10",
  currency: "EUR",
  amount: "124.00",
  bookedVat: "24.00",
});

describe("saleAgrees with tax IDs that cannot be read", () => {
  it.each([
    ["two different unreadable IDs", "ΕΛ123456789", "ΕΛ987654321", false],
    ["the same unreadable text twice", "n/a", "n/a", false],
    ["an unreadable ID against none", "ΕΛ123456789", "", false],
    ["none against an unreadable ID", "", "---", false],
    ["an unreadable ID against a real one", "ΑΒΓ", "123456789", false],
    ["both blank (as today)", "", "   ", true],
    [
      "a real one twice, written differently",
      "EL 123456789",
      "123456789",
      true,
    ],
  ])("%s", (_name, ours, theirs, expected) => {
    expect(saleAgrees(idn(ours), idn(theirs))).toBe(expected);
  });
});

describe("a stored document keeps the unreadable text", () => {
  it("stores the text as written, not an empty key that reads as none", () => {
    const stored = storedIdentityOf(
      {
        direction: "purchase",
        counterpartyTaxId: " ΕΛ123456789 ",
      } as never,
      "GR",
    );
    expect(stored.counterpartyTaxId).toBe("ΕΛ123456789");
    // read back as the identity key: still not a taxpayer
    expect(
      saleAgrees(
        idn(stored.counterpartyTaxId ?? ""),
        idn(stored.counterpartyTaxId ?? ""),
      ),
    ).toBe(false);
  });

  it("stores the normalised ID when it can be read", () => {
    const stored = storedIdentityOf(
      { direction: "purchase", counterpartyTaxId: "EL 123456789" } as never,
      "GR",
    );
    expect(stored.counterpartyTaxId).toBe("123456789");
  });
});

describe("a purchase whose tax ID cannot be read", () => {
  const purchase = (taxText: string): DocumentIdentity => ({
    ...idn(taxText),
    direction: "purchase",
  });
  const decideOne = (arriving: string, stored: string) =>
    decide(purchase(arriving), {
      booked: [],
      pool: [
        {
          target: { type: "expense", id: "e1" },
          identity: purchase(stored),
        },
      ],
    });

  it("is never linked on tax ID alone: a person looks at it", () => {
    for (const [arriving, stored] of [
      ["ΕΛ123456789", "ΕΛ987654321"],
      ["n/a", "n/a"],
      ["ΕΛ123456789", ""],
    ]) {
      expect(decideOne(arriving, stored)).toMatchObject({ kind: "review" });
    }
  });

  it("is linked when both read the same (control)", () => {
    expect(decideOne("EL 123456789", "123456789")).toMatchObject({
      kind: "link",
    });
  });
});
