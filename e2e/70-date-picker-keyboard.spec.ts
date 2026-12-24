import { test, expect } from "./fixtures";

test.describe("Date picker with the keyboard", () => {
  test("opens on the day, moves with the arrows, keeps the date on Enter", async ({
    page,
    account,
    gotoReady,
  }) => {
    void account;
    await gotoReady("/invoices/new");
    const issue = page.getByRole("button", { name: "Issue date" });
    const due = page.getByRole("button", { name: "Due date" });
    const grid = page.getByRole("grid");
    const focusedDay = page.locator('[role="gridcell"] button:focus');

    // AC-1, AC-2: focus starts on the selected day; an arrow key and Enter choose the next one.
    const before = (await issue.innerText()).trim();
    await issue.focus();
    await page.keyboard.press("Enter");
    await expect(grid).toBeVisible();
    await expect(focusedDay).toHaveCount(1);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(grid).toBeHidden();
    await expect(issue).not.toHaveText(before);
    // AC-5: the focus is back on the field.
    await expect(issue).toBeFocused();

    // AC-2: Escape closes the picker without a change.
    const chosen = (await issue.innerText()).trim();
    await page.keyboard.press("Enter");
    await expect(grid).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(grid).toBeHidden();
    await expect(issue).toHaveText(chosen);
    await expect(issue).toBeFocused();

    // AC-1, AC-3: with no date the focus starts on today, and Enter on the chosen day keeps it.
    await due.focus();
    await page.keyboard.press("Enter");
    await expect(focusedDay).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(grid).toBeHidden();
    const picked = (await due.innerText()).trim();
    expect(picked).toMatch(/\d{4}-\d{2}-\d{2}/);
    await page.keyboard.press("Enter");
    await expect(focusedDay).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(grid).toBeHidden();
    await expect(due).toHaveText(picked);

    // An optional date can still be cleared with the keyboard.
    await page.keyboard.press("Enter");
    await expect(focusedDay).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Clear date" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(grid).toBeHidden();
    await expect(due).not.toHaveText(/\d{4}-\d{2}-\d{2}/);
    await expect(due).toBeFocused();
  });
});
