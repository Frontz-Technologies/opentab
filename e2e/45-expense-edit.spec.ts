import type { Page } from "@playwright/test";
import { expect, test, goReady } from "./fixtures";
import { SEEDED, seedDocuments, setTestUserRole } from "./seed";

// Editing a saved expense: the Edit button, a plain save, and an expense whose
// total comes from a received document. The seeded rows come from e2e/seed.ts:
// their amounts are stored as the document states them, so the form shows them
// to correct and computes nothing again.

test.beforeEach(async ({ account }) => {
  await seedDocuments(account.email);
});

/** Opens the detail page of the seeded expense with this supplier number. */
async function openExpense(page: Page, number: string) {
  await goReady(page, "/expenses");
  await page.getByText(number).filter({ visible: true }).first().click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
}

async function openEdit(page: Page, number: string) {
  await openExpense(page, number);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/edit$/);
}

const notes = (page: Page) => page.getByLabel("Notes", { exact: true });
const saveButton = (page: Page) =>
  page.getByRole("button", { name: "Save", exact: true });

async function saveAndOpen(page: Page) {
  await saveButton(page).click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
}

const lockedNote = (page: Page) =>
  page
    .getByRole("note")
    .filter({ hasText: "The total and currency come from a received record" });

test("edits an expense and shows the change on the detail page", async ({
  page,
}) => {
  await openEdit(page, SEEDED.mismatch);
  // No record locks this one.
  await expect(lockedNote(page)).toHaveCount(0);
  await page
    .locator('button[aria-haspopup="listbox"]')
    .filter({ hasText: /select.*categor/i })
    .click();
  const category = page.getByRole("option").first();
  const name = (await category.innerText()).trim();
  await category.click();
  await notes(page).fill("Checked with the supplier");
  await saveAndOpen(page);
  await expect(page.getByText("Checked with the supplier")).toBeVisible();
  await expect(page.getByText(name).first()).toBeVisible();
});

test("an expense linked to a received document keeps its total", async ({
  page,
}) => {
  await openEdit(page, SEEDED.linked);
  await expect(lockedNote(page)).toBeVisible();

  await page.getByLabel("Net", { exact: true }).fill("200");
  await saveButton(page).click();
  await expect(
    page.getByRole("alert").filter({
      hasText: "The amounts come from a source document",
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/edit$/);

  // Nothing was written: the form opens with the stored amount again.
  await openEdit(page, SEEDED.linked);
  await expect(page.getByLabel("Net", { exact: true })).toHaveValue(
    /^124[.,]00$/,
  );
});

test("a note on a linked expense saves although its total is locked", async ({
  page,
}) => {
  await openEdit(page, SEEDED.linked);
  await notes(page).fill("Note on a linked expense");
  await saveAndOpen(page);
  await expect(page.getByText("Note on a linked expense")).toBeVisible();
});

test("an imported expense saves without retyping the money", async ({
  page,
}) => {
  await openEdit(page, SEEDED.imported);

  // The form holds the amounts of the document, as stored.
  const net = page.getByLabel("Net", { exact: true });
  const vat = page.getByLabel("Tax", { exact: true });
  await expect(net).toHaveValue(/^80[.,]65$/);
  await expect(vat).toHaveValue(/^19[.,]35$/);
  await expect(page.getByTestId("recorded-total")).toContainText(/100[.,]00/);

  await notes(page).fill("Imported, checked");
  await saveAndOpen(page);
  await expect(page.getByText("Imported, checked")).toBeVisible();
  await expect(page.getByText(/80[.,]65/).first()).toBeVisible();
  await expect(page.getByText(/19[.,]35/).first()).toBeVisible();
  await expect(page.getByText(/100[.,]00/).first()).toBeVisible();

  // The amounts are still the stored ones when the form opens again.
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/edit$/);
  await expect(net).toHaveValue(/^80[.,]65$/);
  await expect(vat).toHaveValue(/^19[.,]35$/);
});

/** True when the page is wider than the window, so it scrolls sideways. */
const scrollsSideways = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );

