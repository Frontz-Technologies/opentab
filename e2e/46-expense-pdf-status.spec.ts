import { expect, test, type Page } from "@playwright/test";
import { registerTestUser, TEST_USER } from "./helpers";
import { seedExpenseWithPdfState } from "./pdf-status-rows";

// The rows are seeded: nothing here downloads from a provider.
let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page);
});

test.afterAll(async () => {
  await page.close();
});

test("shows that the PDF is being fetched, without a retry button", async () => {
  const id = await seedExpenseWithPdfState(
    TEST_USER.email,
    "pending",
    `pending-${process.env.OPENTAB_E2E_RUN_ID}`,
  );
  await page.goto(`/expenses/${id}`);
  await expect(
    page.getByText("Fetching the PDF from the provider."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("a failed fetch can be tried again and goes back to waiting", async () => {
  const id = await seedExpenseWithPdfState(
    TEST_USER.email,
    "failed",
    `failed-${process.env.OPENTAB_E2E_RUN_ID}`,
  );
  await page.goto(`/expenses/${id}`);
  await expect(
    page.getByText("Could not reach the provider after several tries."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByText("Fetching the PDF from the provider."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
});
