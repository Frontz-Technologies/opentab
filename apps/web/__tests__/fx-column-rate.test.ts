import { expect, it } from "vitest";
import { columnRate } from "@/lib/fx";

it("keeps the 8 decimals of the column, as a small rate needs", () => {
  expect(columnRate(0.00005234)).toBe("0.00005234");
});