test("the edit and detail pages do not scroll sideways", async ({ page }) => {
  const original = page.viewportSize();
  await openExpense(page, SEEDED.mismatch);
  const detailUrl = page.url();
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await goReady(page, detailUrl);
    expect(await scrollsSideways(page), `detail at ${width}`).toBe(false);
    await goReady(page, `${detailUrl}/edit`);
    await expect(
      page.getByLabel("Unit price", { exact: true }).first(),
    ).toBeVisible();
    expect(await scrollsSideways(page), `edit at ${width}`).toBe(false);
  }
  if (original) await page.setViewportSize(original);
});

test("edits and saves an expense on a phone", async ({ page }) => {
  const original = page.viewportSize();
  await page.setViewportSize({ width: 375, height: 812 });
  await openExpense(page, SEEDED.mismatch);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/edit$/);

  // A line's fields are wide enough to read and type in.
  const price = page.getByLabel("Unit price", { exact: true }).first();
  await price.scrollIntoViewIfNeeded();
  expect((await price.boundingBox())?.width ?? 0).toBeGreaterThan(100);
  await page
    .getByLabel("Item", { exact: true })
    .first()
    .fill("Phone-edited line");

  await notes(page).fill("Edited at 375");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.scrollIntoViewIfNeeded();
  // Save is not covered by the bottom navigation.
  const covered = await save.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(
      r.left + r.width / 2,
      r.top + r.height / 2,
    );
    return !el.contains(top);
  });
  expect(covered).toBe(false);
  await save.click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Edited at 375")).toBeVisible();
  await expect(page.getByText("Phone-edited line")).toBeVisible();
  if (original) await page.setViewportSize(original);
});

test("an accountant sees no Edit button and cannot open the form", async ({
  page,
  account,
}) => {
  await openExpense(page, SEEDED.mismatch);
  const detailUrl = page.url();
  await setTestUserRole("accountant", account.email);
  try {
    await goReady(page, detailUrl);
    await expect(page.getByRole("heading").first()).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Edit", exact: true }),
    ).toHaveCount(0);
    await goReady(page, `${detailUrl}/edit`);
    await expect(page).toHaveURL(detailUrl);
  } finally {
    await setTestUserRole("owner", account.email);
  }
});

test("a blank line name and price are named next to the field", async ({
  page,
}) => {
  await openEdit(page, SEEDED.mismatch);
  const name = page.getByLabel("Item", { exact: true });
  const price = page.getByLabel("Unit price", { exact: true });
  await name.fill("");
  await price.fill("");
  await saveButton(page).click();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(price).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Check this value")).toHaveCount(2);
  await expect(page).toHaveURL(/\/edit$/);
});

test("an unknown or malformed id gives not found", async ({ page }) => {
  for (const id of ["not-a-uuid", "00000000-0000-4000-8000-000000000000"]) {
    for (const path of [`/expenses/${id}`, `/expenses/${id}/edit`]) {
      const response = await goReady(page, path);
      expect(response?.status()).toBe(404);
    }
  }
});

test("a file of exactly 10 MiB is added, one byte more is refused", async ({
  page,
}) => {
  const TEN_MIB = 10 * 1024 * 1024;
  const pdf = (size: number) => {
    const bytes = Buffer.alloc(size);
    bytes.write(`%PDF-1.4 e2e ${Date.now()}-${size}`);
    return bytes;
  };
  await openExpense(page, SEEDED.mismatch);

  const choose = async (buffer: Buffer) => {
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "Add file" }).click(),
    ]);
    await chooser.setFiles({
      name: "receipt.pdf",
      mimeType: "application/pdf",
      buffer,
    });
  };

  await choose(pdf(TEN_MIB + 1));
  await expect(page.getByText("The file is larger than 10 MB.")).toBeVisible();

  await choose(pdf(TEN_MIB));
  await expect(page.getByText("File added.")).toBeVisible({ timeout: 30_000 });
});

/** The number in a chip such as "Missing VAT (3)". */
async function chipCount(page: Page, name: string): Promise<number> {
  const chip = page.getByRole("link", {
    name: new RegExp(`^${name} \\(\\d+\\)$`),
  });
  const text = (await chip.textContent()) ?? "";
  return Number(/\((\d+)\)/.exec(text)?.[1]);
}

const visibleRows = (page: Page) =>
  page.locator('[data-testid="expense-row"]:visible');

