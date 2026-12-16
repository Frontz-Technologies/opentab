import { describe, it, expect } from "vitest";
import { getCountryProvider } from "@/lib/country";
import { efkaOptions } from "@/app/(app)/settings/organisation/tax-profile";

const label = (level: number, amount: string) => `${level}: ${amount}`;
const category3 = (format: "eu" | "us" | "fr") =>
  efkaOptions(getCountryProvider("GR"), label, format)?.find(
    (o) => o.value === "3",
  )?.label;

describe("efkaOptions amounts", () => {
  it("follow the user's number format", () => {
    expect(category3("us")).toBe("3: €370.63");
    expect(category3("eu")).toBe("3: €370,63");
    expect(category3("fr")).toBe("3: €370,63");
  });
});
