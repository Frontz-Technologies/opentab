import { describe, it, expect } from "vitest";
import { cursorSchema } from "@/lib/country/providers/gr/integrations/mydata/inbound/cursor";
import { emptyCounts } from "@/lib/country/providers/gr/integrations/mydata/inbound/counts";
import { countsRow, cursorRow } from "../../../e2e/mydata-sync-rows";

// The e2e seed must not drift from what the sync really stores.
describe("e2e myDATA sync rows", () => {
  it("the cursor parses with the app's own schema", () => {
    const parsed = cursorSchema.safeParse(cursorRow("2026-01-01", "sandbox"));
    expect(parsed.success).toBe(true);
  });
  it("the counts have exactly the stored fields", () => {
    expect(Object.keys(countsRow()).sort()).toEqual(
      Object.keys(emptyCounts()).sort(),
    );
  });
});
