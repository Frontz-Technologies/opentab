import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady, reloadHydrated } from "./fixtures";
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
  const account = await signUp(page);
  await seedDocuments(account.email);
});

test.afterAll(async () => {
  await page.close();
});

/** The visible rows of the All tab (cards on a phone, table rows on desktop) with this text. */
const listed = (text: string) =>
  page.locator("li:visible, tbody tr:visible").filter({ hasText: text });

/** The to-do card that holds this document number. */
const card = (number: string) =>
  page.locator("li").filter({ hasText: number }).first();

/** The to-do card for this number inside one group (a number can sit in several). */
const cardIn = (group: string, number: string) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: group }) })
    .locator("li")
    .filter({ hasText: number });

test("lists documents once each with their badges", async () => {
  await goReady(page, all);
  await expect(listed(SEEDED.linked)).toHaveCount(1);
  await expect(listed(SEEDED.linked).getByText("myDATA")).toBeVisible();
  await expect(listed(SEEDED.noVat)).toHaveCount(1);
  await expect(listed(SEEDED.noVat).getByText("Upload")).toBeVisible();
});

test("the direction filter narrows the list", async () => {
  await goReady(page, `/documents?tab=all&direction=issued&${period}`);
  await expect(listed(SEEDED.issuedRecord)).toHaveCount(1);
  await expect(listed(SEEDED.noVat)).toHaveCount(0);
  await goReady(page, `/documents?tab=all&direction=received&${period}`);
  await expect(listed(SEEDED.issuedRecord)).toHaveCount(0);
  await expect(listed(SEEDED.noVat)).toHaveCount(1);
});

test("an invalid query falls back to defaults", async () => {
  const response = await goReady(
    page,
    "/documents?tab=bogus&direction=sideways&from=nope&page=-4",
  );
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
});

test("use the source values on an amount mismatch", async () => {
  await goReady(page, todo);
  const row = card(SEEDED.mismatch);
  await expect(row.getByText("Yours:")).toBeVisible();
  await expect(row.getByText("Source:")).toBeVisible();
  await row.getByRole("button", { name: "Use myDATA values" }).click();
  await expect(card(SEEDED.mismatch).getByText("Source:")).toHaveCount(0);
  await reloadHydrated(page);
  await expect(
    cardIn("Amount differs from the source", SEEDED.mismatch),
  ).toHaveCount(0);
});

test("a possible duplicate can be kept as its own expense", async () => {
  await goReady(page, todo);
  const row = card(SEEDED.duplicate);
  await expect(
    row.getByRole("button", { name: "Use myDATA values" }),
  ).toHaveCount(0);
  await row.getByRole("button", { name: "Not a duplicate" }).click();
  await expect(
    page.getByRole("heading", { name: "Possible duplicate" }),
  ).toHaveCount(0);
  await goReady(page, all);
  await expect(listed(SEEDED.duplicateSource)).toHaveCount(1);
});

test("a cancelled-at-source flag can be marked as done after a confirm", async () => {
  await goReady(page, todo);
  const heading = page.getByRole("heading", {
    name: "Cancelled at the source",
  });
  await expect(heading).toBeVisible();
  const row = card(SEEDED.cancelled);
  await expect(row.getByRole("link", { name: SEEDED.cancelled })).toBeVisible();
  await row.getByRole("button", { name: "Mark as done" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Mark this as done?")).toBeVisible();
  await expect(dialog.getByText(/does not become an expense/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(heading).toBeVisible();

  await row.getByRole("button", { name: "Mark as done" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Mark as done" })
    .click();
  await expect(heading).toHaveCount(0);
});

test("a filter that matches nothing says so, and a page past the end shows the last page", async () => {
  await goReady(page, "/documents?tab=all&from=2000-01-01&to=2000-01-31");
  await expect(page.getByText("Nothing matches these filters.")).toBeVisible();
  await expect(page.getByText("No documents yet.")).toHaveCount(0);

  await goReady(page, `${all}&page=99`);
  await expect(listed(SEEDED.linked)).toHaveCount(1);
  await expect(page.getByText("No documents yet.")).toHaveCount(0);
});

test("mark as no VAT removes the row for good", async () => {
  await goReady(page, todo);
  await cardIn("Missing VAT", SEEDED.noVat)
    .getByRole("button", { name: "Mark as no VAT" })
    .click();
  await expect(cardIn("Missing VAT", SEEDED.noVat)).toHaveCount(0);
  await reloadHydrated(page);
  await expect(cardIn("Missing VAT", SEEDED.noVat)).toHaveCount(0);
});

test("a received record becomes an expense once", async () => {
  await goReady(page, todo);
  await cardIn("Unprocessed source record", SEEDED.receivedRecord)
    .getByRole("button", { name: "Create expense" })
    .click();
  await expect(
    cardIn("Unprocessed source record", SEEDED.receivedRecord),
  ).toHaveCount(0);
  await goReady(page, all);
  await expect(listed(SEEDED.receivedRecord)).toHaveCount(1);
});

test("a purchase the business recorded becomes an expense of its issuer", async () => {
  await goReady(page, todo);
  const group = "Unprocessed source record";
  await expect(
    cardIn(group, SEEDED.purchaseRecord).getByText(SEEDED.purchaseSupplier),
  ).toBeVisible();
  await expect(
    cardIn(group, SEEDED.purchaseRecord).getByText(SEEDED.purchaseBusiness),
  ).toHaveCount(0);
  await cardIn(group, SEEDED.purchaseRecord)
    .getByRole("button", { name: "Create expense" })
    .click();
  await expect(cardIn(group, SEEDED.purchaseRecord)).toHaveCount(0);
  await goReady(page, all);
  const row = listed(SEEDED.purchaseRecord);
  await expect(row).toHaveCount(1);
  await expect(row.getByText(SEEDED.purchaseSupplier)).toBeVisible();
  await expect(row.getByText(SEEDED.purchaseBusiness)).toHaveCount(0);
});

test("a flag with no expense says why and can only be marked as done", async () => {
  await goReady(page, todo);
  const row = card(SEEDED.reverseCharge);
  await expect(row.getByText(/No expense was made/)).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Use myDATA values" }),
  ).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Keep mine" })).toHaveCount(0);
  await row.getByRole("button", { name: "Mark as done" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/is ignored/)).toBeVisible();
  await dialog.getByRole("button", { name: "Mark as done" }).click();
  await expect(card(SEEDED.reverseCharge)).toHaveCount(0);
});

test("use-source is not offered where the server would refuse it", async () => {
  await goReady(page, todo);
  const row = card(SEEDED.reverseChargeMatched);
  await expect(
    row.getByText(/reverse-charge document is not booked/),
  ).toBeVisible();
  await expect(row.getByText(/No expense was made/)).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Keep mine" })).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Use myDATA values" }),
  ).toHaveCount(0);
});

test("credit notes, issued and unconvertible records say why and can be ignored", async () => {
  await goReady(page, todo);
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
    await goReady(page, url);
    await expect(page.getByRole("link", { name: /new invoice/i })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: /submit|issue|send/i }),
    ).toHaveCount(0);
  }
});

test("a long number and a 255-character name fit phone and desktop screens", async () => {
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    for (const url of [all, todo]) {
      await goReady(page, url);
      await expect(
        page.getByRole("heading", { name: "Documents" }),
      ).toBeVisible();
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow, `${url} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});
