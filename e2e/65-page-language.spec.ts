import { test, expect, goReady } from "./fixtures";
import { chooseSelectOption } from "./helpers";

test("the page language follows the user after saving it and after signing in", async ({
  page,
  account,
  gotoReady,
}) => {
  const html = page.locator("html");

  await gotoReady("/settings/general");
  await expect(html).toHaveAttribute("lang", "en");
  await chooseSelectOption(
    page,
    page.getByRole("combobox").filter({ hasText: "English" }).first(),
    "Greek",
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Preferences saved")).toBeVisible();
  // No reload in between: the layout is re-rendered in place.
  await expect(html).toHaveAttribute("lang", "el");

  // A new browser session starts from the stored language.
  await page.context().clearCookies();
  await goReady(page, "/login");
  await expect(html).toHaveAttribute("lang", "en");
  await page.getByRole("textbox", { name: "Email" }).fill(account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/dashboard");
  await expect(html).toHaveAttribute("lang", "el");
});
