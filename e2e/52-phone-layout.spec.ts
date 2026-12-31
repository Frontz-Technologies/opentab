import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import {
  createContact,
  pickClient,
  chooseSelectOption,
  fillLineItem,
} from "./helpers";
import { fillVat, publishDraft, savedSale } from "./sale-form";

test.describe.configure({ mode: "serial" });

const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:3000";
import { seedMydataStatus } from "./mydata-sync-rows";

const CLIENT = "Phone Layout Client";
// invoices.addItem in each locale.
const ADD_ITEM: Record<string, string> = {
  el: "Προσθήκη είδους",
  es: "Agregar partida",
};
// invoices.itemName, quantity and unitPrice, which the credit note lines use.
const LINE_LABELS: Record<
  string,
  { item: string; qty: string; price: string }
> = {
  en: { item: "Item", qty: "Qty", price: "Unit price" },
  el: { item: "Είδος", qty: "Ποσότητα", price: "Τιμή μονάδας" },
  es: { item: "Artículo", qty: "Cant.", price: "Precio unitario" },
};
const LONG_EMAIL =
  "accounts.payable.department@a-very-long-company-name.example";
const LONG_ITEM =
  "A very long line item name that must wrap or shrink and never push the page sideways";

async function setLocale(page: Page, locale: string) {
  await page
    .context()
    .addCookies([{ name: "locale", value: locale, url: BASE_URL }]);
}

async function expectNoSidewaysScroll(page: Page, label: string) {
  const { scrollWidth, clientWidth, wide } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    // The widest elements that stick out, to name the culprit on failure.
    const wide = Array.from(document.body.querySelectorAll("*"))
      .filter((el) => el.getBoundingClientRect().right > width + 1)
      .slice(0, 6)
      .map(
        (el) =>
          `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} ` +
          `right=${Math.round(el.getBoundingClientRect().right)}`,
      );
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: width,
      wide,
    };
  });
  // Allow 1px sub-pixel rounding drift.
  expect(
    scrollWidth,
    `${label}: scrollWidth ${scrollWidth} > clientWidth ${clientWidth}; ` +
      `sticking out: ${wide.join(" | ")}`,
  ).toBeLessThanOrEqual(clientWidth + 1);
}

/** A client and one line row: the new-invoice form as a user fills it. */
async function fillNewInvoice(page: Page, locale: string) {
  await expect(
    page.getByRole("heading", {
      name: locale === "el" ? "Λεπτομέρειες" : "Detalles",
    }),
  ).toBeVisible();
  await chooseSelectOption(page, page.getByRole("combobox").first(), CLIENT);
  await page
    .getByRole("button", { name: ADD_ITEM[locale], exact: true })
    .click();
}

const NEW_PAGES = [
  // Checked as it opens.
  { path: "/expenses/new", fill: async (_page: Page, _locale: string) => {} },
  { path: "/invoices/new", fill: fillNewInvoice },
];