test("each Needs attention chip counts exactly the rows its list shows", async ({
  page,
}) => {
  for (const [needs, name] of [
    ["receipt", "Missing receipt"],
    ["category", "Missing category"],
    ["vat", "Missing VAT"],
    ["any", "Needs attention"],
  ]) {
    await goReady(page, `/expenses?needs=${needs}`);
    const count = await chipCount(page, name);
    expect(count).toBeGreaterThan(0);
    await expect(visibleRows(page)).toHaveCount(count);
  }
  await goReady(page, "/expenses?needs=receipt");
  await expect(
    visibleRows(page).filter({ hasText: SEEDED.duplicate }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "All", exact: true }),
  ).toBeVisible();

  // An unknown value shows the plain list.
  await goReady(page, "/expenses?needs=nonsense");
  await expect(page.getByRole("columnheader", { name: "Fix" })).toHaveCount(0);
});

test("a page number past the end shows the last page, not an empty list", async ({
  page,
}) => {
  await goReady(page, "/expenses?needs=receipt&page=9");
  await expect(visibleRows(page).first()).toBeVisible();
  await expect(page.getByText("No expenses yet")).toHaveCount(0);
});

test("an accountant sees the chips and counts but no fix buttons", async ({
  page,
  account,
}) => {
  await setTestUserRole("accountant", account.email);
  try {
    await goReady(page, "/expenses?needs=any");
    expect(await chipCount(page, "Needs attention")).toBeGreaterThan(0);
    await expect(visibleRows(page).first()).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Fix" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "Add file" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Mark as no VAT" }),
    ).toHaveCount(0);
  } finally {
    await setTestUserRole("owner", account.email);
  }
});

test("adding a file on the Needs attention list clears the missing receipt row", async ({
  page,
}) => {
  await goReady(page, "/expenses?needs=receipt");
  const addButtons = page
    .locator('[data-testid="expense-row"]:visible')
    .filter({ hasText: SEEDED.duplicate })
    .getByRole("button", { name: "Add file" });
  await expect(addButtons).toHaveCount(1);

  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    addButtons.first().click(),
  ]);
  await chooser.setFiles({
    name: "receipt.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(`%PDF-1.4 e2e ${Date.now()}`),
  });
  await expect(addButtons).toHaveCount(0);
});

test("choosing a category on the Needs attention list clears the missing category row", async ({
  page,
}) => {
  await goReady(page, "/expenses?needs=category");
  const rows = page
    .locator('[data-testid="expense-row"]:visible')
    .filter({ hasText: SEEDED.cancelled });
  const picker = rows.locator('button[aria-haspopup="listbox"]');
  await expect(picker).toHaveCount(1);

  await picker.click();
  await page.getByRole("option").first().click();
  await rows.getByRole("button", { name: "Save", exact: true }).click();
  await expect(picker).toHaveCount(0);
});

test("the missing VAT row has an Edit button that opens the form", async ({
  page,
}) => {
  await goReady(page, "/expenses?needs=vat");
  await page
    .locator('[data-testid="expense-row"]:visible')
    .filter({ hasText: SEEDED.noVat })
    .getByRole("link", { name: "Edit" })
    .first()
    .click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}\/edit$/);
});

test("marking no VAT takes the expense off the missing VAT list", async ({
  page,
}) => {
  await goReady(page, "/expenses?needs=vat");
  const before = await chipCount(page, "Missing VAT");
  const row = visibleRows(page).filter({ hasText: SEEDED.noVat });
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Mark as no VAT" }).click();
  await expect(row).toHaveCount(0);
  expect(await chipCount(page, "Missing VAT")).toBe(before - 1);
});

test("the new expense form refuses a wrong type and a large file with translated text", async ({
  page,
}) => {
  await goReady(page, "/expenses/new");
  const input = page.locator('input[type="file"]');

  // An executable behind a .pdf name.
  await input.setInputFiles({
    name: "receipt.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("MZ\x90\x00 not a receipt"),
  });
  await expect(
    page.getByText("Only PDF, JPEG, PNG and WebP files can be added."),
  ).toBeVisible();

  // Over 10 MB: refused in the browser, before it is sent.
  await input.setInputFiles({
    name: "big.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.concat([
      Buffer.from("%PDF-1.4 "),
      Buffer.alloc(11 * 1024 * 1024),
    ]),
  });
  await expect(page.getByText("The file is larger than 10 MB.")).toBeVisible();
});
