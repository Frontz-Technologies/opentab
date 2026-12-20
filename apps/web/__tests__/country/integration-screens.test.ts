import { describe, it, expect } from "vitest";
import { integrationNavItems } from "@/lib/country/enablement";
import { visibleSetupSteps } from "@/components/onboarding/quick-setup";
import { mydataActionStatus } from "../../app/(app)/invoices/[id]/mydata-actions";
import { greeceProvider } from "@/lib/country/providers/gr";
import { internationalProvider } from "@/lib/country/providers/international";

describe("integrationNavItems", () => {
  it("is empty for no integrations", () => {
    expect(integrationNavItems([])).toEqual([]);
  });

  it("lists mydata, which declares a dashboard module", () => {
    const items = integrationNavItems(greeceProvider.integrations);
    expect(items.some((i) => i.kind === "mydata")).toBe(true);
  });

  it("drops integrations without a dashboard module", () => {
    expect(integrationNavItems([{ kind: "x", label: "X" } as never])).toEqual(
      [],
    );
  });
});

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

describe("mydataActionStatus", () => {
  it("returns the status when myDATA is enabled", () => {
    expect(mydataActionStatus(true, 2)).toBe(2);
  });

  it("returns null when it is not enabled", () => {
    expect(mydataActionStatus(false, 2)).toBeNull();
  });

  it("returns null without a submission", () => {
    expect(mydataActionStatus(true, null)).toBeNull();
    expect(mydataActionStatus(false, null)).toBeNull();
  });
});
