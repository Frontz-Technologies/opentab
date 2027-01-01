import { describe, expect, it } from "vitest";

import { getUserFormatPrefs } from "@/app/(app)/accountant/user-format-prefs";

const sessionOf = (user: Record<string, string>) =>
  ({ user, org: { timeZone: "Europe/Athens" } }) as unknown as Parameters<
    typeof getUserFormatPrefs
  >[0];

describe("getUserFormatPrefs", () => {
  it("returns the session's formats and the company's time zone", async () => {
    const session = sessionOf({
      dateFormat: "MM/DD/YYYY",
      numberFormat: "us",
    });
    expect(await getUserFormatPrefs(session)).toEqual({
      dateFormat: "MM/DD/YYYY",
      numberFormat: "us",
      timeZone: "Europe/Athens",
    });
  });

  it("uses the settings defaults when nothing is saved", async () => {
    expect(await getUserFormatPrefs(sessionOf({}))).toEqual({
      dateFormat: "DD/MM/YYYY",
      numberFormat: "eu",
      timeZone: "Europe/Athens",
    });
  });
});
