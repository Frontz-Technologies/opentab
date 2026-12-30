import { expect, type Page } from "@playwright/test";
import { goReady } from "./fixtures";
import { fillLineItem, pickClient } from "./helpers";

/** A fresh invoice line: one item at `price`, its VAT rate in percent. */
export type SaleInput = {
  client: string;
  name: string;
  price: string;
  vat?: string;
};

/** Waits for the saved document the app opens after a save and returns its id. */
export async function savedSale(
  page: Page,
  kind: "invoices" | "credit-notes" | "quotes" = "invoices",
): Promise<string> {
  // After a save the app opens the document (/invoices/<uuid> and so on), not the list.
  await page.waitForURL(new RegExp(`/${kind}/[0-9a-f-]{36}`), {
    timeout: 15000,
  });
  const match = page.url().match(new RegExp(`${kind}/([0-9a-f-]{36})`));
  if (!match) throw new Error(`[e2e] no document id in ${page.url()}`);
  return match[1];
}

/** Fills the VAT rate of the last line (label "Tax %" is invoices.taxRate). */
export async function fillVat(page: Page, rate: string): Promise<void> {
  await page.getByLabel("Tax %", { exact: true }).last().fill(rate);
}

/** Opens /invoices/new, picks the client, adds the line with `vat` percent VAT. */
async function startSale(page: Page, input: SaleInput): Promise<void> {
  await goReady(page, "/invoices/new");
  await pickClient(page, input.client);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: input.name, qty: "1", price: input.price });
  // A fresh account has no country, so the line defaults to 0% VAT, which cannot be published without a reason.
  await fillVat(page, input.vat ?? "24");
}

/** Fills a new invoice and publishes it; returns the id of the opened document. */
export async function publishSale(
  page: Page,
  input: SaleInput,
): Promise<string> {
  await startSale(page, input);
  await page.getByRole("button", { name: /^Publish$/ }).click();
  return savedSale(page);
}

/** Fills a new invoice and saves it as a draft; returns the id of the opened document. */
export async function draftSale(page: Page, input: SaleInput): Promise<string> {
  await startSale(page, input);
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  return savedSale(page);
}

/** On a draft's page: clicks Publish, accepts its confirm, waits until the number replaces the "Draft Invoice" heading. */
export async function publishDraft(page: Page): Promise<void> {
  // The publish button asks through a native confirm().
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  // The heading shows the assigned number once the invoice is issued.
  await expect(page.getByRole("heading", { level: 1 }).first()).not.toHaveText(
    "Draft Invoice",
    { timeout: 15000 },
  );
}
