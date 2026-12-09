import { test, expect } from "@playwright/test";

// Sign-in allows 3 attempts per 10 seconds. With no trusted proxy set, every
// client shares that one limit, so this spec waits out the window before and
// after, to leave the specs around it alone.
const WINDOW_MS = 11_000;

test.describe("Sign-in rate limit message", () => {
  test("is shown in Greek with the wait time", async ({
    page,
    context,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    await context.addCookies([{ name: "locale", value: "el", url: baseURL! }]);
    await page.waitForTimeout(WINDOW_MS);

    await page.goto("/login");
    await page
      .getByRole("textbox", { name: "Email" })
      .fill("nobody@example.com");
    await page
      .getByLabel("Κωδικός πρόσβασης", { exact: true })
      .fill("wrong-password");

    const submit = page.getByRole("button", { name: "Σύνδεση" });
    const alert = page.getByRole("alert").filter({ hasText: /\S/ });
    const submitAndWait = async (status: number) => {
      const [response] = await Promise.all([
        page.waitForResponse((r) =>
          r.url().includes("/api/auth/sign-in/email"),
        ),
        submit.click(),
      ]);
      expect(response.status()).toBe(status);
    };

    for (let attempt = 0; attempt < 3; attempt++) {
      await submitAndWait(401);
      await expect(alert).toHaveText("Λανθασμένο email ή κωδικός");
    }

    await submitAndWait(429);
    await expect(alert).toHaveText(
      /^Πολλές προσπάθειες\. Δοκιμάστε ξανά σε \d+ δευτερόλεπτ(ο|α)\.$/,
    );

    await page.waitForTimeout(WINDOW_MS);
  });
});
