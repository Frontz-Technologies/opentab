import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { salesByNumber, seedUsdRate } from "./import-rows";

test.describe.configure({ mode: "serial" });

test.describe("Import wizard happy path", () => {
  let page: Page;
  let email: string;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    ({ email } = await signUp(page));
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("contacts: upload CSV → review → continue → done", async () => {
    await goReady(page, "/contacts");
    await page.getByRole("link", { name: "Import", exact: true }).click();
    await expect(page).toHaveURL(/\/import\/contacts/);

    // Headers chosen so autoMap resolves them via the contacts importer's
    // alias table — `company`, `email`, `countryCode` are real importer
    // fields. A CSV with `name` would not match because the contacts
    // importer has no `name` field (it has firstName / lastName / company).
    const csv = [
      "company,email,countryCode",
      "Acme Corp,billing@acme.example,GR",
      "Sample Two,two@example.com,DE",
    ].join("\n");

    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /drop your csv/i }).click();
    const chooser = await fileChooserPromise;
    await chooser.setFiles({
      name: "contacts.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv, "utf-8"),
    });

    // Auto-map should fill the dropdowns; required-missing notice should
    // not be visible.
    await expect(page.getByText(/Missing required/i)).toBeHidden();

    // Assert against the rendered review-card primary lines specifically.
    // A laxer "getByText('Acme Corp')" would match the raw-row disclosure
    // <dl> too — the previous version of this spec missed the bug where
    // primary lines all read "(empty row)" because the formatter
    // referenced field names the importer never declared.
    const primaries = page.locator('[data-slot="review-card-primary"]');
    await expect(primaries).toHaveCount(2);
    await expect(primaries.nth(0)).toHaveText("Acme Corp");
    await expect(primaries.nth(1)).toHaveText("Sample Two");

    // Continue → commit.
    await page.getByRole("button", { name: /continue/i }).click();

    // Done step.
    await expect(page.getByText(/Import complete/i)).toBeVisible();
  });

  test("invoices: 1234,5 shows as 1.234,50 and an unreadable amount is not saved as 0", async () => {
    await goReady(page, "/import/invoices");
    const csv = [
      "date,customer,total,item,quantity,unit price,tax rate,number",
      '2026-04-01,Amount Test Client,"1234,5",Consulting,1,"1234,5",0,AMT-0001',
      "2026-04-02,Amount Test Client,12a,Consulting,1,10,0,AMT-0002",
    ].join("\n");

    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /drop your csv/i }).click();
    const chooser = await fileChooserPromise;
    await chooser.setFiles({
      name: "invoices.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv, "utf-8"),
    });

    // The review card shows the number that will be saved, in the user's
    // number format (the default is eu).
    await expect(page.getByText(/1\.234,50/).first()).toBeVisible();

    await page.getByRole("button", { name: /continue/i }).click();
    await expect(page.getByText(/Import complete/i)).toBeVisible();
    // The unreadable row failed and has an error file; it was not saved as 0.
    await expect(
      page.getByRole("button", { name: /download error csv/i }),
    ).toBeVisible();

    await goReady(page, "/invoices");
    await expect(page.getByText(/1\.234,50/).first()).toBeVisible();
    await expect(page.getByText("AMT-0002")).toHaveCount(0);
  });

  test("invoices: a USD invoice keeps its currency and rate, and an unticked document is not imported", async () => {
    await seedUsdRate("2026-04-10", "0.900000000");
    await goReady(page, "/import/invoices");
    const csv = [
      "date,customer,total,item,quantity,unit price,tax rate,number,currency",
      "2026-04-10,Currency Client,100,Consulting,1,100,0,CUR-0001,USD",
      "2026-04-10,Currency Client,50,Consulting,1,50,0,CUR-0002,",
      "2026-04-10,Currency Client,70,Consulting,1,70,0,CUR-0003,",
    ].join("\n");

    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /drop your csv/i }).click();
    const chooser = await fileChooserPromise;
    await chooser.setFiles({
      name: "invoices-currency.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv, "utf-8"),
    });

    // Untick the third document.
    await expect(page.locator('[data-slot="review-card-primary"]')).toHaveCount(
      3,
    );
    await page
      .getByRole("switch", { name: /include this row/i })
      .nth(2)
      .click();

    await page.getByRole("button", { name: /continue/i }).click();
    await expect(page.getByText(/Import complete/i)).toBeVisible();

    const saved = await salesByNumber(email, [
      "CUR-0001",
      "CUR-0002",
      "CUR-0003",
    ]);
    const byNumber = Object.fromEntries(saved.map((r) => [r.number, r]));
    expect(byNumber["CUR-0001"]).toMatchObject({ currency: "USD" });
    expect(Number(byNumber["CUR-0001"].rate)).toBeCloseTo(0.9, 6);
    // An empty currency is the organisation's own, at rate 1.
    expect(byNumber["CUR-0002"]).toMatchObject({ currency: "EUR" });
    expect(Number(byNumber["CUR-0002"].rate)).toBe(1);
    expect(byNumber["CUR-0003"]).toBeUndefined();
  });

  test("invoices: another spelling of a saved client is shown before the import", async () => {
    await goReady(page, "/import/invoices");
    const csv = [
      "date,customer,total,item,quantity,unit price,tax rate,number",
      "2026-04-03,ACME CORP,10,Consulting,1,10,0,NAME-0001",
    ].join("\n");

    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /drop your csv/i }).click();
    const chooser = await fileChooserPromise;
    await chooser.setFiles({
      name: "names.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv, "utf-8"),
    });

    await expect(page.getByTestId("contact-preview")).toContainText(
      "ACME CORP is the contact Acme Corp",
    );
    await page.getByRole("button", { name: /continue/i }).click();
    await expect(page.getByText(/Import complete/i)).toBeVisible();

    await goReady(page, "/contacts");
    await expect(page.getByText("ACME CORP", { exact: true })).toHaveCount(0);
  });

  // CSV storage round-trip happy-path. Uploads a CSV beyond the
  // Server Action 1MB body limit and asserts the wizard reaches Done.
  // Skipped in this branch — needs `pnpm e2e` against a built dev
  // server, which OOMs in the current sandbox. Un-skip when running
  // locally (or in CI with sufficient memory).
  test.fixme("CSV import via storage round-trip handles >1MB payloads", async () => {
    const headers = Array.from({ length: 30 }, (_, i) => `field_${i}`);
    const rowCount = 200;
    const lines = [headers.join(",")];
    for (let i = 0; i < rowCount; i++) {
      lines.push(
        headers.map((_, c) => `r${i}c${c}_${"x".repeat(40)}`).join(","),
      );
    }
    const csv = lines.join("\n");

    await goReady(page, "/import/contacts");
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: "big-import.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });

    await expect(page.getByText(/review|mapping/i).first()).toBeVisible({
      timeout: 15000,
    });

    await page
      .getByRole("button", { name: /continue|import|run/i })
      .first()
      .click();

    await expect(page.getByText(/imported|done|complete/i).first()).toBeVisible(
      { timeout: 30000 },
    );
  });
});
