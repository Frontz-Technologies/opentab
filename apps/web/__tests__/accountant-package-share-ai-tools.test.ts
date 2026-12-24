import { describe, expect, it, vi } from "vitest";
import { buildToolContext } from "./helpers/tool-catalogue-db";

vi.mock("@/lib/reports/queries", () => ({}));
vi.mock("@/lib/invoicing/draft-invoices", () => ({}));
vi.mock("@/lib/expenses/draft-expenses", () => ({}));

describe("AI tools and the accountant share link", () => {
  it("offers no tool that shares, emails or revokes a package link", async () => {
    const { createTools } = await import("@/lib/ai/tools");
    for (const role of ["owner", "admin", "member", "accountant"] as const) {
      const names = Object.keys(
        createTools(
          buildToolContext({
            orgId: "org-1",
            userId: "user-1",
            locale: "en",
            countryCode: "GR",
            baseCurrency: "EUR",
            role,
            channel: "agent",
          }),
          { role },
        ),
      );
      // Control: the registry is not empty and the filter can see names.
      expect(names).toContain("get_revenue_summary");
      expect(
        names.filter((n) => /share|package|email|revoke/i.test(n)),
      ).toEqual([]);
    }
  });
});
