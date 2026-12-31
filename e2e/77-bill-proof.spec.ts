import type { Page } from "@playwright/test";
import { seedBills } from "./bills";
import { expect, test } from "./fixtures";
import { MAIL_PERIOD, seedMail } from "./proof-rows";

// What the app decides about a payment or a supplier when a mail file becomes
// a bill, and how a person takes it back or answers it. The rows hold what the
// reader kept from each file.

const EXPENSE_PAGE = /\/expenses\/[0-9a-f-]{36}$/;
const INBOX = `/inbox?from=${MAIL_PERIOD.from}&to=${MAIL_PERIOD.to}`;
const SUPPLIER = { name: "Proof Supplier", taxId: "094019245" };

const card = (page: Page, file: string) =>
  page.locator("li").filter({ hasText: file });

const badge = (page: Page, text: string) =>
  page
    .getByRole("heading", { level: 1 })
    .locator("..")
    .getByText(text, { exact: true });

const rows = (page: Page) =>
  page.locator('[data-testid="expense-row"]:visible');

async function createExpense(page: Page, file: string) {
  await card(page, file)
    .getByRole("button", { name: "Create expense", exact: true })
    .click();
  await expect(card(page, file)).toHaveCount(0);
}

async function openOnlyExpense(page: Page) {
  await rows(page).getByRole("link").first().click();
  await page.waitForURL(EXPENSE_PAGE);
}

test("a file's proof pays the bill, and an undone payment stays undone", async ({
  page,
  account,
  gotoReady,
  reloadReady,
}) => {
  await seedMail(account.email, [
    {
      file: "proof-paid.pdf",
      amount: "62.00",
      supplier: SUPPLIER,
      read: { paidProof: "Paid by card at the counter" },
    },
  ]);
  await gotoReady(INBOX);
  await createExpense(page, "proof-paid.pdf");

  await gotoReady("/expenses");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).getByTestId("paid-by-file")).toHaveText(
    "Paid by the file's proof",
  );
  await openOnlyExpense(page);
  await expect(badge(page, "Paid")).toBeVisible();
  const source = page.getByTestId("payment-source");
  await expect(source).toContainText(
    "Paid as a file received by email states.",
  );
  await expect(source).toContainText("Paid by card at the counter");

  const asked: string[] = [];
  page.on("dialog", (question) => {
    asked.push(question.message());
    void question.accept();
  });
  await page.getByTestId("payment-undo").click();
  await expect(badge(page, "Unpaid")).toBeVisible();
  expect(asked).toEqual([
    "Undo this payment? The expense is unpaid again, and no later email or sync pays it.",
  ]);

  await reloadReady();
  await expect(badge(page, "Unpaid")).toBeVisible();
  await expect(source).toContainText(
    "Undone. No later email or sync pays it again.",
  );
  await expect(page.getByTestId("payment-undo")).toHaveCount(0);
  await expect(page.getByTestId("paid-question")).toHaveCount(0);
});

test("a receipt without proof asks whether it was paid on its date", async ({
  page,
  account,
  gotoReady,
  reloadReady,
}) => {
  await seedMail(account.email, [
    {
      file: "receipt-asks.pdf",
      kind: "receipt",
      amount: "31.00",
      supplier: SUPPLIER,
      read: { quote: "Cash desk 3" },
    },
  ]);
  await gotoReady(INBOX);
  await createExpense(page, "receipt-asks.pdf");

  await gotoReady("/expenses");
  await openOnlyExpense(page);
  // Never paid without an answer.
  await expect(badge(page, "Unpaid")).toBeVisible();
  const question = page.getByTestId("paid-question");
  await expect(question).toContainText(/Paid on .+\?/);
  await expect(question).toContainText("Cash desk 3");

  await question.getByRole("button", { name: "Yes, mark it paid" }).click();
  await expect(badge(page, "Paid")).toBeVisible();
  await expect(question).toHaveCount(0);
  await reloadReady();
  await expect(badge(page, "Paid")).toBeVisible();
  await expect(page.getByTestId("payment-source")).toContainText(
    "Recorded by a person.",
  );
});

test("naming the supplier books a record that named nobody", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedMail(account.email, [{ file: "nameless.pdf", amount: "18.00" }]);
  await gotoReady(INBOX);
  const row = card(page, "nameless.pdf");
  await expect(row).toContainText("Name the supplier first");
  await expect(row.getByRole("button", { name: "Create expense" })).toHaveCount(
    0,
  );

  await row.getByTestId("name-supplier").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Named Supplier");
  await dialog.getByTestId("name-supplier-save").click();
  await expect(
    page.getByText("Expense booked for Named Supplier."),
  ).toBeVisible();
  await expect(row).toHaveCount(0);

  await gotoReady("/expenses");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("Named Supplier");
  await expect(rows(page)).toContainText(/18[.,]00/);
});

test("naming the supplier of a purchase already held books nothing", async ({
  page,
  account,
  gotoReady,
}) => {
  seedBills({ email: account.email }, [
    {
      supplier: "Held Supplier",
      number: "",
      date: "2025-06-12",
      net: "47.00",
    },
  ]);
  await seedMail(account.email, [{ file: "held.pdf", amount: "47.00" }]);
  await gotoReady(INBOX);

  await card(page, "held.pdf").getByTestId("name-supplier").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Held Supplier");
  await dialog.getByTestId("name-supplier-save").click();
  await expect(dialog.getByRole("alert")).toContainText(
    "An expense with this purchase exists already.",
  );
  await expect(dialog.getByRole("link", { name: "Open it" })).toBeVisible();

  await gotoReady("/expenses");
  await expect(rows(page)).toHaveCount(1);
  await gotoReady(INBOX);
  await expect(card(page, "held.pdf")).toBeVisible();
});
