import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { fillLineItem } from "./helpers";
import { seedUnreadMail, UNREAD_FILES, UNREAD_PERIOD } from "./seed";

// Mail files nobody could read, on the Inbox page. The rows come from
// e2e/seed.ts and carry only the mail date (12 June 2031), so a June 2031
// filter finds them and no other month does.

const todo = `/inbox?from=${UNREAD_PERIOD.from}&to=${UNREAD_PERIOD.to}`;

test.beforeEach(async ({ account }) => {
  await seedUnreadMail(account.email);
});

const card = (page: Page, file: string) =>
  page.locator("li").filter({ hasText: file }).first();

test("an unread file shows up in the month of its mail, and in no other", async ({
  page,
  gotoReady,
}) => {
  await gotoReady(todo);
  await expect(card(page, UNREAD_FILES.failed)).toBeVisible();
  await gotoReady("/inbox?from=2031-07-01&to=2031-07-31");
  await expect(card(page, UNREAD_FILES.failed)).toHaveCount(0);
});

test("a file being read asks nothing from the user", async ({
  page,
  gotoReady,
}) => {
  await gotoReady(todo);
  const row = card(page, UNREAD_FILES.reading);
  await expect(row.getByText("This file is being read.")).toBeVisible();
  await expect(row.getByRole("button")).toHaveCount(0);
});

test("a file waiting for AI points to the AI settings and can still become an expense", async ({
  page,
  gotoReady,
}) => {
  await gotoReady(todo);
  const row = card(page, UNREAD_FILES.waitingAi);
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

test("Create expense on an unread file opens the form beside the file", async ({
  page,
  gotoReady,
}) => {
  await gotoReady(todo);
  const row = card(page, UNREAD_FILES.failed);
  await expect(row.getByText("Could not read this file.")).toBeVisible();
  await row.getByRole("button", { name: "Create expense" }).click();
  await page.waitForURL(/\/expenses\/new\?inbox=[0-9a-f-]{36}$/);

  await expect(page.getByTestId("inbox-file")).toContainText(
    UNREAD_FILES.failed,
  );
  // No total was read: there is no line, never one of 0.00.
  await expect(page.getByLabel("Unit price", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Scanned item", qty: "1", price: "42" });

  // A file's bill needs someone to owe.
  await page.getByTestId("expense-save").click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Name the supplier, or set the date it was paid." }),
  ).toBeVisible();

  await page
    .getByPlaceholder("Select or type a supplier")
    .fill("Scanned Supplier");
  await page.keyboard.press("Tab");
  await page.getByTestId("expense-save").click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Scanned Supplier").first()).toBeVisible();
  await expect(page.getByText(/42[.,]00/).first()).toBeVisible();
  await expect(page.getByText(UNREAD_FILES.failed).first()).toBeVisible();

  // The file left the Inbox: the expense holds it now.
  await gotoReady(todo);
  await expect(card(page, UNREAD_FILES.failed)).toHaveCount(0);
});
