import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady, reloadHydrated } from "./fixtures";
import { SEED_PERIOD, SEEDED, seedDocuments } from "./seed";

// The Inbox page: one list of open flags and unmatched source records, each
// with its actions. Rows come from e2e/seed.ts. Every seeded row
// is dated in May 2031, so the date filter keeps other specs' data out.

const period = `from=${SEED_PERIOD.from}&to=${SEED_PERIOD.to}`;
const inbox = `/inbox?${period}`;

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

/** The Inbox card that holds this document number. */
const card = (number: string) =>
  page.locator("li").filter({ hasText: number }).first();

test("/documents redirects to the Inbox and keeps the period", async () => {
  await goReady(page, `/documents?tab=todo&${period}`);
  await expect(page).toHaveURL(/\/inbox\?/);
  await expect(page).toHaveURL(new RegExp(`from=${SEED_PERIOD.from}`));
  await expect(page).toHaveURL(new RegExp(`to=${SEED_PERIOD.to}`));
  await expect(page.getByRole("heading", { name: /^Inbox/ })).toBeVisible();
});

test("a bare /documents also lands on the Inbox", async () => {
  await goReady(page, "/documents");
  await expect(page).toHaveURL(/\/inbox$/);
});

test("lists flags and unmatched records only, and the heading counts them", async () => {
  await goReady(page, inbox);
  // A booked expense with no flag is not Inbox material, even without a receipt.
  await expect(card(SEEDED.noVat)).toHaveCount(0);
  await expect(card(SEEDED.linked)).toHaveCount(0);
  await expect(card(SEEDED.mismatch)).toBeVisible();
  await expect(card(SEEDED.receivedRecord)).toBeVisible();
  const items = await page
    .getByTestId("inbox-list")
    .locator(":scope > li")
    .count();
  await expect(
    page.getByRole("heading", { name: `Inbox (${items})` }),
  ).toBeVisible();
});

test("expenses that need attention are a link, not part of the count", async () => {
  await goReady(page, inbox);
  const link = page.getByRole("link", { name: /expenses? need/ });
  await expect(link).toHaveAttribute("href", "/expenses?needs=any");
});

test("cancelling the use-source dialog changes nothing, at phone and desktop width", async () => {
  const original = page.viewportSize();
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    await goReady(page, inbox);
    const row = card(SEEDED.mismatch);
    await row.getByRole("button", { name: "Use myDATA values" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(/130[.,]00/);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow, `use-source dialog at ${width}px`).toBeLessThanOrEqual(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row.getByText("Source:")).toBeVisible();
    await expect(
      row.getByRole("button", { name: "Use myDATA values" }),
    ).toBeVisible();
  }
  if (original) await page.setViewportSize(original);
});

test("use the source values on an amount mismatch", async () => {
  await goReady(page, inbox);
  const row = card(SEEDED.mismatch);
  await expect(row.getByText("Yours:")).toBeVisible();
  await expect(row.getByText("Source:")).toBeVisible();
  await row.getByRole("button", { name: "Use myDATA values" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(/are replaced by the record's lines/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Use myDATA values" }).click();
  await expect(card(SEEDED.mismatch).getByText("Source:")).toHaveCount(0);
  await reloadHydrated(page);
  await expect(card(SEEDED.mismatch)).toHaveCount(0);
});

test("use-source writes the record's lines: 100, tax 0, and the dialog shows both totals", async () => {
  await goReady(page, inbox);
  await card(SEEDED.reconciled)
    .getByRole("button", { name: "Use myDATA values" })
    .click();
  const dialog = page.getByRole("dialog");
  // The typed expense is 124 with 24 VAT; the record is 100 with none.
  await expect(dialog).toContainText(/(?<!\d)124[.,]00/);
  await expect(dialog).toContainText(/(?<!\d)24[.,]00/);
  await expect(dialog).toContainText(/(?<!\d)100[.,]00/);
  await dialog.getByRole("button", { name: "Use myDATA values" }).click();
  await expect(card(SEEDED.reconciled)).toHaveCount(0);
  await goReady(page, "/expenses");
  const row = page
    .locator('[data-testid="expense-row"]:visible')
    .filter({ hasText: `Supplier ${SEEDED.reconciled}` });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/100[.,]00/);
  await row.click();
  const amount = (label: RegExp) =>
    page.getByText(label).last().locator("xpath=..");
  await expect(amount(/^Tax( Amount)?$/)).toContainText(/(?<!\d)0\.00/);
  await expect(amount(/^Subtotal$/)).toContainText("100.00");
});

test("use-source is hidden where the record's lines differ from its amount", async () => {
  await goReady(page, inbox);
  const row = card(SEEDED.deductions);
  await expect(row.getByRole("button", { name: "Keep mine" })).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Use myDATA values" }),
  ).toHaveCount(0);
});

test("a VAT-only mismatch shows the VAT line and fits a phone screen", async () => {
  const original = page.viewportSize();
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    await goReady(page, inbox);
    await expect(
      card(SEEDED.vatMismatch).getByText(
        /VAT: yours .*0[.,]00.*, source .*24[.,]00/,
      ),
    ).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow, `VAT mismatch card at ${width}px`).toBeLessThanOrEqual(0);
  }
  if (original) await page.setViewportSize(original);
});

