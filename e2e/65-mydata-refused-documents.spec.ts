import { expect, test } from "./fixtures";
import { seedRefusedDocuments } from "./refused-documents-rows";

// A document refused before sending is already sent and numbered, so the
// message must say how to recover. The rows are seeded as a refused send
// leaves them; nothing here sends anything or reaches a tax system.
const RATE_REFUSAL = "vat:rate_not_supported";
const TOTALS_REFUSAL = "amounts:lines_mismatch";

test("a refused credit note shows why, and the message goes once it is cancelled", async ({
  page,
  account,
  gotoReady,
}, testInfo) => {
  const { creditNoteId } = await seedRefusedDocuments(account.email, {
    creditNote: RATE_REFUSAL,
    invoice: RATE_REFUSAL,
  });
  await gotoReady(`/credit-notes/${creditNoteId}`);

  const alert = page.getByRole("alert").filter({ hasText: /\S/ });
  await expect(alert).toContainText(
    "The tax authority has not confirmed this credit note.",
  );
  await expect(alert).toContainText(
    "cancel it and create a new one with the right VAT rates",
  );
  await testInfo.attach("refused-credit-note", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test("an invoice refused for two reasons shows both in words", async ({
  page,
  account,
  gotoReady,
}) => {
  const { invoiceId } = await seedRefusedDocuments(account.email, {
    creditNote: RATE_REFUSAL,
    invoice: `${RATE_REFUSAL}; ${TOTALS_REFUSAL}`,
  });
  await gotoReady(`/invoices/${invoiceId}`);

  const alert = page.getByRole("alert").filter({ hasText: /\S/ });
  await expect(alert).toContainText("a VAT rate that the tax authority has no");
  await expect(alert).toContainText("do not add up to its totals");
  await expect(alert).not.toContainText("vat:rate_not_supported");
});

test("a cancelled refused invoice shows no error and no retry", async ({
  page,
  account,
  gotoReady,
}) => {
  const { invoiceId } = await seedRefusedDocuments(account.email, {
    creditNote: RATE_REFUSAL,
    invoice: RATE_REFUSAL,
  });
  await gotoReady(`/invoices/${invoiceId}`);
  const alert = page.getByRole("alert").filter({ hasText: /\S/ });
  await expect(alert).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry myDATA" }),
  ).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel Invoice" }).click();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry myDATA" })).toHaveCount(
    0,
  );
});

test("a cancelled invoice whose send got no clear answer keeps a warning", async ({
  page,
  account,
  gotoReady,
}) => {
  const { invoiceId } = await seedRefusedDocuments(
    account.email,
    { creditNote: RATE_REFUSAL, invoice: "transport:timeout" },
    true,
  );
  await gotoReady(`/invoices/${invoiceId}`);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel Invoice" }).click();
  await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toContainText(
    "the tax authority may have it",
  );
  await expect(page.getByRole("button", { name: "Retry myDATA" })).toHaveCount(
    0,
  );
});
