import { describe, it, expect } from "vitest";
import { visibleSetupSteps } from "@/components/onboarding/quick-setup";
import { internationalProvider } from "@/lib/country/providers/international";

describe("visibleSetupSteps", () => {
  it("includes connect_mydata when mydata is declared", () => {
    const ids = visibleSetupSteps(["mydata"]).map((s) => s.id);
    expect(ids).toContain("connect_mydata");
  });

  it("hides connect_mydata when mydata is not declared", () => {
    const ids = visibleSetupSteps([]).map((s) => s.id);
    expect(ids).not.toContain("connect_mydata");
    expect(ids).toContain("company_info");
  });

  it("hides connect_mydata for the international provider", () => {
    const ids = visibleSetupSteps(
      internationalProvider.integrations.map((i) => i.kind),
    ).map((s) => s.id);
    expect(ids).not.toContain("connect_mydata");
  });
});
