import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady, waitForHydration } from "./fixtures";
import { chooseSelectOption } from "./helpers";

// The mailbox settings page, with no mail server. CI runs a real worker, so
// the spec never saves an account that is switched on and never presses Test
// connection with a host that would be contacted: a public IP literal needs
// no DNS, and the account stays paused until it is disconnected.

test.describe.configure({ mode: "serial" });

const PUBLIC_HOST = "8.8.8.8";
const PASSWORD = "e2e-Secret-pass-7731";
const USER = "robot@acme-books.test";

let page: Page;
const bodies: string[] = [];

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await signUp(page);
  page.on("response", async (res) => {
    if (res.request().method() !== "POST") return;
    bodies.push(await res.text().catch(() => ""));
  });
});

test.afterAll(async () => {
  await page.close();
});

const field = (name: string) => page.getByLabel(name, { exact: true });
// The settings layout renders the page twice (desktop and phone), one hidden.
// Text that does not change with the form exists in both copies.
const provider = () => page.getByRole("combobox", { name: "Mail provider" });

test("the page says what is read, kept and sent", async () => {
  await goReady(page, "/settings/integrations/mailbox");
  const privacy = page.getByRole("region", {
    name: "What is read, kept and sent",
  });
  await expect(
    privacy.getByText(/Only the folder you choose is read/),
  ).toBeVisible();
  await expect(privacy.getByText(/opened read-only/)).toBeVisible();
  await expect(
    privacy.getByText(/Mail text, subjects and senders are not kept/),
  ).toBeVisible();
  await expect(privacy.getByText(/What goes to the AI provider/)).toBeVisible();
});

test("a preset fills the server, port and security", async () => {
  await goReady(page, "/settings/integrations/mailbox");
  await expect(
    page.getByRole("heading", { name: "Invoice mailbox" }),
  ).toBeVisible();
  await chooseSelectOption(page, provider(), "Fastmail");
  await expect(field("Server")).toHaveValue("imap.fastmail.com");
  await expect(field("Port")).toHaveValue("993");
  await expect(
    page.getByText(/app password for this connection/),
  ).toBeVisible();
});

test("a private host is refused with its own text", async () => {
  await goReady(page, "/settings/integrations/mailbox");
  await chooseSelectOption(page, provider(), "Other (IMAP)");
  await field("Server").fill("127.0.0.1");
  await field("User name").fill(USER);
  await field("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText(/address is on a private network/)).toBeVisible();
});

test("a non-standard port is refused before any connection", async () => {
  await goReady(page, "/settings/integrations/mailbox");
  await chooseSelectOption(page, provider(), "Other (IMAP)");
  await field("Server").fill(PUBLIC_HOST);
  await field("Port").fill("1143");
  await field("User name").fill(USER);
  await field("Password").fill(PASSWORD);
  await page.getByRole("switch", { name: "Read this mailbox" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Use port 993 with SSL\/TLS/)).toBeVisible();
});

test("saved paused: the password never comes back", async () => {
  await goReady(page, "/settings/integrations/mailbox");
  await chooseSelectOption(page, provider(), "Other (IMAP)");
  await field("Server").fill(PUBLIC_HOST);
  await field("User name").fill(USER);
  await field("Password").fill(PASSWORD);
  await expect(
    page.getByText(/may hold mail that is not about invoices/).first(),
  ).toBeVisible();
  const reading = page.getByRole("switch", { name: "Read this mailbox" });
  await reading.click();
  await expect(reading).not.toBeChecked();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Mailbox saved")).toBeVisible();

  await page.reload();
  await waitForHydration(page);
  await expect(field("Server")).toHaveValue(PUBLIC_HOST);
  await expect(field("Password")).toHaveValue("");
  // A saved mailbox has no switch: Pause and Resume own the flag.
  await expect(page.getByRole("switch")).toHaveCount(0);
  await expect(page.getByText(/Reading is paused/).first()).toBeVisible();
  expect(await page.content()).not.toContain(PASSWORD);
  expect(bodies.some((b) => b.includes(PASSWORD))).toBe(false);
});

test("a paused mailbox offers Resume and cannot be read now", async () => {
  await goReady(page, "/settings/integrations/mailbox");
  await expect(page.getByText(/Reading is paused/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Read now" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Re-read the folder" }),
  ).toBeDisabled();
});

test("the list card shows the account as paused", async () => {
  await goReady(page, "/settings/integrations");
  await expect(
    page.getByRole("link", { name: /Invoice mailbox/ }),
  ).toContainText("Paused");
});

test("a changed server needs the password again, and nothing changes", async () => {
  await goReady(page, "/settings/integrations/mailbox");
  await field("Server").fill("1.1.1.1");
  await expect(page.getByText(/Enter the password again/)).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByText(/Enter the password\. The saved one/),
  ).toBeVisible();
  await page.reload();
  await waitForHydration(page);
  await expect(field("Server")).toHaveValue(PUBLIC_HOST);
});

test("disconnect asks first, then returns to the empty state", async () => {
  await goReady(page, "/settings/integrations/mailbox");
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Disconnect this mailbox?")).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Disconnect" })
    .click();
  await expect(page.getByText("Mailbox disconnected")).toBeVisible();
  await page.reload();
  await waitForHydration(page);
  await expect(page.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
  await expect(provider()).toContainText("Gmail");
});
