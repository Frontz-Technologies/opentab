import { expect, test } from "./fixtures";
import { seedInvoiceWithSubmission } from "./mydata-qr-rows";

// Dummy link and MARK, written straight to the database: nothing here submits
// anything or reaches AADE.
const QR_URL = "https://example.test/qr?mark=400000000000001";
const CONFIRMED = 3;
const FAILED = 4;

for (const viewport of [
  { name: "wide", width: 1280, height: 900 },
  { name: "phone", width: 375, height: 812 },
]) {
  test(`invoice page shows the myDATA QR next to the MARK (${viewport.name})`, async ({
    page,
    account,
    gotoReady,
  }) => {
    const id = await seedInvoiceWithSubmission(account.email, {
      number: "E2E-QR-1",
      status: CONFIRMED,
      qrUrl: QR_URL,
    });
    await page.setViewportSize(viewport);
    await gotoReady(`/invoices/${id}`);
    await expect(page.getByText("400000000000001")).toBeVisible();
    const qr = page.getByAltText("myDATA QR code");
    await expect(qr).toBeVisible();
    await expect(qr).toHaveAttribute("src", /^data:image\/png/);
    await expect(page.locator("a").filter({ has: qr })).toHaveCount(0);
    // White tile behind the code (scans in the dark theme) and no sideways scroll.
    await expect(qr.locator("..")).toHaveCSS(
      "background-color",
      "rgb(255, 255, 255)",
    );
    const overflows = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    expect(overflows).toBe(false);
  });
}

test("invoice page shows no QR without a link or when not confirmed", async ({
  page,
  account,
  gotoReady,
}) => {
  const noLink = await seedInvoiceWithSubmission(account.email, {
    number: "E2E-QR-2",
    status: CONFIRMED,
    qrUrl: null,
  });
  await gotoReady(`/invoices/${noLink}`);
  await expect(page.getByText("400000000000001")).toBeVisible();
  await expect(page.getByAltText("myDATA QR code")).toHaveCount(0);

  const failed = await seedInvoiceWithSubmission(account.email, {
    number: "E2E-QR-3",
    status: FAILED,
    qrUrl: QR_URL,
  });
  await gotoReady(`/invoices/${failed}`);
  await expect(page.getByText("400000000000001")).toBeVisible();
  await expect(page.getByAltText("myDATA QR code")).toHaveCount(0);
});