test.describe("Phone and tablet layout", () => {
  let page: Page;
  let invoiceUrl: string;
  let creditInvoiceId: string;
  let creditNoteUrl: string;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    const account = await signUp(page);
    await setLocale(page, "en");
    await createContact(page, { company: CLIENT, email: LONG_EMAIL });
    await goReady(page, "/invoices/new");
    await pickClient(page, CLIENT);
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: LONG_ITEM, qty: "1", price: "100" });
    // The rate is set, so the line does not depend on the default.
    await fillVat(page, "24");
    // Saving a draft opens the saved invoice, /invoices/<id>, not the list.
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    creditInvoiceId = await savedSale(page);
    invoiceUrl = page.url();
    // A credit note starts from an issued invoice of the same client.
    await publishDraft(page);
    await page.getByRole("button", { name: "Issue Credit Note" }).click();
    await page.waitForURL(
      new RegExp(`/credit-notes/new\\?invoiceId=${creditInvoiceId}`),
      { timeout: 10000 },
    );
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await savedSale(page, "credit-notes");
    creditNoteUrl = page.url();
    // A Greek organisation with myDATA credentials: the VAT report and the
    // myDATA settings (with "Save date") exist only then.
    await seedMydataStatus(account.email, {
      neverSynced: true,
      environment: "production",
      lastError: null,
      received: null,
      unmatchedDocuments: 0,
    });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("no sideways scroll at 375 px", async () => {
    await setLocale(page, "en");
    await page.setViewportSize({ width: 375, height: 812 });

    await goReady(page, "/invoices/new");
    await pickClient(page, CLIENT);
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: LONG_ITEM, qty: "1", price: "100" });
    await expectNoSidewaysScroll(page, "/invoices/new");

    for (const path of [
      invoiceUrl,
      "/expenses/categories",
      "/reports/vat",
      "/expenses/new",
    ]) {
      await goReady(page, path);
      await expect(page).toHaveURL(path);
      await expect(page.locator("main").first()).toBeVisible();
      await expectNoSidewaysScroll(page, path);
    }
  });

  for (const locale of ["en", "el", "es"]) {
    test(`no sideways scroll on Reports > P&L at 375 px in ${locale}`, async () => {
      await setLocale(page, locale);
      await page.setViewportSize({ width: 375, height: 812 });
      await goReady(page, "/reports/pnl");
      await expect(page.locator("main").first()).toBeVisible();
      await expectNoSidewaysScroll(page, `/reports/pnl ${locale}`);
    });
  }

  for (const locale of ["el", "es"]) {
    for (const width of [320, 360, 375]) {
      for (const { path, fill } of NEW_PAGES) {
        test(`no sideways scroll on ${path} at ${width} px in ${locale}`, async () => {
          await setLocale(page, locale);
          await page.setViewportSize({ width, height: 812 });
          await goReady(page, path);
          await expect(page).toHaveURL(path);
          await expect(page.locator("main").first()).toBeVisible();
          await fill(page, locale);
          await expectNoSidewaysScroll(page, `${path} ${locale} ${width}`);
        });
      }
    }
  }

  for (const locale of ["en", "el", "es"]) {
    for (const width of [320, 360]) {
      test(`no sideways scroll on /credit-notes/new at ${width} px in ${locale}`, async () => {
        await setLocale(page, locale);
        await page.setViewportSize({ width, height: 812 });
        // The credit form needs an issued invoice: it copies that invoice's line.
        await goReady(page, `/credit-notes/new?invoiceId=${creditInvoiceId}`);
        await expect(page).toHaveURL(
          new RegExp(`/credit-notes/new\\?invoiceId=${creditInvoiceId}`),
        );
        // The form starts with the invoice's one line row: fill it as a user would.
        const label = LINE_LABELS[locale];
        await page
          .getByPlaceholder(label.item, { exact: true })
          .fill(LONG_ITEM);
        await page.getByLabel(label.qty, { exact: true }).fill("1");
        await page.getByLabel(label.price, { exact: true }).fill("100");
        await expectNoSidewaysScroll(
          page,
          `/credit-notes/new ${locale} ${width}`,
        );
      });
    }
  }

  test("a credit note price is fully visible at 320 px in Greek", async () => {
    await setLocale(page, "el");
    await page.setViewportSize({ width: 320, height: 640 });
    await goReady(page, `/credit-notes/new?invoiceId=${creditInvoiceId}`);
    const price = page.getByLabel(LINE_LABELS.el.price, { exact: true });
    await price.fill("1250.50");
    await price.blur();
    const cut = await price.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(cut, "the price is cut off inside its input").toBe(false);
  });

  for (const [name, url] of [
    ["invoice", () => invoiceUrl],
    ["credit note", () => creditNoteUrl],
  ] as const) {
    test(`the ${name} issue date does not break across lines at 320 px in Greek`, async () => {
      await setLocale(page, "el");
      await page.setViewportSize({ width: 320, height: 640 });
      await goReady(page, url());
      const date = page.getByText(/^\d{4}-\d{2}-\d{2}$/).first();
      await expect(date).toBeVisible();
      const lines = await date.evaluate((el) => el.getClientRects().length);
      expect(lines, "the date wraps onto a second line").toBe(1);
    });
  }

  test("the credit note list shows cards, not a table, at 375 px in Greek", async () => {
    await setLocale(page, "el");
    await page.setViewportSize({ width: 375, height: 812 });
    await goReady(page, "/credit-notes");
    // Below md the list is cards; the table wrapper is hidden md:block, so
    // the hidden table row's link must not count: take the visible one only.
    const card = page
      .locator(`a[href="${new URL(creditNoteUrl).pathname}"]`)
      .filter({ visible: true });
    await expect(card).toHaveCount(1);
    await expect(page.locator("main table")).toBeHidden();
    await expectNoSidewaysScroll(page, "/credit-notes el 375");
  });

  for (const path of ["/invoices", "/credit-notes"]) {
    test(`the sale table is not cut off at 768 px in Greek on ${path}`, async () => {
      await setLocale(page, "el");
      await page.setViewportSize({ width: 768, height: 1024 });
      await goReady(page, path);
      const table = page.locator("main table").first();
      await expect(table).toBeVisible();
      // Not cut off: the table fits its card, or the card scrolls it.
      const cut = await table.evaluate((el) => {
        const parent = el.parentElement!;
        return (
          el.scrollWidth > parent.clientWidth &&
          getComputedStyle(parent).overflowX !== "auto"
        );
      });
      expect(cut, `${path}: the table is cut off inside its card`).toBe(false);
    });
  }

  for (const locale of ["en", "el", "es"]) {
    for (const width of [320, 360, 375]) {
      test(`no sideways scroll on a credit note at ${width} px in ${locale}`, async () => {
        await setLocale(page, locale);
        await page.setViewportSize({ width, height: 812 });
        await goReady(page, creditNoteUrl);
        await expect(page.getByText(LONG_EMAIL)).toBeVisible();
        await expectNoSidewaysScroll(page, `credit note ${locale} ${width}`);
      });
    }
  }

  test("a long customer email stays inside its column on the invoice page", async () => {
    await setLocale(page, "el");
    await page.setViewportSize({ width: 375, height: 812 });
    await goReady(page, invoiceUrl);
    const email = page.getByText(LONG_EMAIL);
    await expect(email).toBeVisible();
    const fits = await email.evaluate(
      (el) =>
        el.getBoundingClientRect().right <=
        el.parentElement!.getBoundingClientRect().right + 1,
    );
    expect(fits, "email sticks out of its column").toBe(true);
  });

  test("no sideways scroll on the inbox page at 768 px", async () => {
    await setLocale(page, "en");
    await page.setViewportSize({ width: 768, height: 1024 });
    await goReady(page, "/inbox");
    await expect(page.locator("main").first()).toBeVisible();
    await expectNoSidewaysScroll(page, "/inbox");
  });

  test("Greek buttons and menu labels fit at 320 px", async () => {
    await setLocale(page, "el");
    await page.setViewportSize({ width: 320, height: 640 });
    await goReady(page, "/settings/integrations/mydata");
    await expect(page).toHaveURL(/\/settings\/integrations\/mydata/);
    await expect(page.locator("main").first()).toBeVisible();
    await expect(
      page.getByTestId("sync-status").filter({ visible: true }).first(),
    ).toBeVisible();
    await expectNoSidewaysScroll(page, "mydata settings");

    // Every button stays inside its row, so Greek text wraps instead of
    // running past the card, and none cuts its own text.
    const buttons = page.locator("main button:visible");
    expect(await buttons.count()).toBeGreaterThan(1);
    const misfits = await buttons.evaluateAll((els) =>
      els.flatMap((el) => {
        const box = el.getBoundingClientRect();
        const parent = el.parentElement!.getBoundingClientRect();
        const problems: string[] = [];
        if (box.right > parent.right + 1) problems.push("outside its row");
        if (el.scrollWidth > el.clientWidth) problems.push("text cut");
        return problems.length ? [`${el.textContent}: ${problems}`] : [];
      }),
    );
    expect(misfits, misfits.join("; ")).toEqual([]);

    // Each bottom-menu label (More included) stays inside its cell, and all five share one size. Below 360 px a cell is about 54 px wide.
    const labels = page.locator("nav .font-label:visible");
    await expect(labels).toHaveCount(5);
    const sizes = await labels.evaluateAll((els) =>
      els.map((el) => ({
        text: el.textContent,
        font: getComputedStyle(el).fontSize,
        cut:
          el.getBoundingClientRect().width >
          el.parentElement!.getBoundingClientRect().width,
      })),
    );
    expect(
      sizes.filter((s) => s.cut).map((s) => s.text),
      "menu labels that overflow their cell",
    ).toEqual([]);
    expect(
      new Set(sizes.map((s) => s.font)).size,
      `label sizes: ${sizes.map((s) => s.font)}`,
    ).toBe(1);
  });
});
