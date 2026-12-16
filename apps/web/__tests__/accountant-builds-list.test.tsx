// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { AccountantPackage } from "@opentab/db/schema";

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/app/(app)/accountant/build-button", () => ({
  BuildButton: () => <button type="button">retry</button>,
}));
vi.mock("@/app/(app)/accountant/share-dialog", () => ({
  ShareDialog: () => null,
}));

import { BuildsList } from "@/app/(app)/accountant/builds-list";

const format = {
  dateFormat: "DD/MM/YYYY",
  numberFormat: "eu",
  timeZone: "UTC",
} as const;

function pkg(over: Partial<AccountantPackage>): AccountantPackage {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    period: "2026-03",
    status: "ready",
    createdAt: new Date("2026-03-31T10:15:00Z"),
    entryCount: 12,
    missingCount: 0,
    fileSize: 2048,
    expiresAt: new Date(Date.now() + 86_400_000),
    ...over,
  } as AccountantPackage;
}

async function show(p: AccountantPackage) {
  render(
    await BuildsList({
      packages: [p],
      liveShares: {},
      canShare: true,
      format,
    }),
  );
}

describe("BuildsList labels", () => {
  afterEach(cleanup);

  it("shows all three pairs for a ready package, a real 0 included", async () => {
    await show(pkg({}));
    expect(screen.getByText("documents")).toBeTruthy();
    expect(screen.getByText("missing")).toBeTruthy();
    expect(screen.getByText("size")).toBeTruthy();
    expect(screen.getByText("0")).toBeTruthy();
  });

  it.each(["building", "failed"] as const)(
    "shows no empty labels for a %s package",
    async (status) => {
      await show(
        pkg({
          status,
          entryCount: null,
          missingCount: null,
          fileSize: null,
        }),
      );
      expect(screen.queryByText("documents")).toBeNull();
      expect(screen.queryByText("missing")).toBeNull();
      expect(screen.queryByText("size")).toBeNull();
      expect(screen.getByText("31/03/2026 10:15")).toBeTruthy();
    },
  );
});
