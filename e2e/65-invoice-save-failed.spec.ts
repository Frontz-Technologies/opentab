import { expect, test, goReady } from "./fixtures";
import { createContact, fillLineItem, pickClient } from "./helpers";

// A line total of 10^12 passes the form and the database refuses it. The
// user keeps the filled form, sees a message, and nothing is saved.
test("a refused save keeps the form and shows a message", async ({
  page,
  account,
}) => {
  void account;
  await createContact(page, { company: "Refused Save Client" });
  await goReady(page, "/invoices/new");
  await pickClient(page, "Refused Save Client");
  await page.getByRole("button", { name: "Add item" }).click();
  await fillLineItem(page, {
    name: "Refused work",
    qty: "1000000",
    price: "1000000",
  });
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
