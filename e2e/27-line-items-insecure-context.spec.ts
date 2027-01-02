import { test, expect, signUp, goReady } from "./fixtures";

// Plain-HTTP LAN hosts have no crypto.randomUUID (secure contexts only): remove it, so the
// localhost server behaves like one.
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
