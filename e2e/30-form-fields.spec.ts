import { test, expect, type Page } from "@playwright/test";
import { registerTestUser, loginTestUser, createContact } from "./helpers";

// Characterisation spec for the shared form field helpers (#350). It must
// pass on `main` before the refactor and stay green after it. Markers, hints,
// messages and computed styles are checked on the contact, product, company
// settings and account settings forms.

test.describe.configure({ mode: "serial" });

const RUN = Date.now().toString(36);
const CONTACT_NAME = `Field Check ${RUN}`;
const PRODUCT_NAME = `Field Product ${RUN}`;

interface Probes {
  onSurface: string;
  onSurfaceVariantHint: string;
  inputBackground: string;
}

interface FormTarget {
  name: string;
  path: string;
  /** Locator for the label whose styles are checked. */
  label: string;
  /** Locator for the input whose styles are checked. */
  input: string;
  /** Locator for a section heading, when the form uses `SectionHeading`. */
  heading?: string;
  /** Locator for a hint paragraph, when the form shows one. */
  hint?: string;
}

const FORMS: FormTarget[] = [
  {
    name: "contact",
    path: "/contacts/new",
    label: 'form label:has-text("Company")',
    input: 'form input[name="company"]',
    heading: "form h3",
  },
  {
    name: "product",
    path: "/products/new",
    label: 'form label:has-text("Name")',
    input: 'form input[name="name"]',
    heading: "form h3",
    hint: 'form p:has-text("Leave empty to use the country default")',
  },
  {
    name: "company settings",
    path: "/settings/organisation",
    label: 'form label:has-text("Company name")',
    input: 'form input[name="name"]',
    heading: "form h3",
  },
  {
    name: "account settings",
    path: "/settings/account",
    label: 'form label:has-text("Full name")',
    input: 'form input[name="name"]',
    hint: 'form p:has-text("Changing your email requires verification")',
  },
];

/**
 * Reads computed styles for the label, input, heading and hint of one form.
 * Colours are compared with probe elements that carry the design-token
 * classes, so the expected values follow the active theme.
 */
async function readStyles(page: Page, form: FormTarget, theme: string) {
  return page.evaluate(
    ({ form, theme }) => {
      const noMotion = document.createElement("style");
      noMotion.textContent = "*,*::before,*::after{transition:none !important}";
      document.head.appendChild(noMotion);
      document.documentElement.classList.toggle("dark", theme === "dark");

      const probe = (className: string, prop: "color" | "backgroundColor") => {
        const el = document.createElement("div");
        el.className = className;
        document.body.appendChild(el);
        const value = getComputedStyle(el)[prop];
        el.remove();
        return value;
      };
      const probes = {
        onSurface: probe("text-on-surface", "color"),
        onSurfaceVariantHint: probe("text-on-surface-variant/70", "color"),
        inputBackground: probe(
          "bg-surface-container-lowest",
          "backgroundColor",
        ),
      };

      // Settings pages render twice (desktop and mobile copies); use the
      // copy that is shown.
      const shown = (selector: string) => {
        const m = selector.match(/^(.*):has-text\("(.*)"\)$/);
        const base = m ? m[1] : selector;
        const text = m ? m[2] : null;
        return Array.from(document.querySelectorAll<HTMLElement>(base)).find(
          (el) =>
            el.getClientRects().length > 0 &&
            (!text || (el.textContent ?? "").includes(text)),
        ) as HTMLElement;
      };
      const label = shown(form.label);
      const input = shown(form.input);
      const heading = form.heading ? shown(form.heading) : null;
      const hint = form.hint ? shown(form.hint) : null;
      const ls = getComputedStyle(label);
      const is = getComputedStyle(input);
      const lr = label.getBoundingClientRect();
      const ir = input.getBoundingClientRect();
      const hs = heading ? getComputedStyle(heading) : null;
      const ps = hint ? getComputedStyle(hint) : null;
      return {
        probes,
        label: {
          display: ls.display,
          fontSize: ls.fontSize,
          fontWeight: ls.fontWeight,
          lineHeight: ls.lineHeight,
          userSelect: ls.userSelect,
          color: ls.color,
          height: lr.height,
        },
        input: {
          height: is.height,
          borderRadius: is.borderTopLeftRadius,
          paddingLeft: is.paddingLeft,
          paddingTop: is.paddingTop,
          fontSize: is.fontSize,
          borderTopStyle: is.borderTopStyle,
          color: is.color,
          backgroundColor: is.backgroundColor,
          gapBelowLabel: ir.top - lr.bottom,
        },
        heading: hs && {
          fontSize: hs.fontSize,
          fontWeight: hs.fontWeight,
          marginBottom: hs.marginBottom,
          color: hs.color,
        },
        hint: ps && { fontSize: ps.fontSize, color: ps.color },
      };
    },
    { form, theme },
  );
}

