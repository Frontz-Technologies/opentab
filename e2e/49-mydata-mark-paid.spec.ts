import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { insertSale } from "./sale-document-rows";
import { countsRow, seedMydataStatus } from "./mydata-sync-rows";

// Marks seeded imported invoices as paid through the UI. The seeded key cannot
// be decrypted and nothing here starts a sync, so AADE is never reached.
// The settings layout renders the page twice (desktop and mobile, one hidden).
const shown = (l: Locator) => l.filter({ visible: true });

// Fills the date and waits for Preview to enable.
async function pickDate(page: Page, value: string) {
  await shown(page.getByLabel("Issued before")).fill(value);
  await expect(
    shown(page.getByRole("button", { name: "Preview" })),
  ).toBeEnabled();
}

// The dashboard card that carries `label`.
const card = (page: Page, label: string) =>
  page
    .locator("div.rounded-2xl")
    .filter({ has: page.getByText(label, { exact: true }) })
    .last();

test("preview, confirm and a repeat for imported invoices before a date", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedMydataStatus(account.email, {
    environment: "production",
    lastError: null,
    received: countsRow(),
    unmatchedDocuments: 0,
  });
  // The four seeded invoices are finished sales in the document tables: the
  // three imported ones are issued by another system, the last one by OpenTab.
  const seeded = [
    {
      number: "E2E-OLD-1",
      issueDate: "2026-01-10",
      total: "100.00",
      issuer: "external",
    },
    {
      number: "E2E-OLD-2",
      issueDate: "2026-02-10",
      total: "200.50",
      issuer: "external",
    },
    {
      number: "E2E-NEW",
      issueDate: "2026-06-10",
      total: "40.00",
      issuer: "external",
    },
    {
      number: "E2E-OWN",
      issueDate: "2026-01-20",
      total: "70.00",
      issuer: "opentab",
    },
  ] as const;
  for (const inv of seeded) {
    await insertSale(account.email, {
      kind: "invoice",
      number: inv.number,
      status: "issued",
      issuer: inv.issuer,
      contactName: "E2E imported client",
      issueDate: inv.issueDate,
      dueDate: inv.issueDate,
      totals: {
        net: inv.total,
        vat: "0.00",
        gross: inv.total,
        payable: inv.total,
      },
      lines: [
        {
          description: "E2E imported client",
          quantity: "1",
          unitPrice: inv.total,
          net: inv.total,
          // A zero rate is category Z, never S.
          vatCategory: "Z",
          vatRate: "0",
          vat: "0.00",
        },
      ],
    });
  }
  // Before: all four unpaid invoices are outstanding (100 + 200.50 + 40 + 70).
  await gotoReady("/dashboard");
  await expect(card(page, "Outstanding")).toContainText(/410[.,]50/);

  await gotoReady("/settings/integrations/mydata");
  await pickDate(page, "2026-03-01");
  // The panel accepts input now. A date in the future keeps Preview disabled.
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
  await gotoReady("/dashboard");
  await expect(card(page, "Outstanding")).toContainText(/110[.,]00/);
  await gotoReady("/invoices");
  for (const number of ["E2E-OLD-1", "E2E-OLD-2"]) {
    await expect(
      shown(page.locator("tr, a").filter({ hasText: number })).first(),
    ).toContainText("Paid");
  }
  await expect(
    shown(page.locator("tr, a").filter({ hasText: "E2E-NEW" })).first(),
  ).not.toContainText("Paid");

  // A second preview finds nothing left before that date.
  await gotoReady("/settings/integrations/mydata");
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
