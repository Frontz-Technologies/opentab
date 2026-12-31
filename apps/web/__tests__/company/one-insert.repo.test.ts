// One rule creates a company: every other caller would skip its checks.
import { describe, expect, it } from "vitest";
import { readTree } from "../helpers/capability-scan";

describe("the organisation insert", () => {
  it("exists only in lib/company", () => {
    const inserting = Object.entries(readTree())
      .filter(([, source]) =>
        /\.insert\(\s*(schema\.)?organisations\s*\)/.test(source),
      )
      .map(([file]) => file);
    expect(inserting).toEqual(["lib/company/create.ts"]);
  });
});
