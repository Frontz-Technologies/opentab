// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { AiConfirmation } from "../components/ai/ai-confirmation";
import type { LoadContact } from "../components/ai/use-card-contact";
import type { LoadDraft } from "../components/ai/use-draft-preview";

vi.mock("@/app/(app)/contacts/actions", () => ({ getContactForCard: vi.fn() }));
vi.mock("@/app/(app)/invoices/draft-card-actions", () => ({
  previewDraftForCard: vi.fn(async () => ({ ok: false })),
}));

/** What the server says the draft will be saved with. */
const preview = (over = {}) =>
  vi.fn(async () => ({
    ok: true as const,
    data: {
      dueDate: "2026-05-13",
      currency: "USD",
      baseCurrency: "EUR",
      exchangeRate: "0.912345",
      netTotal: "1000.00",
      vatTotal: "240.00",
      total: "1240.00",
      ...over,
    },
  })) as unknown as LoadDraft;

const invoiceInput = {
  contactId: "c-1",
  contactName: "Name From The Model",
  issueDate: "2026-04-13",
  items: [],
};
const stored = (over = {}) =>
  vi.fn(async () => ({
    ok: true as const,
    data: {
      name: "Stored Ltd",
      city: "Athens",
      taxIdEnd: "2333",
      ...over,
    },
  })) as unknown as LoadContact;
const approve = () =>
  screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement;
const reject = () =>
  screen.getByRole("button", { name: "Reject" }) as HTMLButtonElement;

function renderCard(
  props: Partial<React.ComponentProps<typeof AiConfirmation>> = {},
) {
  const onRespond = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AiConfirmation
        toolName="createDraftInvoice"
        input={invoiceInput}
        loadContact={stored()}
        loadDraft={preview()}
        onRespond={onRespond}
        {...props}
      />
    </NextIntlClientProvider>,
  );
  return onRespond;
}

