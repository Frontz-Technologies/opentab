import { expect, test } from "./fixtures";
import {
  TYPED,
  seedUnnumberedExpense,
  typeExpense,
} from "./typed-expense-rows";

// Throwaway diagnosis: the tax ID check answers while the pointer is on Save.
for (const when of ["before-move", "after-move", "between-down-up"] as const) {
  test(`diag lookup answers ${when}`, async ({ page, account, gotoReady }) => {
    test.setTimeout(30_000);
    await seedUnnumberedExpense(account.email);
    await gotoReady("/expenses/new");
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    await page.route("**/expenses/new", async (route) => {
      const req = route.request();
      const lookup =
        req.method() === "POST" &&
        !!req.headers()["next-action"] &&
        !req.postData()?.includes("attemptId") &&
        !!req.postData()?.includes(TYPED.taxId);
      if (!lookup) return route.continue();
      const res = await route.fetch();
      await gate;
      return route.fulfill({ response: res });
    });
    await typeExpense(page, TYPED.number);
    const save = page.getByTestId("expense-save");
    await save.scrollIntoViewIfNeeded();
    const contactsButton = page.getByRole("button", {
      name: /to your contacts/,
    });
    const settle = async () => {
      open();
      await expect(contactsButton).toBeVisible();
      await page.waitForTimeout(300);
    };
    if (when === "before-move") await settle();
    const b = (await save.boundingBox())!;
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    if (when === "after-move") await settle();
    await page.mouse.down();
    if (when === "between-down-up") await settle();
    await page.mouse.up();
    const b2 = (await save.boundingBox())!;
    let navigated = true;
    try {
      await page.waitForURL("**/expenses", { timeout: 6000 });
    } catch {
      navigated = false;
    }
    test.info().annotations.push({
      type: "result",
      description: `${when} navigated=${navigated} saveY ${b.y} -> ${b2.y}`,
    });
    expect(
      navigated,
      `${when}: click on Save lost; Save moved from y=${b.y} to y=${b2.y}`,
    ).toBe(true);
    await page.unrouteAll({ behavior: "wait" });
  });
}
