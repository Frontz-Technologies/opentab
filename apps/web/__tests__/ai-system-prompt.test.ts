import { afterEach, describe, expect, it, vi } from "vitest";
import { getSystemPrompt } from "@/lib/ai/system-prompt";
import type { SessionContext } from "@/lib/session";

describe("AI system prompt", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function makeSession(): SessionContext {
    return {
      user: {
        id: "user-1",
        name: "Alex",
        email: "alex@example.com",
        locale: "el",
      },
      org: {
        id: "org-1",
        name: "OpenTab",
        slug: "opentab",
        countryCode: "GR",
        defaultCurrency: "EUR",
        fiscalYearStart: 1,
        taxId: "EL123",
        taxAuthority: "Athens",
        addressLine1: null,
        addressLine2: null,
        city: null,
        postalCode: null,
        region: null,
        phone: null,
        email: null,
        isDemo: false,
        vatRegistered: null,
        vatPeriod: null,
        taxProfile: {},
        setupCompletedSteps: [],
      },
      role: "owner",
    };
  }

  it("includes greek tax context for greek organisations", async () => {
    const prompt = await getSystemPrompt(makeSession());

    expect(prompt).toContain("Organisation: OpenTab");
    expect(prompt).toContain("Greek Tax Context");
    expect(prompt).toContain("VAT rates");
  });

  it("says it is an AI assistant, forbids own arithmetic and gives today's date", async () => {
    vi.useFakeTimers({ now: new Date("2026-03-09T10:00:00Z") });

    const prompt = await getSystemPrompt(makeSession());

    expect(prompt).toContain("You are an AI assistant");
    expect(prompt).toContain("Never compute, add up or estimate numbers");
    expect(prompt).toContain("Today's date: 2026-03-09");
  });
});
