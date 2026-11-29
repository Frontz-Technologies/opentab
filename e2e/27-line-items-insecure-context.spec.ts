import { test, expect } from "@playwright/test";
import { registerTestUser, loginTestUser } from "./helpers";

// Browsers only expose crypto.randomUUID in secure contexts (HTTPS or
// localhost). A LAN install on plain HTTP, e.g. http://homelab:3456, has
// none, and the line items builder used to throw "crypto.randomUUID is not
// a function" on Add item. Remove it before any page script runs so the
// localhost e2e server behaves like that LAN host.
test("line items can be added when crypto.randomUUID is missing", async ({
  page,
}) => {
  await page.addInitScript(() => {
    delete (Crypto.prototype as { randomUUID?: unknown }).randomUUID;
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  try {
    await registerTestUser(page);
  } catch {
    await loginTestUser(page);
  }
  expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe("undefined");

  await page.goto("/invoices/new");
  const addItem = page.getByRole("button", { name: "Add item" });
  const itemNames = page.getByPlaceholder("Item", { exact: true });

  await addItem.click();
  await expect(itemNames).toHaveCount(1);
  await addItem.click();
  await expect(itemNames).toHaveCount(2);

  expect(pageErrors).toEqual([]);
});
