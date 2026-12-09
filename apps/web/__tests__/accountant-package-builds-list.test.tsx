// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { createTranslator } from "next-intl";
import type { AccountantPackage } from "@opentab/db/schema";
import en from "../messages/en.json";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
}));
vi.mock("@/app/(app)/accountant/build-button", () => ({
  BuildButton: ({ label }: { label?: string }) => (
    <button data-testid="build-again">{label}</button>
  ),
}));
vi.mock("@/app/(app)/accountant/share-dialog", () => ({
  ShareDialog: () => <button data-testid="share-open">Share</button>,
}));

import { BuildsList } from "@/app/(app)/accountant/builds-list";
import { isPackageExpired } from "@/lib/accountant-package";

const DAY = 86_400_000;

function pkg(fields: Partial<AccountantPackage>): AccountantPackage {
  return {
    id: "p-1",
    orgId: "o-1",
    period: "2026-03",
    status: "ready",
    filePath: "o-1/packages/p-1.zip",
    fileSize: 2048,
    entryCount: 3,
    missingCount: 1,
    shareTokenHash: null,
    sharePasswordHash: null,
    shareMaxDownloads: null,
    shareExpiresAt: null,
    shareRevokedAt: null,
    shareAccessCount: 0,
    shareFailedAttempts: 0,
    shareLockedUntil: null,
    createdBy: "u-1",
    createdAt: new Date(Date.now() - 31 * DAY),
    expiresAt: new Date(Date.now() + DAY),
    ...fields,
  };
}

const format = {
  dateFormat: "DD/MM/YYYY",
  numberFormat: "us",
  timeZone: "Europe/Athens",
} as const;

async function renderList(packages: AccountantPackage[]) {
  render(
    await BuildsList({ packages, liveShares: {}, canShare: true, format }),
  );
  return within(screen.getByTestId("accountant-builds"));
}

describe("isPackageExpired", () => {
  const now = new Date("2026-04-10T12:00:00Z");
  it.each([
    ["expired status", "expired", null, true],
    [
      "ready, end date in the past",
      "ready",
      new Date("2026-04-10T11:59:59Z"),
      true,
    ],
    ["ready, end date is now", "ready", now, true],
    ["ready, end date ahead", "ready", new Date("2026-04-10T12:00:01Z"), false],
    ["ready, no end date", "ready", null, false],
    ["building past its end date", "building", new Date("2026-01-01"), false],
    ["failed past its end date", "failed", new Date("2026-01-01"), false],
  ] as const)("%s", (_name, status, expiresAt, expected) => {
    expect(isPackageExpired({ status, expiresAt }, now)).toBe(expected);
  });
});

describe("BuildsList expired packages", () => {
  it("shows Expired and Build again, with no Download or Share, for a ready row past its end date", async () => {
    const list = await renderList([
      pkg({ expiresAt: new Date(Date.now() - 2 * DAY) }),
    ]);
    expect(list.getByText("Expired")).toBeTruthy();
    expect(list.queryByText("Ready")).toBeNull();
    expect(list.getByTestId("build-again")).toBeTruthy();
    expect(list.queryByText("Download")).toBeNull();
    expect(list.queryByTestId("share-open")).toBeNull();
    expect(
      list.getByText(/This package expired on \d{2}\/\d{2}\/\d{4}/),
    ).toBeTruthy();
  });

  it("shows the same for a row the cleanup has marked expired", async () => {
    const list = await renderList([
      pkg({
        status: "expired",
        filePath: null,
        expiresAt: new Date(Date.now() - 40 * DAY),
      }),
    ]);
    expect(list.getByText("Expired")).toBeTruthy();
    expect(list.getByTestId("build-again")).toBeTruthy();
    expect(list.queryByText("Download")).toBeNull();
    expect(list.queryByTestId("share-open")).toBeNull();
    // Counts stay on expired rows.
    expect(list.getByText("2.0 KB")).toBeTruthy();
  });

  it("keeps Download and Share on a package that has not ended", async () => {
    const list = await renderList([pkg({})]);
    expect(list.getByText("Ready")).toBeTruthy();
    expect(list.getByText("Download")).toBeTruthy();
    expect(list.getByTestId("share-open")).toBeTruthy();
    expect(list.queryByTestId("build-again")).toBeNull();
  });
});
