import { describe, expect, it } from "vitest";
import { registry } from "@/lib/capabilities";

const reports = registry.capabilities.filter((c) => c.entity === "insight");

describe("the ten report inputs refuse unknown fields", () => {
  it("has ten reports", () => {
    expect(reports).toHaveLength(10);
  });

  it.each(reports.map((c) => [c.name, c] as const))("%s", (_name, cap) => {
    const r = cap.input.safeParse({ month_typo: "2026-01" });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.code)).toContain("unrecognized_keys");
  });

  it("refuses {month} for the revenue summary instead of answering for another period", () => {
    const cap = registry.get("get_revenue_summary")!;
    expect(cap.input.safeParse({ month: "2026-01" }).success).toBe(false);
    expect(cap.input.safeParse({ period: "last_month" }).success).toBe(true);
  });
});