describe("AiConfirmation", () => {
  it("shows the details built from the tool input", () => {
    renderCard();

    expect(screen.getByText("Create draft invoice")).toBeTruthy();
    expect(screen.getByText("Issue date: 2026-04-13")).toBeTruthy();
  });

  it("is a group named by its title", () => {
    renderCard();
    expect(
      screen.getByRole("group", { name: "Create draft invoice" }),
    ).toBeTruthy();
  });

  it("calls onRespond(true) on Approve", async () => {
    const onRespond = renderCard();
    await waitFor(() => expect(approve().disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("calls onRespond(false) on Reject", () => {
    const onRespond = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("disables both buttons when disabled", () => {
    renderCard({ disabled: true });

    const approve = screen.getByRole("button", {
      name: "Approve",
    }) as HTMLButtonElement;
    const reject = screen.getByRole("button", {
      name: "Reject",
    }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(reject.disabled).toBe(true);
  });
});

describe("AiConfirmation: the contact behind the card", () => {
  const invoice = (loadContact: LoadContact) =>
    renderCard({
      toolName: "createDraftInvoice",
      input: invoiceInput,
      loadContact,
    });

  const lines = () =>
    Array.from(
      document.querySelectorAll('[role="group"] > ul:not(:last-of-type) > li'),
    ).map((li) => li.textContent);

  it("shows the stored name, then city and tax number end on a second line", async () => {
    const load = stored();
    invoice(load);
    await screen.findByText("Stored Ltd");
    expect(lines()).toContain("Contact: Stored Ltd");
    expect(lines()).toContain("Athens, tax number ending 2333");
    expect(load).toHaveBeenCalledWith("c-1");
    expect(document.body.textContent).not.toMatch(/c-1|Name From The Model/);
    await waitFor(() => expect(approve().disabled).toBe(false));
  });

  it("shows what the contact has, and no second line when it has neither", async () => {
    invoice(stored({ taxIdEnd: null }));
    await screen.findByText("Stored Ltd");
    expect(lines()).toContain("Athens");
    cleanup();
    invoice(stored({ city: null, taxIdEnd: null }));
    await screen.findByText("Stored Ltd");
    expect(lines()).toEqual(["Contact: Stored Ltd", "Issue date: 2026-04-13"]);
  });

  it("puts the name and the city in <bdi>", async () => {
    invoice(stored({ name: "\u05e9\u05dc\u05d5\u05dd Ltd" }));
    const name = await screen.findByText("\u05e9\u05dc\u05d5\u05dd Ltd");
    expect(name.tagName).toBe("BDI");
    expect(screen.getByText("Athens").tagName).toBe("BDI");
  });

  it("says so when the name is empty after cleaning", async () => {
    invoice(stored({ name: null }));
    expect(await screen.findByText("Unnamed contact")).toBeTruthy();
  });

  it("keeps Approve off while loading, and Reject on", () => {
    invoice(vi.fn(() => new Promise(() => {})) as unknown as LoadContact);
    expect(approve().disabled).toBe(true);
    expect(reject().disabled).toBe(false);
    expect(screen.getByRole("status").textContent).toBe(
      "Checking the contact...",
    );
  });

  it("keeps Approve off when the contact is not found, with a reason", async () => {
    invoice(
      vi.fn(async () => ({
        ok: false,
        error: { code: "not_found" },
      })) as unknown as LoadContact,
    );
    expect((await screen.findByRole("status")).textContent).toMatch(
      /no longer exists or is not in your organisation/,
    );
    expect(approve().disabled).toBe(true);
    expect(reject().disabled).toBe(false);
  });

  it("keeps Approve off when the request fails or is refused, with a reason", async () => {
    invoice(
      vi.fn(async () => {
        throw new Error("offline");
      }) as unknown as LoadContact,
    );
    expect((await screen.findByRole("status")).textContent).toMatch(
      /could not be checked/,
    );
    expect(approve().disabled).toBe(true);
  });

  it("offers Retry when loading fails, and loads again", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        ok: true,
        data: { name: "Stored Ltd", city: null, taxIdEnd: null },
      }) as unknown as LoadContact;
    invoice(load);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await screen.findByText("Stored Ltd");
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await waitFor(() => expect(approve().disabled).toBe(false));
  });

  it("treats any error code but not_found as a failed check, not a missing contact", async () => {
    invoice(
      vi.fn(async () => ({
        ok: false,
        error: { code: "forbidden" },
      })) as unknown as LoadContact,
    );
    expect((await screen.findByRole("status")).textContent).toMatch(
      /could not be checked/,
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("drops the old name at once when the card gets another contact id", async () => {
    const load = vi.fn(async (id: string) => ({
      ok: true as const,
      data: {
        name: id === "c-1" ? "First Ltd" : "Second Ltd",
        city: null,
        taxIdEnd: null,
      },
    })) as unknown as LoadContact;
    const ui = (id: string) => (
      <NextIntlClientProvider locale="en" messages={en}>
        <AiConfirmation
          toolName="createDraftInvoice"
          input={{ ...invoiceInput, contactId: id }}
          onRespond={vi.fn()}
          loadContact={load}
        />
      </NextIntlClientProvider>
    );
    const { rerender } = render(ui("c-1"));
    await screen.findByText("First Ltd");
    rerender(ui("c-2"));
    expect(screen.queryByText("First Ltd")).toBeNull();
    expect(approve().disabled).toBe(true);
    await screen.findByText("Second Ltd");
  });

  it("offers no Retry when the contact is not found", async () => {
    invoice(
      vi.fn(async () => ({
        ok: false,
        error: { code: "not_found" },
      })) as unknown as LoadContact,
    );
    await screen.findByRole("status");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("keeps Approve off when name, city and tax number are all empty", async () => {
    invoice(stored({ name: null, city: null, taxIdEnd: null }));
    expect((await screen.findByRole("status")).textContent).toMatch(
      /no name, city or tax number/,
    );
    expect(approve().disabled).toBe(true);
    expect(reject().disabled).toBe(false);
  });

  it("keeps Approve on when only the city is left", async () => {
    invoice(stored({ name: null, taxIdEnd: null }));
    await screen.findByText("Athens");
    expect(approve().disabled).toBe(false);
  });

  it("keeps Approve off for an invoice with no contact id, without a request", () => {
    const load = stored();
    renderCard({
      toolName: "createDraftInvoice",
      input: { ...invoiceInput, contactId: "" },
      loadContact: load,
    });
    expect(screen.getByRole("status").textContent).toMatch(/no longer exists/);
    expect(approve().disabled).toBe(true);
    expect(load).not.toHaveBeenCalled();
  });

  it("stays off when the whole card is disabled", async () => {
    invoice(stored());
    await screen.findByText("Stored Ltd");
    cleanup();
    renderCard({
      toolName: "createDraftInvoice",
      input: invoiceInput,
      loadContact: stored(),
      disabled: true,
    });
    await screen.findByText("Stored Ltd");
    expect(approve().disabled).toBe(true);
  });
});

describe("AiConfirmation: what the draft will be saved with", () => {
  const shown = () => document.body.textContent ?? "";

  it("shows the due date, the rate and the totals before Approve", async () => {
    cleanup();
    renderCard();

    await waitFor(() => expect(approve().disabled).toBe(false));
    expect(shown()).toContain("Due date: 2026-05-13");
    expect(shown()).toContain("Exchange rate: 1 USD = 0,912345 EUR");
    expect(shown()).toMatch(/Net.*1\.000,00/);
    expect(shown()).toMatch(/VAT.*240,00/);
    expect(shown()).toMatch(/Total.*1\.240,00/);
  });

  it("keeps Approve off while the figures are not there", async () => {
    cleanup();
    renderCard({
      loadDraft: vi.fn(async () => ({ ok: false as const })),
    });

    await waitFor(() =>
      expect(shown()).toContain("The totals could not be worked out"),
    );
    expect(approve().disabled).toBe(true);
    expect(reject().disabled).toBe(false);
  });
});
