import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/reports/queries", () => ({}));
vi.mock("@/lib/invoicing/draft-invoices", () => ({}));
vi.mock("@/lib/expenses/draft-expenses", () => ({}));

describe("AI tools and the accountant share link", () => {
  it("offers no tool that shares, emails or revokes a package link", async () => {
    const { createTools } = await import("@/lib/ai/tools");
    for (const role of ["owner", "admin", "member", "accountant"] as const) {
      const names = Object.keys(createTools("org-1", { role }));
      expect(
        names.filter((n) => /share|package|email|revoke/i.test(n)),
      ).toEqual([]);
    }
  });
});
