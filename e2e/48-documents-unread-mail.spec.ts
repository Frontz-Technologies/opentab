import { expect, test, type Page } from "@playwright/test";
import { registerTestUser } from "./helpers";
import { seedUnreadMail, UNREAD_FILES, UNREAD_PERIOD } from "./seed";

// Mail files nobody could read, on the documents page. The rows come from
// e2e/seed.ts and carry only the mail date (12 June 2031), so a June 2031
// filter finds them and no other month does.

const todo = `/documents?tab=todo&from=${UNREAD_PERIOD.from}&to=${UNREAD_PERIOD.to}`;

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page);
  await seedUnreadMail();
});

test.afterAll(async () => {
  await page.close();
});

const card = (file: string) =>
  page.locator("li").filter({ hasText: file }).first();

test("an unread file shows up in the month of its mail, and in no other", async () => {
  await page.goto(todo);
  await expect(card(UNREAD_FILES.failed)).toBeVisible();
  await page.goto("/documents?tab=todo&from=2031-07-01&to=2031-07-31");
  await expect(card(UNREAD_FILES.failed)).toHaveCount(0);
});

test("a file being read asks nothing from the user", async () => {
  await page.goto(todo);
  const row = card(UNREAD_FILES.reading);
  await expect(row.getByText("This file is being read.")).toBeVisible();
  await expect(row.getByRole("button")).toHaveCount(0);
});

test("a file waiting for AI points to the AI settings and can still become an expense", async () => {
  await page.goto(todo);
  const row = card(UNREAD_FILES.waitingAi);
  await expect(row.getByText("waiting for AI")).toBeVisible();
  await expect(row.getByRole("link", { name: "AI settings" })).toHaveAttribute(
    "href",
    "/settings/integrations/ai",
  );
  await expect(
    row.getByRole("button", { name: "Create expense" }),
  ).toBeVisible();
  await expect(row.getByRole("button", { name: "Ignore" })).toBeVisible();
});

test("Create expense on an unread file opens the form, and the amount can be typed", async () => {
  await page.goto(todo);
  const row = card(UNREAD_FILES.failed);
  await expect(row.getByText("Could not read this file.")).toBeVisible();
  await row.getByRole("button", { name: "Create expense" }).click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}\/edit$/);

  // The amount is not locked to a source: there is no "cannot be changed" note.
  await expect(
    page.getByRole("note").filter({ hasText: "cannot be changed here" }),
  ).toHaveCount(0);
  await page.getByLabel("Unit price", { exact: true }).first().fill("42.50");

  const category = page
    .locator('button[aria-haspopup="listbox"]')
    .filter({ hasText: /select.*categor/i })
    .first();
  if ((await category.count()) > 0) {
    await category.click();
    await page.getByRole("option").first().click();
  }
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  console.log("DEBUG48", page.url(), await page.locator("main").innerText());
  await expect(page.getByText(/42[.,]50/).first()).toBeVisible();

  // The file left the to-do list: the expense holds it now.
  await page.goto(todo);
  await expect(card(UNREAD_FILES.failed)).toHaveCount(0);
});
