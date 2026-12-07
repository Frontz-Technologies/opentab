import { describe, expect, it, vi } from "vitest";
import { buildToolContext } from "@/lib/tool-catalogue";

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
            userId: "user-1",
            locale: "en",
            orgId: "org-1",
            countryCode: "GR",
            baseCurrency: "EUR",
            role,
          }),
          { role },
        ),
      );
      expect(
        names.filter((n) => /share|package|email|revoke/i.test(n)),
      ).toEqual([]);
    }
  });
});
