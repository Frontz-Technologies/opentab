import { expect, test, goReady } from "./fixtures";
import { createContact, fillLineItem, pickClient } from "./helpers";

// A VAT rate of 1000 passes the form and is refused by the database. The user
// keeps the filled form, sees a message, and no invoice or line is saved.
test("a refused save keeps the form and shows a message", async ({
  page,
  account,
}) => {
  void account;
  await createContact(page, { company: "Refused Save Client" });
  await goReady(page, "/invoices/new");
  await pickClient(page, "Refused Save Client");
  await page.getByRole("button", { name: "Add item" }).click();
  await fillLineItem(page, { name: "Refused work", qty: "1", price: "10" });
  await page.getByLabel("Tax %").last().fill("1000");
  await page.getByRole("button", { name: "Save draft" }).click();

  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Nothing was saved. Check the form and try again." }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/invoices\/new/);
  await expect(page.getByPlaceholder("Item").last()).toHaveValue(
    "Refused work",
  );

  await goReady(page, "/invoices");
  await expect(page.getByText("Refused Save Client")).toHaveCount(0);
});
