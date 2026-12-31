import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentTools, buildToolContext } from "./helpers/tool-catalogue-db";

const { proposeMock } = vi.hoisted(() => ({ proposeMock: vi.fn() }));

vi.mock("@/lib/reports/queries", () => ({}));

vi.mock("@/lib/capabilities", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities")>()),
  propose: proposeMock,
}));

const ctx = buildToolContext({
  userId: "user-1",
  locale: "en",
  orgId: "org-1",
  countryCode: "GR",
  baseCurrency: "EUR",
  role: "owner",
  channel: "agent",
});

describe("AI tools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("offers the shared tools for reading, and no write call among them", async () => {
    const { createTools } = await import("@/lib/ai/tools");
    const names = Object.keys(createTools(ctx, { role: "owner" }));
    const shared = names.filter(
      (n) => !n.startsWith("createDraft") && n !== "bookExpense",
    );

    expect(shared.sort()).toEqual(["describe", "get", "report", "search"]);
    // The named tools of earlier versions are gone.
    for (const old of agentTools.map((t) => t.name))
      expect(names).not.toContain(old);
    expect(names).not.toContain("search_contacts");
  });

  it("offers search and get to every role, accountant included", async () => {
    const { createTools } = await import("@/lib/ai/tools");
    for (const role of ["owner", "member", "accountant"] as const) {
      expect(createTools(ctx, { role }), role).toHaveProperty("search");
      expect(createTools(ctx, { role }), role).toHaveProperty("get");
    }
  });

  it("exposes write tools only for non-accountant roles", async () => {
    const { createTools } = await import("@/lib/ai/tools");

    const ownerTools = createTools(ctx, { role: "owner" });
    const accountantTools = createTools(ctx, { role: "accountant" });

    expect(ownerTools).toHaveProperty("createDraftInvoice");
    expect(ownerTools).toHaveProperty("bookExpense");
    expect(accountantTools).not.toHaveProperty("createDraftInvoice");
    expect(accountantTools).not.toHaveProperty("bookExpense");
  });
});
