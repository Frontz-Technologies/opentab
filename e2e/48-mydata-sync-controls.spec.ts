import { expect, test, type Page } from "@playwright/test";
import { chooseSelectOption, registerTestUser, TEST_USER } from "./helpers";
import { countsRow, seedMydataStatus } from "./mydata-sync-rows";

// Nothing here presses Sync now, Check history again or Save date: the worker
// in CI is real and the seeded key cannot be decrypted. The spec checks what
// the user is told before acting, and the delete dialog.
const USER = {
  ...TEST_USER,
  name: "E2E Sync Controls",
  email: `e2e-sync-ctl-${process.env.OPENTAB_E2E_RUN_ID ?? "local"}@opentab.dev`,
};

test.describe.configure({ mode: "serial" });

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page, USER);
});

test.afterAll(async () => {
  await page.close();
});

async function open(environment: "sandbox" | "production" = "production") {
  await seedMydataStatus(USER.email, {
    environment,
    lastError: null,
    received: countsRow(),
    unmatchedDocuments: 0,
  });
  await page.goto("/settings/integrations/mydata");
}

test("the start date warns before an earlier or a later date, and refuses a future one", async () => {
  await open();
  const date = page.getByLabel("Start date");
  const save = page.getByRole("button", { name: "Save date" });
  await expect(date).toHaveValue("2026-01-01");
  await expect(save).toBeDisabled();

  await date.fill("2025-06-01");
  await expect(page.getByRole("status")).toContainText(
    "read your history again from this date",
  );
  await expect(save).toBeEnabled();

  await date.fill("2026-02-01");
  await expect(page.getByRole("status")).toContainText(
    "will not be imported from now on",
  );

  await date.fill("2999-01-01");
  await expect(
    page.getByText("Pick a date from 1 January 2021 up to today."),
  ).toBeVisible();
  await expect(save).toBeDisabled();

  await date.fill("2026-01-01");
  await expect(page.getByRole("status")).toHaveCount(0);
});

test("Check history again asks first and cancel does nothing", async () => {
  await open();
  await page.getByRole("button", { name: "Check history again" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(
    "Documents already imported are not added twice",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("History check requested")).toHaveCount(0);
});

test("switching environment warns about a fresh start before saving", async () => {
  await open("sandbox");
  const warning = page.getByText("starts a fresh sync from your start date");
  await expect(warning).toHaveCount(0);
  await chooseSelectOption(page, page.locator("#environment"), "Production");
  await expect(warning).toBeVisible();
});

test("the first save asks for a start date", async () => {
  await seedMydataStatus(USER.email, {
    credential: false,
    environment: "production",
    lastError: null,
    received: null,
    unmatchedDocuments: 0,
  });
  await page.goto("/settings/integrations/mydata");
  await expect(page.getByLabel("Start date")).toHaveValue(
    `${new Date().getUTCFullYear()}-01-01`,
  );
  await expect(page.getByTestId("sync-controls")).toHaveCount(0);
});

test("deleting credentials asks in words and hides the sync section", async () => {
  await open();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(
    "Documents and invoices already imported stay in OpenTab.",
  );
  await dialog.getByRole("button", { name: "Delete credentials" }).click();
  await expect(page.getByTestId("sync-status")).toHaveCount(0);
});
