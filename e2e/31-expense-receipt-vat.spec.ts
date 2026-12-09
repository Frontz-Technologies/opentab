import { expect, test, type Page } from "@playwright/test";
import { chooseSelectOption, registerTestUser } from "./helpers";

const extractedData = {
  vendorName: "Example Cloud LLC",
  vendorVat: null,
  date: null,
  totalAmount: "20.00",
  currency: "USD",
  description: "Software subscription",
  categoryId: null,
  lineItems: [
    {
      name: "Software subscription",
      quantity: "1",
      unitPrice: "20",
      taxRate: "0",
    },
  ],
};

const receipt = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=",
  "base64",
);

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page);
  await page.goto("/settings/organisation");
  await chooseSelectOption(
    page,
    page.getByRole("button", { name: "Country", exact: true }),
    "Greece",
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();
});

test.afterAll(async () => {
  await page.close();
});

test("keeps explicit zero VAT after receipt upload and lets the user edit it", async () => {
  await page.goto("/expenses/new");
  const rate = page.getByRole("textbox", { name: "Tax %", exact: true });
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await expect(rate).toHaveValue("24");
  await page.getByRole("button", { name: "Clear all", exact: true }).click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(rate).toHaveCount(0);

  await page.route("**/expenses/new", async (route) => {
    const request = route.request();
    if (
      request.method() !== "POST" ||
      !request.headers()["next-action"] ||
      !request.headers()["content-type"]?.startsWith("multipart/form-data")
    ) {
      await route.continue();
      return;
    }

    // Keep the real upload and its attachment metadata. Supply a predictable
    // extraction result in the action response without an AI provider in CI.
    const response = await route.fetch();
    const body = await response.text();
    expect(body, "receipt upload should return an empty extraction").toContain(
      '"extractedData":null',
    );
    expect(body).toContain(`"fileSize":${receipt.length}`);
    const headers = response.headers();
    delete headers["content-length"];
    delete headers["content-encoding"];
    await route.fulfill({
      response,
      headers,
      body: body.replace(
        '"extractedData":null',
        `"extractedData":${JSON.stringify(extractedData)}`,
      ),
    });
  });

  await page.locator('input[type="file"]').setInputFiles({
    name: "software-invoice.png",
    mimeType: "image/png",
    buffer: receipt,
  });

  const line = rate.locator("xpath=ancestor::div[contains(@class,'grid')][1]");
  const total = page
    .getByText("Total", { exact: true })
    .last()
    .locator("..")
    .filter({ hasText: /^Total\s*\$/ });
  await expect(rate).toHaveValue("0");
  await expect(line.getByText(/^\$0[.,]00$/)).toBeVisible();
  await expect(line.getByText(/^\$20[.,]00$/)).toBeVisible();
  await expect(total).toContainText(/\$20[.,]00/);
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  await apply.click();
  await expect(apply).toBeHidden();
  await expect(rate).toHaveValue("0");

  await rate.fill("13");
  await rate.blur();
  await expect(total).toContainText(/\$22[.,]60/);
});
