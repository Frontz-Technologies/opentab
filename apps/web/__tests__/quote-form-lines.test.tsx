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
import { createTestDb } from "@opentab/db/test-utils";
import { organisations, contacts, quotes } from "@opentab/db/schema";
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

import * as actions from "../app/(app)/quotes/actions";
import { QuoteForm } from "../app/(app)/quotes/new/quote-form";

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

describe("new quote form", () => {
  let teardown: () => Promise<void>;
  let contact: typeof contacts.$inferSelect;
  let create: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-qf-951", countryCode: "GR" })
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
      },
    });
    create = vi.spyOn(actions, "createQuote");
  });

  afterEach(() => {
    cleanup();
    create.mockClear();
  });
  afterAll(async () => {
    await teardown();
  });

  async function fillFirstLine(
    qty: string,
    price: string,
    today = "2026-03-10",
  ) {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <QuoteForm
          contacts={[{ ...contact, vatNumber: null }]}
          products={[]}
          defaultCurrency="EUR"
          defaultTaxRate="24"
          today={today}
        />
      </NextIntlClientProvider>,
    );
    await act(async () => fireEvent.click(screen.getByRole("combobox")));
    await act(async () =>
      fireEvent.click(await screen.findByRole("option", { name: "Acme Ltd" })),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Add item" })),
    );
    fireEvent.change(screen.getByPlaceholderText("Item"), {
      target: { value: "Paper" },
    });
    fireEvent.change(screen.getByLabelText("Qty"), { target: { value: qty } });
    fireEvent.change(screen.getByLabelText("Unit price"), {
      target: { value: price },
    });
  }

  const save = () =>
    act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /^Save/ })),
    );

  it("refuses an empty quantity at the line and does not save", async () => {
    await fillFirstLine("", "100");
    await save();

    expect(create).not.toHaveBeenCalled();
    const qty = screen.getByLabelText("Qty");
    expect(qty.getAttribute("aria-invalid")).toBe("true");
    expect(qty.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.activeElement).toBe(qty);
    expect(screen.getByText(en.lineItems.quantity)).toBeTruthy();
  });

  it("refuses an empty price and moves the focus to it", async () => {
    await fillFirstLine("2", "");
    await save();

    expect(create).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText("Unit price"));
  });

  it("names a blank issue date, even when a line is wrong too", async () => {
    await fillFirstLine("", "100", "");
    await save();

    expect(create).not.toHaveBeenCalled();
    expect(screen.getByText(en.invoices.issueDateRequired)).toBeTruthy();
    const date = screen.getByRole("button", { name: en.quotes.issueDate });
    expect(date.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(date);
  });

  it("names a blank issue date when it is the only thing wrong", async () => {
    await fillFirstLine("2", "100", "");
    await save();

    expect(create).not.toHaveBeenCalled();
    expect(screen.getByText(en.invoices.issueDateRequired)).toBeTruthy();
    const date = screen.getByRole("button", { name: en.quotes.issueDate });
    expect(date.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(date);
  });

  it("shows the total that is saved", async () => {
    await fillFirstLine("3", "33.33");
    const shown = screen
      .getAllByText(/\d+[.,]\d{2}/)
      .map((el) => (el.textContent ?? "").replace(",", "."));
    await save();

    expect(create).toHaveBeenCalledTimes(1);
    const [saved] = await dbHolder.current.select().from(quotes);
    // 3 x 33.33 = 99.99, plus 24% = 24.00 (23.9976 rounded).
    expect(saved.total).toBe("123.99");
    expect(shown.join(" ")).toContain("123.99");
  });

  it("names a line whose total does not fit, and focuses it", async () => {
    await fillFirstLine("2", "5000000000.00");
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

  it("names the total when only the sum of the lines is too large", async () => {
    await fillFirstLine("1", "5500000000.00");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Add item" })),
    );
    fireEvent.change(screen.getAllByPlaceholderText("Item")[1], {
      target: { value: "More" },
    });
    fireEvent.change(screen.getAllByLabelText("Qty")[1], {
      target: { value: "1" },
    });
    fireEvent.change(screen.getAllByLabelText("Unit price")[1], {
      target: { value: "5500000000.00" },
    });
    await save();

    expect(create).not.toHaveBeenCalled();
    const message = screen.getByText(en.lineItems.total);
    expect(message.getAttribute("role")).toBe("alert");
    expect(screen.queryByText(en.lineItems.amount)).toBeNull();
  });

  it("saves a line that just fits", async () => {
    await fillFirstLine("1", "9999999999.99");
    await act(async () =>
      fireEvent.change(screen.getByLabelText("Tax %"), {
        target: { value: "0" },
      }),
    );
    await save();

    expect(create).toHaveBeenCalledTimes(1);
  });

  it("shows the same total for several small lines as it saves", async () => {
    // Two lines of 0.10 at 24%: tax 0.048 rounded once is 0.05, so 0.25
    // (rounding each line would give 0.24).
    await fillFirstLine("1", "0.10");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Add item" })),
    );
    fireEvent.change(screen.getAllByPlaceholderText("Item")[1], {
      target: { value: "More" },
    });
    fireEvent.change(screen.getAllByLabelText("Qty")[1], {
      target: { value: "1" },
    });
    fireEvent.change(screen.getAllByLabelText("Unit price")[1], {
      target: { value: "0.10" },
    });
    const shown = screen
      .getAllByText(/\d+[.,]\d{2}/)
      .map((el) => (el.textContent ?? "").replace(",", "."));
    await save();

    expect(create).toHaveBeenCalledTimes(1);
    const saved = (await dbHolder.current.select().from(quotes)).find(
      (q) => q.total === "0.25",
    );
    expect(saved?.taxAmount).toBe("0.05");
    expect(shown.join(" ")).toContain("0.25");
  });
});
