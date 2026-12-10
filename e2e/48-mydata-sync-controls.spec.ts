import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { chooseSelectOption } from "./helpers";
import { countsRow, seedMydataStatus } from "./mydata-sync-rows";

// Nothing here presses Sync now, Check history again or Save date: the worker
// in CI is real and the seeded key cannot be decrypted. The spec checks what
// the user is told before acting, and the delete dialog.
// The settings layout renders the page twice (desktop and mobile, one hidden).
const shown = (l: Locator) => l.filter({ visible: true });

async function open(
  page: Page,
  email: string,
  gotoReady: (path: string) => Promise<void>,
  environment: "sandbox" | "production" = "production",
) {
  await seedMydataStatus(email, {
    environment,
    lastError: null,
    received: countsRow(),
    unmatchedDocuments: 0,
  });
  await gotoReady("/settings/integrations/mydata");
}

test("the start date warns before an earlier or a later date, and refuses a future one", async ({
  page,
  account,
  gotoReady,
}) => {
  await open(page, account.email, gotoReady);
  const date = shown(page.getByLabel("Start date"));
  const save = shown(page.getByRole("button", { name: "Save date" }));
  await expect(date).toHaveValue("2026-01-01");
  await expect(save).toBeDisabled();

  // The page hydrates after the layout, so a fill can be lost: repeat it.
  await expect(async () => {
    await date.fill("2025-06-01");
    await expect(shown(page.getByRole("status"))).toContainText(
      "read your history again from this date",
      { timeout: 2_000 },
    );
  }).toPass();
  await expect(save).toBeEnabled();

  await date.fill("2026-02-01");
  await expect(shown(page.getByRole("status"))).toContainText(
    "will not be imported from now on",
  );

  await date.fill("2999-01-01");
  await expect(
    shown(page.getByText("Pick a date from 1 January 2021 up to today.")),
  ).toBeVisible();
  await expect(save).toBeDisabled();

  await date.fill("2026-01-01");
  await expect(shown(page.getByRole("status"))).toHaveCount(0);
});

test("Check history again asks first and cancel does nothing", async ({
  page,
  account,
  gotoReady,
}) => {
  await open(page, account.email, gotoReady);
  await shown(
    page.getByRole("button", { name: "Check history again" }),
  ).click();
  const dialog = shown(page.getByRole("dialog"));
  await expect(dialog).toContainText(
    "Documents already imported are not added twice",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(shown(page.getByText("History check requested"))).toHaveCount(0);
});

test("switching environment warns about a fresh start before saving", async ({
  page,
  account,
  gotoReady,
}) => {
  await open(page, account.email, gotoReady, "sandbox");
  const warning = shown(
    page.getByText("starts a fresh sync from your start date"),
  );
  await expect(warning).toHaveCount(0);
  await chooseSelectOption(
    page,
    shown(page.locator("#environment")),
    "Production",
  );
  await expect(warning).toBeVisible();
});

test("the first save asks for a start date", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedMydataStatus(account.email, {
    credential: false,
    environment: "production",
    lastError: null,
    received: null,
    unmatchedDocuments: 0,
  });
  await gotoReady("/settings/integrations/mydata");
  await expect(shown(page.getByLabel("Start date"))).toHaveValue(
    `${new Date().getUTCFullYear()}-01-01`,
  );
  await expect(shown(page.getByTestId("sync-controls"))).toHaveCount(0);
});

test("deleting credentials asks in words and hides the sync section", async ({
  page,
  account,
  gotoReady,
}) => {
  await open(page, account.email, gotoReady);
  await shown(
    page.getByRole("button", { name: "Delete", exact: true }),
  ).click();
  const dialog = shown(page.getByRole("dialog"));
  await expect(dialog).toContainText(
    "Documents and invoices already imported stay in OpenTab.",
  );
  await dialog.getByRole("button", { name: "Delete credentials" }).click();
  await expect(shown(page.getByTestId("sync-status"))).toHaveCount(0);
});