test.describe("Form fields", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("contact form marks type and company as required and shows the hint", async () => {
    await page.goto("/contacts/new");
    const form = page.locator("form");
    await expect(form.locator('input[name="company"]')).toBeVisible();
    await expect(form.locator("label span.text-tertiary")).toHaveCount(2);
    await expect(form.locator('label:has-text("Type")').first()).toContainText(
      "*",
    );
    await expect(
      form.locator('label:has-text("Company")').first(),
    ).toContainText("*");
    await expect(
      form.locator('label:has-text("First name")').first(),
    ).not.toContainText("*");
    await expect(page.getByRole("note")).toContainText(/required/i);
  });

  test("product form marks name and unit price as required and shows hints", async () => {
    await page.goto("/products/new");
    const form = page.locator("form");
    await expect(form.locator('input[name="name"]')).toBeVisible();
    await expect(form.locator("label span.text-tertiary")).toHaveCount(2);
    await expect(form.locator('label:has-text("Name")').first()).toContainText(
      "*",
    );
    await expect(
      form.locator('label:has-text("Unit price")').first(),
    ).toContainText("*");
    await expect(page.getByRole("note")).toContainText(/required/i);
    await expect(
      page.getByText("Leave empty to use the country default"),
    ).toBeVisible();
  });

  test("company settings form has no asterisks and no required hint", async () => {
    await page.goto("/settings/organisation");
    // The settings layout renders its children twice (desktop and mobile
    // copies), so only look at the visible form.
    const form = page.locator("form:visible").filter({
      has: page.locator('input[name="name"]'),
    });
    await expect(form.locator('input[name="name"]')).toBeVisible();
    await expect(form.locator("label")).not.toHaveCount(0);
    await expect(form.locator("label span.text-tertiary")).toHaveCount(0);
    await expect(form.getByRole("note")).toHaveCount(0);
  });

  test("empty contact submit shows the error banner and stays on the page", async () => {
    await page.goto("/contacts/new");
    await expect(page.locator('form input[name="company"]')).toBeVisible();
    await page
      .getByRole("button", { name: "Add Contact", exact: true })
      .click();
    const banner = page.locator('div[class*="bg-destructive/10"]');
    await expect(banner).toBeVisible();
    await expect(banner).not.toHaveText("");
    expect(page.url()).toContain("/contacts/new");
  });

  test("edit and save a contact shows the saved message", async () => {
    await createContact(page, {
      company: CONTACT_NAME,
      email: "before@field-check.test",
    });
    await page.getByRole("link", { name: CONTACT_NAME }).click();
    await page.waitForURL("**/contacts/**");
    await expect(
      page.getByRole("heading", { name: "Edit Contact" }),
    ).toBeVisible();
    await page.locator('input[name="email"]').fill("after@field-check.test");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Contact saved successfully")).toBeVisible();
    await page.reload();
    await expect(page.locator('input[name="email"]')).toHaveValue(
      "after@field-check.test",
    );
  });

  test("edit and save a product shows the saved message", async () => {
    await page.goto("/products/new");
    await page.locator('input[name="name"]').fill(PRODUCT_NAME);
    await page.getByLabel("Unit price", { exact: true }).fill("12");
    await page
      .getByRole("button", { name: "Add Product", exact: true })
      .click();
    await page.waitForURL("**/products", { timeout: 10000 });
    await page.getByRole("link", { name: PRODUCT_NAME }).click();
    await page.waitForURL("**/products/**");
    await expect(
      page.getByRole("heading", { name: "Edit Product" }),
    ).toBeVisible();
    await page
      .locator('textarea[name="description"]')
      .fill("Edited by the form fields spec");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Product saved successfully")).toBeVisible();
    await page.reload();
    await expect(page.locator('textarea[name="description"]')).toHaveValue(
      "Edited by the form fields spec",
    );
  });

  test("account profile save shows the saved message", async () => {
    await page.goto("/settings/account");
    await expect(page.locator('form:visible input[name="name"]')).toBeVisible();
    // Save without changing the name so other specs keep the user they expect.
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Profile updated")).toBeVisible();
  });

  test("account password change with a wrong password shows the error", async () => {
    await page.goto("/settings/account");
    await page
      .locator('input[name="currentPassword"]:visible')
      .fill("Definitely-Wrong-1!");
    await page
      .locator('input[name="newPassword"]:visible')
      .fill("Another-Pass-2!");
    await page
      .locator('input[name="confirmPassword"]:visible')
      .fill("Another-Pass-2!");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByText("Current password is incorrect")).toBeVisible();
  });

  for (const theme of ["dark", "light"] as const) {
    for (const form of FORMS) {
      test(`${form.name} form styles in ${theme} theme`, async () => {
        await page.goto(form.path);
        await expect(
          page.locator(form.input + ":visible").first(),
        ).toBeVisible();
        const s = await readStyles(page, form, theme);

        // Label: block, 14px medium, 20px line, text selectable, on-surface.
        expect(s.label.display).toBe("block");
        expect(s.label.fontSize).toBe("14px");
        expect(s.label.fontWeight).toBe("500");
        expect(s.label.lineHeight).toBe("20px");
        expect(s.label.height).toBe(20);
        expect(s.label.userSelect).not.toBe("none");
        expect(s.label.color).toBe(s.probes.onSurface);

        // Input: 48px tall, 14px radius, 16px side padding, no border.
        expect(s.input.height).toBe("48px");
        expect(s.input.borderRadius).toBe("14px");
        expect(s.input.paddingLeft).toBe("16px");
        expect(s.input.paddingTop).toBe("0px");
        expect(s.input.fontSize).toBe("14px");
        expect(s.input.borderTopStyle).toBe("none");
        expect(s.input.color).toBe(s.probes.onSurface);
        expect(s.input.backgroundColor).toBe(s.probes.inputBackground);
        // space-y-1.5 between the label and the input.
        expect(s.input.gapBelowLabel).toBe(6);

        if (s.heading) {
          expect(s.heading.fontSize).toBe("18px");
          expect(s.heading.fontWeight).toBe("700");
          expect(s.heading.marginBottom).toBe("16px");
          expect(s.heading.color).toBe(s.probes.onSurface);
        }
        if (form.hint) {
          expect(s.hint?.fontSize).toBe("12px");
          expect(s.hint?.color).toBe(s.probes.onSurfaceVariantHint);
        }
      });
    }
  }
});
