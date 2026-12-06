import { expect, test, type Page } from "@playwright/test";
import { registerTestUser } from "./helpers";
import { SEED_PERIOD, SEEDED, seedDocuments } from "./seed";

// The documents page: one list with "found in" badges, and a To do tab where
// each exception has its actions. Rows come from e2e/seed.ts. Every seeded row
// is dated in May 2031, so the date filter keeps other specs' data out.

const period = `from=${SEED_PERIOD.from}&to=${SEED_PERIOD.to}`;
const all = `/documents?tab=all&${period}`;
const todo = `/documents?tab=todo&${period}`;

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page);
  await seedDocuments();
});

test.afterAll(async () => {
  await page.close();
});

/** The to-do card that holds this document number. */
const card = (number: string) =>
  page.locator("li").filter({ hasText: number }).first();

test("lists documents once each with their badges", async () => {
  await page.goto(all);
  const rows = page.locator("li:visible, tbody tr:visible");
  await expect(rows.filter({ hasText: SEEDED.linked })).toHaveCount(1);
  await expect(
    rows.filter({ hasText: SEEDED.linked }).getByText("myDATA"),
  ).toBeVisible();
  await expect(rows.filter({ hasText: SEEDED.noVat })).toHaveCount(1);
  await expect(
    rows.filter({ hasText: SEEDED.noVat }).getByText("Upload"),
  ).toBeVisible();
});

test("the direction filter narrows the list", async () => {
  await page.goto(`/documents?tab=all&direction=issued&${period}`);
  await expect(page.getByText(SEEDED.issuedRecord).first()).toBeVisible();
  await expect(page.getByText(SEEDED.noVat)).toHaveCount(0);
  await page.goto(`/documents?tab=all&direction=received&${period}`);
  await expect(page.getByText(SEEDED.issuedRecord)).toHaveCount(0);
  await expect(page.getByText(SEEDED.noVat).first()).toBeVisible();
});

test("an invalid query falls back to defaults", async () => {
  const response = await page.goto(
    "/documents?tab=bogus&direction=sideways&from=nope&page=-4",
  );
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
});

test("use the source values on an amount mismatch", async () => {
  await page.goto(todo);
  const row = card(SEEDED.mismatch);
  await expect(row.getByText("Yours:")).toBeVisible();
  await expect(row.getByText("Source:")).toBeVisible();
  await row.getByRole("button", { name: "Use myDATA values" }).click();
  await expect(card(SEEDED.mismatch).getByText("Source:")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Amount differs from the source")).toHaveCount(0);
});

test("a possible duplicate can be kept as its own expense", async () => {
  await page.goto(todo);
  const row = card(SEEDED.duplicate);
  await expect(
    row.getByRole("button", { name: "Use myDATA values" }),
  ).toHaveCount(0);
  await row.getByRole("button", { name: "Not a duplicate" }).click();
  await expect(
    page.getByRole("heading", { name: "Possible duplicate" }),
  ).toHaveCount(0);
  await page.goto(all);
  await expect(
    page.locator("li:visible, tbody tr:visible").filter({
      hasText: SEEDED.duplicateSource,
    }),
  ).toHaveCount(1);
});

test("mark as no VAT removes the row for good", async () => {
  await page.goto(todo);
  await card(SEEDED.noVat)
    .getByRole("button", { name: "Mark as no VAT" })
    .click();
  await expect(card(SEEDED.noVat)).toHaveCount(0);
  await page.reload();
  await expect(card(SEEDED.noVat)).toHaveCount(0);
});

test("a received record becomes an expense once", async () => {
  await page.goto(todo);
  await card(SEEDED.receivedRecord)
    .getByRole("button", { name: "Create expense" })
    .click();
  await expect(card(SEEDED.receivedRecord)).toHaveCount(0);
  await page.goto(all);
  await expect(
    page.locator("li:visible, tbody tr:visible").filter({
      hasText: SEEDED.receivedRecord,
    }),
  ).toHaveCount(1);
});

test("credit notes, issued and unconvertible records say why and can be ignored", async () => {
  await page.goto(todo);
  for (const number of [
    SEEDED.creditNote,
    SEEDED.issuedRecord,
    SEEDED.exoticRecord,
  ]) {
    await expect(
      card(number).getByRole("button", { name: "Create expense" }),
    ).toHaveCount(0);
    await expect(card(number).getByText(/cannot|not turned/)).toBeVisible();
  }

  const row = card(SEEDED.creditNote);
  await row.getByRole("button", { name: "Ignore" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Ignore this record?")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(card(SEEDED.creditNote)).toHaveCount(1);

  await row.getByRole("button", { name: "Ignore" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Ignore", exact: true })
    .click();
  await expect(card(SEEDED.creditNote)).toHaveCount(0);

  await card(SEEDED.issuedRecord)
    .getByRole("button", { name: "Ignore" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Ignore", exact: true })
    .click();
  await expect(card(SEEDED.issuedRecord)).toHaveCount(0);
});

test("offers no way to issue or submit an invoice", async () => {
  for (const url of [all, todo]) {
    await page.goto(url);
    await expect(page.getByRole("link", { name: /new invoice/i })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: /submit|issue|send/i }),
    ).toHaveCount(0);
  }
});

test("fits a phone screen without sideways scrolling", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  for (const url of [all, todo]) {
    await page.goto(url);
    await expect(
      page.getByRole("heading", { name: "Documents" }),
    ).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  }
});
