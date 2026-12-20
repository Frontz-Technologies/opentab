import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

// The myDATA module reaches the country registry through its imports. Loading
// it first must still leave every Greek integration defined.
describe("country provider load order", () => {
  it(
    "lists every Greek integration when the myDATA module loads first",
    { timeout: 30_000 },
    async () => {
      await import("@/lib/country/providers/gr/integrations/mydata");
      const { getCountryProvider } = await import("@/lib/country");
      const integrations = getCountryProvider("GR").integrations;
      expect(integrations.length).toBeGreaterThan(0);
      expect(integrations.every((i) => i !== undefined)).toBe(true);
      expect(integrations.map((i) => i.kind)).toContain("mydata");
    },
  );
});
