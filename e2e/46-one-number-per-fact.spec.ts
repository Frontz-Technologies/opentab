import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady, reloadHydrated } from "./fixtures";
import { createContact, fillLineItem, pickClient } from "./helpers";
import { fillVat, savedSale } from "./sale-form";
import { insertSale } from "./sale-document-rows";

const CLIENT = "Single Number Client";

let page: Page;

/** The date `daysAgo` days back, as YYYY-MM-DD in the local zone. */
function daysAgo(daysAgo: number): string {
  const day = new Date();
  day.setDate(day.getDate() - daysAgo);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

// Prices are net; at 24% VAT the gross is 100 -> 124.00, 250 -> 310.00,
// 40 -> 49.60 (40 x 0.24 = 9.60).
async function publishInvoice(price: string) {
  await goReady(page, "/invoices/new");
  await pickClient(page, CLIENT);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Consulting", qty: "1", price });
  // A fresh account has no country, so the line defaults to 0% VAT, which cannot be published.
  await fillVat(page, "24");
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
  const account = await signUp(page);
  await createContact(page, { company: CLIENT });
  // Two invoices past their due date are seeded directly: the form refuses
  // a due date before the issue date, so they cannot be typed with today's
  // issue date. One has no due date and stays typed through the form.
  const overdue = (
    number: string,
    net: string,
    vat: string,
    gross: string,
    dueDaysAgo: number,
  ) =>
    insertSale(account.email, {
      kind: "invoice",
      number,
      status: "issued",
      issuer: "opentab",
      contactName: CLIENT,
      issueDate: daysAgo(60),
      dueDate: daysAgo(dueDaysAgo),
      totals: { net, vat, gross, payable: gross },
      lines: [
        {
          description: "Consulting",
          quantity: "1",
          unitPrice: net,
          net,
          vatCategory: "S",
          vatRate: "24.00",
          vat,
        },
      ],
    });
  await overdue("INV-OD-1", "100.00", "24.00", "124.00", 45);
  await overdue("INV-OD-2", "250.00", "60.00", "310.00", 20);
  await publishInvoice("40");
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
  // Paid 0 and Draft 0: no invoice of this client is paid or draft. Open 1:
  // the open view (lib/books/search.ts) excludes overdue rows, leaving only
  // the published, not-overdue invoice.
  const counts: [string, number][] = [
    ["Paid", 0],
    ["Draft", 0],
    ["Open", 1],
  ];
  for (const [name, count] of counts) {
    await goReady(page, "/invoices?filter=overdue");
    await expect(rows()).toHaveCount(2, { timeout: 15000 });

    await chip(name).click();
    await page.waitForURL(`**/invoices?status=${name.toLowerCase()}`);
    await expect(chip(name)).toHaveAttribute("aria-pressed", "true");
    await expect(chip("All")).toHaveAttribute("aria-pressed", "false");
    await expect(rows()).toHaveCount(count);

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
