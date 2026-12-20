import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { seedMydataStatus } from "./mydata-sync-rows";
import { setTestOrgCountry } from "./seed";

// Nothing here calls AADE: the state is seeded and no button is pressed.

async function expandSidebar(
  page: Page,
  gotoReady: (path: string) => Promise<void>,
): Promise<void> {
  await gotoReady("/dashboard");
  await page
    .context()
    .addCookies([{ name: "sidebar_state", value: "true", url: page.url() }]);
  await gotoReady("/dashboard");
}

const notConnected = {
  credential: false,
  environment: "production",
  lastError: null,
  received: null,
  unmatchedDocuments: 0,
} as const;

test("a Greek organisation without myDATA credentials has no myDATA menu entry", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedMydataStatus(account.email, notConnected);
  await expandSidebar(page, gotoReady);
  const sidebar = page.locator('[data-slot="sidebar"]');
  await expect(sidebar.getByRole("link", { name: /myDATA/ })).toHaveCount(0);
  await expect(sidebar.getByRole("link", { name: /Invoices/ })).toBeVisible();
});

test("a Greek organisation without credentials still sees the Connect myDATA setup step", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedMydataStatus(account.email, notConnected);
  await gotoReady("/dashboard");
  await expect(page.getByText("Connect myDATA").first()).toBeVisible();
});

test("an organisation outside Greece has no myDATA setup step or menu entry", async ({
  page,
  account,
  gotoReady,
}) => {
  await setTestOrgCountry(account.email, "DE");
  await expandSidebar(page, gotoReady);
  await expect(page.getByText("Connect myDATA")).toHaveCount(0);
  const sidebar = page.locator('[data-slot="sidebar"]');
  await expect(sidebar.getByRole("link", { name: /myDATA/ })).toHaveCount(0);
});
