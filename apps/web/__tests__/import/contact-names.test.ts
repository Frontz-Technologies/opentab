import { describe, it, expect } from "vitest";
import { contactNameKey } from "@/lib/documents";

describe("contactNameKey", () => {
  it.each([
    ["Acme Co", "ACME CO"],
    ["Acme Co", "  acme   co "],
    ["Café", "Café"],
    ["Café", "Cafe"],
    ["Καφές", "ΚΑΦΕΣ"],
    ["Οδυσσεύς", "ΟΔΥΣΣΕΥΣ"],
    ["Işık", "IŞIK"],
    ["Straße", "STRASSE"],
    ["Acme\tCo", "Acme Co"],
  ])("%j and %j are one name", (a, b) => {
    expect(contactNameKey(a)).toBe(contactNameKey(b));
  });

  it.each([
    ["Acme", "Acme Ltd"],
    ["Müller", "Mueller"],
    ["राम", "रम"],
    ["Acme Co.", "Acme Co"],
  ])("%j and %j stay two names", (a, b) => {
    expect(contactNameKey(a)).not.toBe(contactNameKey(b));
  });

  it("gives an empty key for an empty name", () => {
    expect(contactNameKey("")).toBe("");
  });
});
