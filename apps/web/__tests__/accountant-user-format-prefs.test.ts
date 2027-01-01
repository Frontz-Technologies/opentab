import { describe, expect, it, vi } from "vitest";

const { zone } = vi.hoisted(() => ({
  zone: { value: "Europe/Athens", fails: false },
}));

// The zone rule itself (saved zone, else the country default) is the tool
// context's; this test checks that the page takes its zone from there.
vi.mock("@/lib/web-context", () => ({
  contextForWeb: async () => {
    if (zone.fails) throw new Error("down");
    return { org: { timeZone: zone.value } };
  },
}));

import { getUserFormatPrefs } from "@/app/(app)/accountant/user-format-prefs";

const sessionOf = (user: Record<string, string>) =>
  ({ user }) as unknown as Parameters<typeof getUserFormatPrefs>[0];

describe("getUserFormatPrefs", () => {
  it("returns the session's formats and the context's time zone", async () => {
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

  it("falls back to UTC when the zone lookup fails", async () => {
    zone.fails = true;
    expect(await getUserFormatPrefs(sessionOf({}))).toMatchObject({
      timeZone: "UTC",
    });
  });
});
