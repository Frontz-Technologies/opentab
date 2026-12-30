import { test, expect } from "./fixtures";
import { createContact, fillLineItem, pickClient } from "./helpers";
import { fillVat, savedSale } from "./sale-form";

test.describe("Quotes", () => {
  test("a quote is created, sent, accepted and converted to a draft invoice", async ({
    page,
    account,
    gotoReady,
  }) => {
    void account;
    await createContact(page, { company: "Quote Flow Client" });
    await gotoReady("/quotes/new");
    await pickClient(page, "Quote Flow Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: "Consulting", qty: "1", price: "100" });
    await fillVat(page, "24");
    await page.getByRole("button", { name: "Save draft" }).click();
    await savedSale(page, "quotes");

    // Each step asks through a native confirm().
    const act = async (button: string, status: string) => {
      page.once("dialog", (dialog) => dialog.accept());
      await page.getByRole("button", { name: button, exact: true }).click();
      await expect(page.getByText(status, { exact: true })).toBeVisible({
        timeout: 15000,
      });
    };
    await act("Send Quote", "Sent");
    await act("Accept", "Accepted");

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Convert to Invoice" }).click();
    await savedSale(page);
    await expect(
      page.getByRole("heading", { name: "Draft Invoice" }),
    ).toBeVisible();
    await expect(page.getByText(/124[.,]00/).first()).toBeVisible();
  });
});
