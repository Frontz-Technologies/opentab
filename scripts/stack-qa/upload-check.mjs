// Usage: node scripts/stack-qa/upload-check.mjs <base url>. A server without
// next.config.ts cuts bodies at 1 MB, so upload 10 MiB.
import { randomUUID } from "node:crypto";
import { chromium } from "@playwright/test";

const base = process.argv[2];
if (!base) throw new Error("usage: upload-check.mjs <base url>");
const TEN_MIB = 10 * 1024 * 1024;

const pdf = (size) => {
  const bytes = Buffer.alloc(size);
  bytes.write(`%PDF-1.4 stack-check ${randomUUID()}`);
  return bytes;
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const context = await browser.newContext({ baseURL: base });
  const page = await context.newPage();
  const signUp = await context.request.post("/api/auth/sign-up/email", {
    data: {
      name: "Upload check",
      email: `upload-${randomUUID()}@example.test`,
      password: randomUUID(),
      country: "GR",
      currency: "EUR",
      timeZone: "Europe/Athens",
    },
    headers: { origin: new URL(base).origin },
  });
  if (!signUp.ok()) throw new Error(`sign-up failed: ${signUp.status()}`);

  await page.goto("/expenses/new");
  await page.locator("html[data-hydrated='true']").waitFor({ timeout: 60_000 });
  const input = page.locator('input[type="file"]');
  const file = (buffer) => ({
    name: "receipt.pdf",
    mimeType: "application/pdf",
    buffer,
  });

  await input.setInputFiles(file(pdf(TEN_MIB + 1)));
  await page
    .getByText("The file is larger than 10 MB.")
    .waitFor({ timeout: 15_000 });

  await input.setInputFiles(file(pdf(TEN_MIB)));
  // The file's name replaces the upload button once the server took the file.
  await page
    .getByText("receipt.pdf", { exact: true })
    .waitFor({ timeout: 60_000 })
    .catch(async (err) => {
      const text = await page.locator("main").innerText();
      throw new Error(
        `a receipt of 10 MiB was not taken by ${base}. Page text: ${text.slice(0, 400)}`,
        { cause: err },
      );
    });
  console.log("upload check: 10 MiB taken, 10 MiB + 1 byte refused");
} finally {
  await browser.close();
}