test("a possible duplicate can be kept as its own expense", async () => {
  await goReady(page, inbox);
  const row = card(SEEDED.duplicate);
  await expect(
    row.getByRole("button", { name: "Use myDATA values" }),
  ).toHaveCount(0);
  await row.getByRole("button", { name: "Not a duplicate" }).click();
  // Wait for the refresh before reloading, or the reload cancels the action.
  await expect(row.getByText("Possible duplicate")).toHaveCount(0);
  await reloadHydrated(page);
  await expect(
    card(SEEDED.duplicate).getByText("Possible duplicate"),
  ).toHaveCount(0);
});

test("a cancelled-at-source flag can be marked as done after a confirm", async () => {
  await goReady(page, inbox);
  const row = card(SEEDED.cancelled);
  await expect(row.getByText("Cancelled at the source")).toBeVisible();
  await expect(row.getByRole("link", { name: SEEDED.cancelled })).toBeVisible();
  await row.getByRole("button", { name: "Mark as done" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Mark this as done?")).toBeVisible();
  await expect(dialog.getByText(/does not become an expense/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(card(SEEDED.cancelled)).toBeVisible();

  await row.getByRole("button", { name: "Mark as done" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Mark as done" })
    .click();
  await expect(card(SEEDED.cancelled)).toHaveCount(0);
});

test("the period hides records outside it, and a page past the end shows the last page", async () => {
  await goReady(page, "/inbox?from=2000-01-01&to=2000-01-31");
  await expect(card(SEEDED.receivedRecord)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^Inbox/ })).toBeVisible();

  await goReady(page, `${inbox}&page=99`);
  await expect(card(SEEDED.exoticRecord)).toBeVisible();
});

test("a received record becomes an expense once", async () => {
  await goReady(page, inbox);
  await card(SEEDED.receivedRecord)
    .getByRole("button", { name: "Create expense" })
    .click();
  await expect(card(SEEDED.receivedRecord)).toHaveCount(0);
  await reloadHydrated(page);
  await expect(card(SEEDED.receivedRecord)).toHaveCount(0);
});

test("a purchase the business recorded becomes an expense of its issuer", async () => {
  await goReady(page, inbox);
  await expect(
    card(SEEDED.purchaseRecord).getByText(SEEDED.purchaseSupplier),
  ).toBeVisible();
  await expect(
    card(SEEDED.purchaseRecord).getByText(SEEDED.purchaseBusiness),
  ).toHaveCount(0);
  await card(SEEDED.purchaseRecord)
    .getByRole("button", { name: "Create expense" })
    .click();
  await expect(card(SEEDED.purchaseRecord)).toHaveCount(0);
  await goReady(page, "/expenses");
  const rows = page.locator('[data-testid="expense-row"]:visible');
  await expect(rows.filter({ hasText: SEEDED.purchaseSupplier })).toHaveCount(
    1,
  );
  await expect(rows.filter({ hasText: SEEDED.purchaseBusiness })).toHaveCount(
    0,
  );
});

test("a record that needs review says why and can only be marked as done", async () => {
  await goReady(page, inbox);
  const row = card(SEEDED.reverseCharge);
  await expect(
    row.getByText(/charged VAT and no line shows your own calculation/),
  ).toBeVisible();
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

test("a partial reverse charge next to your expense is reviewed, never linked or booked", async () => {
  await goReady(page, inbox);
  const row = card(SEEDED.reverseChargeMatched);
  await expect(
    row.getByText(/is not the base of the cost lines/),
  ).toBeVisible();
  await expect(row.getByText(/Yours:/)).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Keep mine" })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Mark as done" })).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Use myDATA values" }),
  ).toHaveCount(0);
});

test("credit notes, issued and unconvertible records say why and can be ignored", async () => {
  await goReady(page, inbox);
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
  // A credit note shows its minus; the issued invoice-like record does not.
  await expect(row).toContainText(/-\s?€\s?20[.,]00/);
  await expect(card(SEEDED.issuedRecord)).not.toContainText(/-\s?€/);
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
  await goReady(page, inbox);
  await expect(page.getByRole("link", { name: /new invoice/i })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /submit|issue|send/i }),
  ).toHaveCount(0);
});

test("a several card lists each candidate on its own line, with dates in the locale", async () => {
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    await goReady(page, inbox);
    const several = card(`${SEEDED.several}-SRC`);
    await expect(several).toBeVisible();
    await expect(
      several.getByText("The same number is on several documents", {
        exact: false,
      }),
    ).toBeVisible();
    // One paragraph per candidate: the number, the day and the amount.
    const lines = several.locator("p").filter({ hasText: /^SEV-.* · .* - / });
    await expect(lines).toHaveCount(2);
    await expect(lines.first()).toContainText("May 10, 2031");
    await expect(lines.first()).toContainText("Date: yours May 10, 2031");
    await expect(several).not.toContainText(/\d{4}-\d{2}-\d{2}/);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow, `several card at ${width}px`).toBeLessThanOrEqual(0);
  }
});

test("a long number and a 255-character name fit phone and desktop screens", async () => {
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    await goReady(page, inbox);
    await expect(page.getByRole("heading", { name: /^Inbox/ })).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow, `inbox at ${width}px`).toBeLessThanOrEqual(0);
  }
});
