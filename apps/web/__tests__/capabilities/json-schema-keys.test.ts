import { describe, it, expect } from "vitest";
import { findKeys } from "../helpers/json-schema-keys";

const org = (k: string) => /org/i.test(k);

describe("findKeys", () => {
  it("matches a top-level property", () => {
    expect(findKeys({ properties: { orgId: {} } }, org)).toEqual([
      "properties.orgId",
    ]);
  });

  it("matches a property nested inside anyOf", () => {
    const schema = { anyOf: [{ properties: { orgId: {} } }] };
    expect(findKeys(schema, org)).toEqual(["anyOf.0.properties.orgId"]);
  });

  it("matches a property nested inside items", () => {
    const schema = { items: { properties: { organisationId: {} } } };
    expect(findKeys(schema, org)).toEqual(["items.properties.organisationId"]);
  });

  it("returns an empty array when nothing matches", () => {
    expect(findKeys({ properties: { name: {}, age: {} } }, org)).toEqual([]);
  });
});
