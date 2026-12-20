import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";
import { seedInvoiceWithSubmission } from "./mydata-qr-rows";
import { countsRow, seedMydataStatus } from "./mydata-sync-rows";

// Nothing here submits anything to AADE: rows are seeded and no button is pressed.
const CONFIRMED = 3;
const FAILED = 4;

// The settings layout renders the page twice (desktop and mobile, one hidden).
const shown = (l: Locator) => l.filter({ visible: true });

const synced = {
  environment: "production",
  lastError: null,
  received: countsRow(),
  unmatchedDocuments: 0,
} as const;

test("active credential: invoice shows the myDATA badge, MARK and Cancel", async ({
  page,
  account,
  gotoReady,
}) => {
  const id = await seedInvoiceWithSubmission(account.email, {
    number: "E2E-SW-1",
    status: CONFIRMED,
    qrUrl: null,
  });
  await gotoReady(`/invoices/${id}`);
  await expect(page.getByText("Confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText("400000000000001")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Cancel on myDATA" }),
  ).toBeVisible();
});

test("active credential: a failed submission shows Failed and Retry", async ({
  page,
  account,
  gotoReady,
}) => {
  const id = await seedInvoiceWithSubmission(account.email, {
    number: "E2E-SW-2",
    status: FAILED,
    qrUrl: null,
  });
  await gotoReady(`/invoices/${id}`);
  await expect(page.getByText("Failed", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry myDATA" }),
  ).toBeVisible();
});

test("inactive credential: only the read-only confirmed line", async ({
  page,
  account,
  gotoReady,
}) => {
  const id = await seedInvoiceWithSubmission(account.email, {
    number: "E2E-SW-3",
    status: CONFIRMED,
    qrUrl: null,
    credential: "inactive",
    extra: [{ status: FAILED, errorMessage: "boom" }],
  });
  await gotoReady(`/invoices/${id}`);
  await expect(page.getByText("Reported to myDATA")).toBeVisible();
  await expect(page.getByText("400000000000001")).toBeVisible();
  await expect(page.getByText("Confirmed", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Failed", { exact: true })).toHaveCount(0);
  await expect(page.getByText("boom")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Cancel on myDATA" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry myDATA" })).toHaveCount(
    0,
  );
});

test("inactive credential: a failed submission leaves no trace", async ({
  page,
  account,
  gotoReady,
}) => {
  const id = await seedInvoiceWithSubmission(account.email, {
    number: "E2E-SW-4",
    status: FAILED,
    qrUrl: null,
    credential: "inactive",
  });
  await gotoReady(`/invoices/${id}`);
  await expect(page.getByText("Reported to myDATA")).toHaveCount(0);
  await expect(page.getByText("Failed", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry myDATA" })).toHaveCount(
    0,
  );
});

test("settings, active credential: Connected and sync controls", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedMydataStatus(account.email, synced);
  await gotoReady("/settings/integrations/mydata");
  await expect(
    shown(page.getByText("Connected", { exact: true })),
  ).toBeVisible();
  await expect(
    shown(page.getByRole("button", { name: "Sync now" })),
  ).toBeVisible();
});

test("settings, inactive credential: Not Connected, setup form, no sync controls", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedMydataStatus(account.email, { ...synced, inactive: true });
  await gotoReady("/settings/integrations/mydata");
  await expect(
    shown(page.getByText("Not Connected", { exact: true })),
  ).toBeVisible();
  await expect(shown(page.getByLabel("AADE User ID"))).toBeVisible();
  // A reconnect picks the sync start date again; Test is for a live credential.
  await expect(shown(page.getByLabel("Start date"))).toBeVisible();
  await expect(
    shown(page.getByRole("button", { name: "Test Connection" })),
  ).toHaveCount(0);
  await expect(
    shown(page.getByRole("button", { name: "Sync now" })),
  ).toHaveCount(0);
});

test("settings, inactive credential: Delete is offered and does not reconnect", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedMydataStatus(account.email, { ...synced, inactive: true });
  await gotoReady("/settings/integrations/mydata");
  await shown(
    page.getByRole("button", { name: "Delete", exact: true }),
  ).click();
  await shown(page.getByRole("dialog"))
    .getByRole("button", { name: "Delete credentials" })
    .click();
  await expect(shown(page.getByText("Credentials deleted"))).toBeVisible();
  await expect(
    shown(page.getByText("Not Connected", { exact: true })),
  ).toBeVisible();
  await expect(
    shown(page.getByRole("button", { name: "Delete", exact: true })),
  ).toHaveCount(0);
});
