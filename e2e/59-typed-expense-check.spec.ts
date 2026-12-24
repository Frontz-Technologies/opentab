import { expect, test } from "./fixtures";
import { RECEIPT_PNG } from "./helpers";
import { TYPED, seedBookedExpense, typeExpense } from "./typed-expense-rows";

// A typed expense is checked against what the user already has. A match shows
// a panel before anything is saved; "Save as separate expense" saves it anyway.

test("a typed expense that matches shows a panel, and Save as separate expense keeps both", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, TYPED.number);
  await page.getByTestId("expense-save").click();

  const panel = page.getByTestId("expense-match-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(TYPED.number);
  await expect(page).toHaveURL(/\/expenses\/new/);

  await panel.getByRole("button", { name: "Save as separate expense" }).click();
  await page.waitForURL("**/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );
});

test("a typed expense with another number saves without a panel", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, "TYP-743-2");
  await page.getByTestId("expense-save").click();
  await page.waitForURL("**/expenses");
  await expect(page.getByTestId("expense-match-panel")).toHaveCount(0);
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );
});

test("a typed expense with a file that matches one expense can add the file to it", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, TYPED.number);
  await page.locator('input[type="file"]').setInputFiles({
    name: "typed-receipt.png",
    mimeType: "image/png",
    buffer: RECEIPT_PNG,
  });
  await expect(page.getByText("typed-receipt.png")).toBeVisible();
  await page.getByTestId("expense-save").click();

  const panel = page.getByTestId("expense-match-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Add my file to it" }).click();

  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await expect(page.getByText("typed-receipt.png")).toBeVisible();
  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    1,
  );
});

test("a lost answer keeps the form, and Save again opens the saved expense once", async ({
  page,
  account: _account,
  gotoReady,
}) => {
  await gotoReady("/expenses/new");
  // The server saves, then the answer never reaches the page (first call only).
  let lost = false;
  await page.route("**/expenses/new", async (route) => {
    const request = route.request();
    if (
      lost ||
      request.method() !== "POST" ||
      !request.headers()["next-action"] ||
      // Other actions (a tax ID lookup) post to the same URL: lose only the save.
      !request.postData()?.includes("attemptId")
    ) {
      return route.continue();
    }
    lost = true;
    await route.fetch();
    return route.abort();
  });
  await typeExpense(page, "TYP-743-LOST");
  await page.getByTestId("expense-save").click();
  await expect(
    page.getByText(
      "Could not reach the server. Your entry is kept, press Save again.",
    ),
  ).toBeVisible();

  await page.getByTestId("expense-save").click();
  await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Already saved.")).toBeVisible();

  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    1,
  );
});

test("the tax ID check answering does not move Save, so a press across the answer still saves", async ({
  page,
  account: _account,
  gotoReady,
}) => {
  // Tall enough that Save is fully on screen, so the pointer stays on it.
  await page.setViewportSize({ width: 1280, height: 1600 });
  await gotoReady("/expenses/new");
  // Hold the answer of the tax ID check until the pointer is down on Save.
  let asked!: () => void;
  const checkSent = new Promise<void>((resolve) => (asked = resolve));
  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/expenses/new", async (route) => {
    const request = route.request();
    const check =
      request.method() === "POST" &&
      !!request.headers()["next-action"] &&
      !request.postData()?.includes("attemptId") &&
      !!request.postData()?.includes(TYPED.taxId);
    if (!check) return route.continue();
    const response = await route.fetch();
    asked();
    await held;
    return route.fulfill({ response });
  });
  await typeExpense(page, "TYP-743-HELD");
  await checkSent;

  const save = page.getByTestId("expense-save");
  const before = await save.boundingBox();
  if (!before) throw new Error("Save has no box");
  await page.mouse.move(
    before.x + before.width / 2,
    before.y + before.height / 2,
  );
  await page.mouse.down();
  answer();
  await expect(
    page.getByRole("button", { name: /to your contacts/ }),
  ).toBeVisible();
  expect((await save.boundingBox())?.y).toBe(before.y);
  await page.mouse.up();
  await page.waitForURL("**/expenses");
  await page.unrouteAll({ behavior: "wait" });
});
