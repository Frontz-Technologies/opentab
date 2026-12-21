import { describe, expect, it } from "vitest";
import { MYDATA_BASE_URLS, MYDATA_HOSTS } from "../../src/mydata/endpoints";
import { greekProvider } from "../../src";

describe("MYDATA_HOSTS", () => {
  it("lists the host of every base URL", () => {
    expect([...MYDATA_HOSTS].sort()).toEqual(
      Object.values(MYDATA_BASE_URLS)
        .map((url) => new URL(url).hostname)
        .sort(),
    );
  });
});

describe("greekProvider resolvers", () => {
  it("carries the myDATA resolvers", () => {
    expect(greekProvider.resolveDocumentType).toBeTypeOf("function");
    expect(greekProvider.resolveClassification).toBeTypeOf("function");
  });
});
