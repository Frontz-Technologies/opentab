// @vitest-environment jsdom
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  afterEach,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { createTestDb } from "@opentab/db/test-utils";
import { organisations, contacts, creditNotes } from "@opentab/db/schema";
import en from "../messages/en.json";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/country/submit-credit-note", () => ({
  submitCreditNoteThroughPlugins: vi.fn(),
}));

import * as actions from "../app/(app)/credit-notes/actions";
import { CreditNoteForm } from "../app/(app)/credit-notes/new/credit-note-form";

(
  Element.prototype as unknown as { scrollIntoView: () => void }
).scrollIntoView = () => {};
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

describe("new credit note form", () => {
  let teardown: () => Promise<void>;
  let contact: typeof contacts.$inferSelect;
  let create: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-cnf-951", countryCode: "GR" })
      .returning();
    [contact] = await ctx.db
      .insert(contacts)
      .values({
        orgId: org.id,
        type: "client",
        classification: "business",
        displayName: "Acme Ltd",
      })
      .returning();
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: {
        id: org.id,
        name: "Org",
        slug: "org",
        countryCode: "GR",
        defaultCurrency: "EUR",
        taxId: null,
      },
    });
    create = vi.spyOn(actions, "createCreditNote");
  });

  afterEach(() => {
    cleanup();
    create.mockClear();
  });
  afterAll(async () => {
    await teardown();
  });

  function renderForm(startRate: string, today = "2026-03-10") {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <CreditNoteForm
          contacts={[{ ...contact, vatNumber: null }]}
          defaultCurrency="EUR"
          prefilledInvoice={null}
          startRate={startRate}
          today={today}
        />
      </NextIntlClientProvider>,
    );
  }

  const name = (value: string) =>
    fireEvent.change(screen.getByPlaceholderText("Item"), {
      target: { value },
    });
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () =>
    act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /^Save/ })),
    );

  it("starts with one line and the rate it was given", () => {
    renderForm("13");
    expect((screen.getByLabelText("Tax %") as HTMLInputElement).value).toBe(
      "13",
    );
    expect(screen.getAllByLabelText("Qty")).toHaveLength(1);
  });

  it("refuses an empty rate at the line and moves the focus to it", async () => {
    renderForm("");
    name("Refund");
    await save();

    expect(create).not.toHaveBeenCalled();
    const rate = screen.getByLabelText("Tax %");
    expect(rate.getAttribute("aria-invalid")).toBe("true");
    expect(rate.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.activeElement).toBe(rate);
    expect(screen.getByText(en.lineItems.taxRate)).toBeTruthy();
  });

  it.each([
    ["Qty", en.lineItems.quantity],
    ["Unit price", en.lineItems.unitPrice],
  ])("refuses an empty %s at the line", async (label, message) => {
    renderForm("24");
    name("Refund");
    type(label, "");
    await save();

    expect(create).not.toHaveBeenCalled();
    const field = screen.getByLabelText(label);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    expect(screen.getByText(message)).toBeTruthy();
  });

  it("names a blank date, even when a line is wrong too", async () => {
    renderForm("", "");
    name("Refund");
    await save();

    expect(create).not.toHaveBeenCalled();
    expect(screen.getByText(en.invoices.issueDateRequired)).toBeTruthy();
    const date = screen.getByRole("button", {
      name: en.creditNotes.issueDate,
    });
    expect(date.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(date);
  });

  it("refuses a blank date alone and saves nothing", async () => {
    renderForm("24", "");
    name("Refund");
    await save();

    expect(create).not.toHaveBeenCalled();
    expect(screen.getByText(en.invoices.issueDateRequired)).toBeTruthy();
  });

  it("names the missing line when the only line is removed", async () => {
    renderForm("24");
    fireEvent.click(screen.getByRole("button", { name: /^Remove line 1/ }));
    await save();

    expect(create).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(en.invoices.itemRequired);
  });

  it("adds a line with the starting rate, not a fixed 24", () => {
    renderForm("");
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    const rates = screen.getAllByLabelText("Tax %") as HTMLInputElement[];
    expect(rates.map((r) => r.value)).toEqual(["", ""]);
  });

  it("refuses a rate over 100 and shows the message at the line", async () => {
    renderForm("1000");
    name("Refund");
    await save();

    expect(create).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Tax %").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(screen.getByText(en.lineItems.taxRate)).toBeTruthy();
  });

  it("shows the total that is saved", async () => {
    renderForm("24");
    name("Refund");
    type("Qty", "3");
    type("Unit price", "33.33");
    const shown = screen
      .getAllByText(/\d+[.,]\d{2}/)
      .map((el) => (el.textContent ?? "").replace(",", "."));
    await save();

    expect(create).toHaveBeenCalledTimes(1);
    const [saved] = await dbHolder.current.select().from(creditNotes);
    // 3 x 33.33 = 99.99, plus 24% = 23.9976 rounded to 24.00.
    expect(saved.total).toBe("123.99");
    expect(shown.join(" ")).toContain("123.99");
  });

  it("names a line whose total does not fit, and focuses it", async () => {
    renderForm("0");
    name("Refund");
    type("Qty", "2");
    type("Unit price", "5000000000.00");
    await save();

    expect(create).not.toHaveBeenCalled();
    const qty = screen.getByLabelText("Qty");
    const message = document.getElementById(
      qty.getAttribute("aria-describedby") as string,
    );
    expect(message?.textContent).toBe(en.lineItems.amount);
    expect(qty.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(qty);
  });

  it("names the line when the VAT added to it makes it too large", async () => {
    renderForm("100");
    name("Refund");
    type("Qty", "1");
    type("Unit price", "6000000000.00");
    await save();

    expect(create).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Qty").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(screen.getByText(en.lineItems.amount)).toBeTruthy();
  });

  it("saves a line that just fits", async () => {
    renderForm("0");
    name("Refund");
    type("Qty", "1");
    type("Unit price", "9999999999.99");
    await save();

    expect(create).toHaveBeenCalledTimes(1);
  });
});
