import { describe, expect, it } from "vitest";
import {
  findFlakyTests,
  formatSummary,
} from "../../../scripts/flaky-report.mjs";

// Shape of Playwright's JSON reporter output: nested suites, specs with a
// title and tests per project. A test's `status` is the final outcome:
// "expected" (passed), "unexpected" (failed), "flaky" (passed on retry),
// "skipped".
const report = {
  suites: [
    {
      title: "01-auth.spec.ts",
      file: "01-auth.spec.ts",
      specs: [
        {
          title: "logs in",
          file: "01-auth.spec.ts",
          tests: [{ projectName: "chromium", status: "expected" }],
        },
        {
          title: "shows an error",
          file: "01-auth.spec.ts",
          tests: [{ projectName: "chromium", status: "flaky" }],
        },
      ],
      suites: [
        {
          title: "password reveal",
          specs: [
            {
              title: "toggles visibility",
              file: "01-auth.spec.ts",
              tests: [
                { projectName: "chromium", status: "flaky" },
                { projectName: "mobile-chromium", status: "unexpected" },
              ],
            },
            {
              title: "is skipped",
              file: "01-auth.spec.ts",
              tests: [{ projectName: "chromium", status: "skipped" }],
            },
          ],
        },
      ],
    },
  ],
};

describe("findFlakyTests", () => {
  it("returns only tests whose final status is flaky, including nested suites", () => {
    expect(findFlakyTests(report)).toEqual([
      "01-auth.spec.ts > shows an error [chromium]",
      "01-auth.spec.ts > password reveal > toggles visibility [chromium]",
    ]);
  });

  it("returns an empty list for a report with no flaky tests or no suites", () => {
    expect(findFlakyTests({ suites: [] })).toEqual([]);
    expect(findFlakyTests({})).toEqual([]);
  });
});

describe("formatSummary", () => {
  it("lists the count and each title as markdown", () => {
    const md = formatSummary(["a > b [chromium]", "c > d [chromium]"]);
    expect(md).toContain("Flaky tests: 2");
    expect(md).toContain("- a > b [chromium]");
    expect(md).toContain("- c > d [chromium]");
  });

  it("reports zero without a list", () => {
    const md = formatSummary([]);
    expect(md).toContain("Flaky tests: 0");
    expect(md).not.toContain("- ");
  });
});
