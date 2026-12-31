import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady, reloadHydrated } from "./fixtures";
import { businessToday, chooseSelectOption } from "./helpers";

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await signUp(page);
  // The VAT report and its period setting exist for Greece only.
  await goReady(page, "/settings/organisation");
  await chooseSelectOption(
    page,
    page.getByRole("button", { name: "Country", exact: true }),
    "Greece",
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();
});

test.afterAll(async () => {
  await page.close();
});

const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** First and last day of the calendar month or quarter holding today. */
function currentPeriod(length: 1 | 3) {
  const [y, month] = businessToday().split("-").map(Number);
  const first = Math.floor((month - 1) / length) * length;
  const last = new Date(Date.UTC(y, first + length, 0)).getUTCDate();
  return {
    start: iso(y, first + 1, 1),
    end: iso(y, first + length, last),
  };
}

async function savePeriod(label: string) {
  await goReady(page, "/settings/organisation");
  await chooseSelectOption(
    page,
    page.locator('[data-testid="vat-period"]:visible'),
    label,
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();
}

test("the VAT report opens on the period the business files for", async () => {
  await savePeriod("Monthly");
  await reloadHydrated(page);
  await expect(
    page.locator('[data-testid="vat-period"]:visible'),
  ).toContainText("Monthly");

  const month = currentPeriod(1);
  await goReady(page, "/reports/vat");
  await expect(page).toHaveURL(/\/reports\/vat$/);
  const range = page.getByRole("button", { name: "Date range" });
  await expect(range).toContainText(month.start, { timeout: 15000 });
  await expect(range).toContainText(month.end);

  await savePeriod("Quarterly");
  const quarter = currentPeriod(3);
  await goReady(page, "/reports/vat");
  await expect(range).toContainText(quarter.start, { timeout: 15000 });
  await expect(range).toContainText(quarter.end);
});

test("setting it back to not set keeps the page on the assumed month", async () => {
  await savePeriod("Not set (monthly is assumed)");
  await reloadHydrated(page);
  await expect(
    page.locator('[data-testid="vat-period"]:visible'),
  ).toContainText("Not set");
  const month = currentPeriod(1);
  await goReady(page, "/reports/vat");
  await expect(page).toHaveURL(/\/reports\/vat$/);
  await expect(page.getByRole("button", { name: "Date range" })).toContainText(
    month.start,
    { timeout: 15000 },
  );
});
