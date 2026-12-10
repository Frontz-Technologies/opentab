import { test, expect, goReady, testAddress } from "./fixtures";

// Sign-in allows 3 attempts per 10 seconds per address. The page signs in from
// its own test address, so its attempts leave the specs around it alone.
test.describe("Sign-in rate limit message", () => {
  test("is shown in Greek with the wait time", async ({
    page,
    context,
    baseURL,
  }) => {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": testAddress() });
    await context.addCookies([{ name: "locale", value: "el", url: baseURL! }]);

    await goReady(page, "/login");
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
  });
});
