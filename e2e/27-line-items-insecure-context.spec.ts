import { test, expect, signUp, goReady } from "./fixtures";

// Browsers only expose crypto.randomUUID in secure contexts (HTTPS or
// localhost). A LAN install on plain HTTP, e.g. http://nas.lan:3000, has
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

  await signUp(page);

  await goReady(page, "/invoices/new");
  expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe("undefined");
  const addItem = page.getByRole("button", { name: "Add item" });
  const itemNames = page.getByPlaceholder("Item", { exact: true });

  await addItem.click();
  await expect(itemNames).toHaveCount(1);
  await addItem.click();
  await expect(itemNames).toHaveCount(2);

  expect(pageErrors).toEqual([]);
});
