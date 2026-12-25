import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady, reloadHydrated } from "./fixtures";

test.describe.configure({ mode: "serial" });

// A public IP literal needs no DNS lookup, so saving it works offline and
// the spec does not depend on any provider being reachable.
const PUBLIC_CUSTOM_URL = "https://8.8.8.8/v1";
// Link-local stays refused even where private addresses are allowed (e2e).
const PRIVATE_CUSTOM_URL = "https://169.254.169.254/v1";

test.describe("AI provider settings", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  async function choosePreset(name: string) {
    await page.getByRole("combobox", { name: "Provider" }).click();
    await page.getByRole("option", { name }).click();
  }

  test("a preset fills in its base URL", async () => {
    await goReady(page, "/settings/integrations/ai");
    await choosePreset("Mistral");
    await expect(page.getByLabel("Base URL")).toHaveValue(
      "https://api.mistral.ai/v1",
    );
  });

  test("a private custom URL is rejected with a translated message", async () => {
    await goReady(page, "/settings/integrations/ai");
    await choosePreset("Custom (OpenAI-compatible)");
    await page.getByLabel("Base URL").fill(PRIVATE_CUSTOM_URL);
    await page.getByRole("button", { name: "Save AI settings" }).click();
    await expect(page.getByText(/private or internal address/i)).toBeVisible();
  });

  test("a public custom URL is saved and survives a reload", async () => {
    await goReady(page, "/settings/integrations/ai");
    await choosePreset("Custom (OpenAI-compatible)");
    await page.getByLabel("Base URL").fill(PUBLIC_CUSTOM_URL);
    await page.getByRole("button", { name: "Save AI settings" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    await reloadHydrated(page);
    await expect(
      page.getByRole("combobox", { name: "Provider" }),
    ).toContainText("Custom");
    await expect(page.getByLabel("Base URL")).toHaveValue(PUBLIC_CUSTOM_URL);
  });

  test("switching back to OpenRouter restores the default", async () => {
    await goReady(page, "/settings/integrations/ai");
    await choosePreset("OpenRouter (default)");
    await page.getByRole("button", { name: "Save AI settings" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    await reloadHydrated(page);
    await expect(
      page.getByRole("combobox", { name: "Provider" }),
    ).toContainText("OpenRouter");
  });

  test("the page says what goes to the AI provider", async () => {
    await goReady(page, "/settings/integrations/ai");
    const box = page.getByRole("region", {
      name: "What goes to the AI provider",
    });
    await expect(box).toBeVisible();
    for (const name of ["Chat", "Receipts", "Mail documents", "CSV import"]) {
      await expect(
        box.getByRole("heading", { name, exact: true }),
      ).toBeVisible();
    }
    await expect(
      box.getByText(/None of your data is sent while/),
    ).toBeVisible();
    await expect(box.getByText(/Requesty EU/)).toBeVisible();
  });
});
