import { expect, test, goReady } from "./fixtures";
import { createContact, fillLineItem, pickClient } from "./helpers";
import { fillVat, savedSale } from "./sale-form";
import { setTestUserRole } from "./seed";

// A role that lost the permission after the page was opened: the action
// refuses, the screen says so with the shared message, and nothing is deleted.
test("an accountant who deletes an invoice sees the permission message and the invoice stays", async ({
  page,
  account,
}) => {
  await createContact(page, { company: "Refusal Client" });
  await goReady(page, "/invoices/new");
  await pickClient(page, "Refusal Client");
  await page.getByRole("button", { name: "Add item" }).click();
  await fillLineItem(page, { name: "Refusal work", qty: "1", price: "50" });
  // A fresh account has no country: the 0% default would need its reason.
  await fillVat(page, "24");
  await page.getByRole("button", { name: /Save|Draft/i }).click();
  // The app opens the saved invoice, not the list.
  await savedSale(page);
  const detailUrl = page.url();
  await expect(page.getByRole("button", { name: /Delete/i })).toBeVisible();

  await setTestUserRole("accountant", account.email);
  try {
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: /Delete/i }).click();
    await expect(
      page.getByText("You don't have permission to do this."),
    ).toBeVisible();
    await expect(page).toHaveURL(detailUrl);
  } finally {
    await setTestUserRole("owner", account.email);
  }

  await goReady(page, "/invoices");
  await expect(page.getByText("Refusal Client").first()).toBeVisible();
});
