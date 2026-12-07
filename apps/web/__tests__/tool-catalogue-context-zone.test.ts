import { describe, it, expect } from "vitest";
import { buildToolContext, todayInZone } from "@/lib/tool-catalogue";
import { greeceProvider } from "@/lib/country/providers/gr";
import { internationalProvider } from "@/lib/country/providers/international";

const build = (timeZone: string | null, defaultTimeZone?: string) =>
  buildToolContext({
    userId: "u",
    locale: "en",
    orgId: "o",
    countryCode: null,
    baseCurrency: "EUR",
    role: "owner",
    timeZone,
    defaultTimeZone,
  }).timeZone;

describe("time zone fallback", () => {
  it("Greece has Athens as its default, international has none", () => {
    expect(greeceProvider.defaultTimeZone).toBe("Europe/Athens");
    expect(internationalProvider.defaultTimeZone).toBeUndefined();
  });

  it("uses the provider zone while the saved zone is the UTC default", () => {
    expect(build("UTC", "Europe/Athens")).toBe("Europe/Athens");
    expect(build(null, "Europe/Athens")).toBe("Europe/Athens");
  });

  it("keeps a zone the user saved", () => {
    expect(build("Pacific/Auckland", "Europe/Athens")).toBe("Pacific/Auckland");
  });

  it("stays on UTC with no provider zone", () => {
    expect(build("UTC")).toBe("UTC");
  });

  it("1 Dec 00:30 in Athens is December, not November", () => {
    const zone = build("UTC", "Europe/Athens");
    expect(todayInZone(new Date("2026-11-30T22:30:00Z"), zone)).toBe(
      "2026-12-01",
    );
  });
});
