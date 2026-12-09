import { expect, test, type Page } from "@playwright/test";
import {
  createContact,
  fillLineItem,
  pickClient,
  registerTestUser,
} from "./helpers";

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

  await page.getByRole("button", { name: "Due date", exact: true }).click();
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

async function publishInvoice(price: string, dueDaysAgo: number | null) {
  await page.goto("/invoices/new");
  await pickClient(page, CLIENT);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Consulting", qty: "1", price });
  if (dueDaysAgo !== null) await pickDueDate(dueDaysAgo);
  await page.getByRole("button", { name: /^Publish$/ }).click();
  await page.waitForURL("**/invoices", { timeout: 15000 });
}

// One per invoice of this spec's client: a table row on desktop, a card on
// mobile. Other specs share the organisation, so the list holds more.
const rows = () =>
  page
    .locator("tbody tr:visible, a[href^='/invoices/']:visible")
    .filter({ hasText: CLIENT });

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page);
  // The database outlives a run: a second run on it keeps the first seed.
  await page.goto("/invoices");
  const seeded = await rows().count();
  if (seeded === 3) return;
  if (seeded !== 0) throw new Error(`Found ${seeded} seeded invoices, not 0/3`);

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
  await page.goto("/dashboard");
  const line = page.getByText(/\d+ overdue/).first();
  await expect(line).toBeVisible({ timeout: 15000 });
  const count = Number((await line.innerText()).match(/(\d+) overdue/)![1]);
  expect(count).toBe(2);

  await page.goto("/invoices?filter=overdue");
  await expect(rows()).toHaveCount(count, { timeout: 15000 });
  await expect(
    page.getByRole("button", { name: "Overdue", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("the Overdue chip opens the same filtered list and All brings the rest back", async () => {
  await page.goto("/invoices");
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
    await page.goto("/invoices?filter=overdue");
    await expect(rows()).toHaveCount(2, { timeout: 15000 });

    await chip(name).click();
    await page.waitForURL(`**/invoices?status=${name.toLowerCase()}`);
    await expect(chip(name)).toHaveAttribute("aria-pressed", "true");
    await expect(chip("All")).toHaveAttribute("aria-pressed", "false");
    // None of the three invoices is paid, draft or sent-and-not-overdue.
    await expect(rows()).toHaveCount(0);

    await page.reload();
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
  await page.goto("/invoices");
  await expect(rows()).toHaveCount(3, { timeout: 15000 });
  // A table row on desktop, a card on mobile; the chip is neither.
  const marked = rows().filter({ hasText: "Overdue" });
  await expect(marked).toHaveCount(2);
});
