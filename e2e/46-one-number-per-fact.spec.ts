import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady, reloadHydrated } from "./fixtures";
import { createContact, fillLineItem, pickClient } from "./helpers";
import { fillVat, savedSale } from "./sale-form";

const CLIENT = "Single Number Client";

let page: Page;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Opens the "Due date" calendar and picks the day `daysAgo` days back. */
async function pickDueDate(daysAgo: number) {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  day.setDate(day.getDate() - daysAgo);
  const monthsBack =
    (now.getFullYear() - day.getFullYear()) * 12 +
    (now.getMonth() - day.getMonth());

  await page.getByRole("button", { name: "Due date" }).click();
  for (let i = 0; i < monthsBack; i++) {
    await page
      .getByRole("button", { name: "Go to the Previous Month" })
      .click();
  }
  // "Friday, November 13th, 2026"
  await page
    .getByRole("button", {
      name: new RegExp(
        `${MONTHS[day.getMonth()]} ${day.getDate()}(st|nd|rd|th), ${day.getFullYear()}`,
      ),
    })
    .click();
}

// Prices are net; at 24% VAT the gross is 100 -> 124.00, 250 -> 310.00,
// 40 -> 49.60 (40 x 0.24 = 9.60).
async function publishInvoice(price: string, dueDaysAgo: number | null) {
  await goReady(page, "/invoices/new");
  await pickClient(page, CLIENT);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Consulting", qty: "1", price });
  // A fresh account has no country, so the line defaults to 0% VAT, which cannot be published.
  await fillVat(page, "24");
  if (dueDaysAgo !== null) await pickDueDate(dueDaysAgo);
  await page.getByRole("button", { name: /^Publish$/ }).click();
  // The app opens the saved invoice, not the list; the tests go to the list themselves.
  await savedSale(page);
}

// One per invoice of this spec's client: a table row on desktop, a card on
// mobile.
const rows = () =>
  page
    .locator("tbody tr:visible, a[href^='/invoices/']:visible")
    .filter({ hasText: CLIENT });

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await signUp(page);
  await createContact(page, { company: CLIENT });
  // Two invoices past their due date, one with no due date.
  await publishInvoice("100", 45);
  await publishInvoice("250", 20);
  await publishInvoice("40", null);
});

test.afterAll(async () => {
  await page.close();
});

test("the dashboard overdue count is the number of rows in the overdue list", async () => {
  await goReady(page, "/dashboard");
  const line = page.getByText(/\d+ overdue/).first();
  await expect(line).toBeVisible({ timeout: 15000 });
  const count = Number((await line.innerText()).match(/(\d+) overdue/)![1]);
  expect(count).toBe(2);

  await goReady(page, "/invoices?filter=overdue");
  await expect(rows()).toHaveCount(count, { timeout: 15000 });
  await expect(
    page.getByRole("button", { name: "Overdue", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("the Overdue chip opens the same filtered list and All brings the rest back", async () => {
  await goReady(page, "/invoices");
  await expect(rows()).toHaveCount(3, { timeout: 15000 });

  await page.getByRole("button", { name: "Overdue", exact: true }).click();
  await page.waitForURL("**/invoices?filter=overdue");
  await expect(rows()).toHaveCount(2);

  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.waitForURL("**/invoices");
  await expect(rows()).toHaveCount(3);
});

test("a chip clicked on the Overdue list is the one applied, also after reload and back", async () => {
  const chip = (name: string) =>
    page.getByRole("button", { name, exact: true });
  for (const name of ["Paid", "Draft", "Sent"]) {
    await goReady(page, "/invoices?filter=overdue");
    await expect(rows()).toHaveCount(2, { timeout: 15000 });

    await chip(name).click();
    await page.waitForURL(`**/invoices?status=${name.toLowerCase()}`);
    await expect(chip(name)).toHaveAttribute("aria-pressed", "true");
    await expect(chip("All")).toHaveAttribute("aria-pressed", "false");
    // None of the three invoices is paid, draft or sent-and-not-overdue.
    await expect(rows()).toHaveCount(0);

    await reloadHydrated(page);
    await expect(chip(name)).toHaveAttribute("aria-pressed", "true");
    // Back pressed before the page has hydrated is lost.
    await page.waitForLoadState("networkidle");

    await page.goBack();
    await page.waitForURL("**/invoices?filter=overdue");
    await expect(chip("Overdue")).toHaveAttribute("aria-pressed", "true");
    await expect(rows()).toHaveCount(2);

    await page.goForward();
    await page.waitForURL(`**/invoices?status=${name.toLowerCase()}`);
    await expect(chip(name)).toHaveAttribute("aria-pressed", "true");
  }
});

test("the overdue badge is on the same two invoices", async () => {
  await goReady(page, "/invoices");
  await expect(rows()).toHaveCount(3, { timeout: 15000 });
  // A table row on desktop, a card on mobile; the chip is neither.
  const marked = rows().filter({ hasText: "Overdue" });
  await expect(marked).toHaveCount(2);
});
