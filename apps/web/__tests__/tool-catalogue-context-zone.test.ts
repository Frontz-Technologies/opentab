import { describe, it, expect } from "vitest";
import { buildToolContext } from "./helpers/tool-catalogue-db";
import { todayInZone } from "@/lib/reports";
import { greeceProvider } from "@/lib/country/providers/greece";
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
  }).org.timeZone;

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

  it("00:30 Athens on 1 Jan is 1 Jan, not 31 Dec", () => {
    const ctx = buildToolContext({
      userId: "u",
      locale: "en",
      orgId: "o",
      countryCode: "GR",
      baseCurrency: "EUR",
      role: "owner",
      timeZone: "UTC",
      defaultTimeZone: greeceProvider.defaultTimeZone,
      now: () => new Date("2026-12-31T22:30:00Z"),
    });
    expect(todayInZone(ctx.now(), ctx.org.timeZone)).toBe("2027-01-01");
  });

  it("an org with no saved zone and no country default gets the UTC day", () => {
    const ctx = buildToolContext({
      userId: "u",
      locale: "en",
      orgId: "o",
      countryCode: null,
      baseCurrency: "EUR",
      role: "owner",
      timeZone: "UTC",
      now: () => new Date("2026-12-31T22:30:00Z"),
    });
    expect(todayInZone(ctx.now(), ctx.org.timeZone)).toBe("2026-12-31");
  });

  it("1 Dec 00:30 in Athens is December, not November", () => {
    const zone = build("UTC", "Europe/Athens");
    expect(todayInZone(new Date("2026-11-30T22:30:00Z"), zone)).toBe(
      "2026-12-01",
    );
  });
});
