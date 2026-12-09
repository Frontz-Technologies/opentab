import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { registerTestUser, TEST_USER } from "./helpers";
import {
  countsRow,
  seedMydataStatus,
  seedSentInvoices,
} from "./mydata-sync-rows";

// Marks seeded imported invoices as paid through the UI. The seeded key cannot
// be decrypted and nothing here starts a sync, so AADE is never reached.
// A fresh user per attempt: a retry must not meet the invoices or batch of the
// first attempt.
const newUser = () => ({
  ...TEST_USER,
  name: "E2E Mark Paid",
  email: `e2e-mark-paid-${process.env.OPENTAB_E2E_RUN_ID ?? "local"}-${randomUUID().slice(0, 8)}@opentab.dev`,
});

// The settings layout renders the page twice (desktop and mobile, one hidden).
const shown = (l: Locator) => l.filter({ visible: true });

// Fills the date and waits for Preview to enable: a fill before the page has
// hydrated is lost, so it is repeated.
async function pickDate(page: Page, value: string) {
  const date = shown(page.getByLabel("Issued before"));
  await expect(async () => {
    await date.fill(value);
    await expect(
      shown(page.getByRole("button", { name: "Preview" })),
    ).toBeEnabled({ timeout: 1000 });
  }).toPass();
}

// The dashboard card that carries `label`.
const card = (page: Page, label: string) =>
  page
    .locator("div.rounded-2xl")
    .filter({ has: page.getByText(label, { exact: true }) })
    .last();

let page: Page;
let USER: ReturnType<typeof newUser>;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  USER = newUser();
  await registerTestUser(page, USER);
  await seedMydataStatus(USER.email, {
    environment: "production",
    lastError: null,
    received: countsRow(),
    unmatchedDocuments: 0,
  });
  await seedSentInvoices(USER.email, [
    {
      number: "E2E-OLD-1",
      issueDate: "2026-01-10",
      total: "100.00",
      origin: "external",
    },
    {
      number: "E2E-OLD-2",
      issueDate: "2026-02-10",
      total: "200.50",
      origin: "external",
    },
    {
      number: "E2E-NEW",
      issueDate: "2026-06-10",
      total: "40.00",
      origin: "external",
    },
    {
      number: "E2E-OWN",
      issueDate: "2026-01-20",
      total: "70.00",
      origin: "opentab",
    },
  ]);
});

test.afterAll(async () => {
  await page.close();
});

test("preview, confirm and a repeat for imported invoices before a date", async () => {
  // Before: all four unpaid invoices are outstanding (100 + 200.50 + 40 + 70).
  await page.goto("/dashboard");
  await expect(card(page, "Outstanding")).toContainText(/410[.,]50/);

  await page.goto("/settings/integrations/mydata");
  const date = shown(page.getByLabel("Issued before"));
  await date.fill("2999-01-01");
  await expect(
    shown(page.getByRole("button", { name: "Preview" })),
  ).toBeDisabled();

  await pickDate(page, "2026-03-01");
  await shown(page.getByRole("button", { name: "Preview" })).click();
  const preview = shown(page.getByTestId("mark-paid-preview"));
  await expect(preview).toContainText("2 invoices");
  await expect(preview).toContainText("300.50");
  await expect(preview).toContainText("Issued between");

  await preview
    .getByRole("button", { name: "Mark 2 invoices as paid" })
    .click();
  const dialog = shown(page.getByRole("dialog"));
  await expect(dialog).toContainText("2 imported invoices");
  await expect(dialog).toContainText("300.50");
  await dialog.getByRole("button", { name: "Mark as paid" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(preview).toHaveCount(0);

  // The batch is in the history, with its invoices.
  const history = shown(page.getByTestId("bulk-history"));
  await expect(history).toContainText("2 invoices issued before");
  await history.getByRole("button", { name: "Show invoices" }).click();
  await expect(history).toContainText("E2E-OLD-1");
  await expect(history).toContainText("E2E-OLD-2");
  await expect(history).not.toContainText("E2E-NEW");

  // The dashboard Outstanding falls by the previewed 300.50, and the list shows
  // the two as paid and the others as they were.
  await page.goto("/dashboard");
  await expect(card(page, "Outstanding")).toContainText(/110[.,]00/);
  await page.goto("/invoices");
  for (const number of ["E2E-OLD-1", "E2E-OLD-2"]) {
    await expect(
      shown(page.locator("tr, a").filter({ hasText: number })).first(),
    ).toContainText("Paid");
  }
  await expect(
    shown(page.locator("tr, a").filter({ hasText: "E2E-NEW" })).first(),
  ).not.toContainText("Paid");

  // A second preview finds nothing left before that date.
  await page.goto("/settings/integrations/mydata");
  await pickDate(page, "2026-03-01");
  await shown(page.getByRole("button", { name: "Preview" })).click();
  await expect(shown(page.getByText("Nothing to change"))).toBeVisible();

  // The invoice made in OpenTab and the later one stay unpaid.
  await pickDate(page, "2026-07-01");
  await shown(page.getByRole("button", { name: "Preview" })).click();
  await expect(shown(page.getByTestId("mark-paid-preview"))).toContainText(
    "1 invoice",
  );
});
