// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({ pay: vi.fn(), rate: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: h.refresh }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({
  recordInvoicePayment: h.pay,
  getSaleRate: h.rate,
}));

import { PaymentDialog } from "@/app/(app)/documents/payment-dialog";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function dialog(currencyCode = "EUR") {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <PaymentDialog
        id="11111111-1111-4111-8111-111111111111"
        openBalance="74.00"
        currencyCode={currencyCode}
        baseCurrency="EUR"
        today="2026-12-26"
        onClose={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
}
const input = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Record payment" }));
const keyOf = (call: number) => h.pay.mock.calls[call][1];
const refused = (
  reason: string,
  more: { path: string; message: string }[] = [],
) => ({
  ok: false as const,
  error: {
    code: "invalid_state" as const,
    message: "",
    issues: [{ path: "reason", message: reason }, ...more],
  },
});

describe("the repeat key of the payment dialog", () => {
  it("keeps one key for the same input sent again, also after a lost answer", async () => {
    dialog();
    h.pay
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValue({ ok: true });
    fireEvent.change(input("Amount"), { target: { value: "50.00" } });
    save();
    await screen.findByText(/No answer came back/);
    expect(h.refresh).toHaveBeenCalled();
    save();
    await vi.waitFor(() => expect(h.pay).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).toBe(keyOf(0));
    expect(h.pay.mock.calls[1][0]).toMatchObject({
      amount: "50.00",
      paidOn: "2026-12-26",
    });
  });

  it.each([
    ["a lost answer", () => Promise.reject(new Error("lost"))],
    [
      "a conflict, which can mean that it was saved",
      () => Promise.resolve(refused("changed_elsewhere")),
    ],
  ])("keeps the key for changed input after %s", async (_n, first) => {
    dialog();
    h.pay.mockImplementationOnce(first).mockResolvedValue({ ok: true });
    save();
    await screen.findByRole("alert");
    fireEvent.change(input("Amount"), { target: { value: "50.00" } });
    save();
    await vi.waitFor(() => expect(h.pay).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("takes a new key when the input changes after a refusal and in a new dialog", async () => {
    h.pay.mockResolvedValue(refused("exceeds_open_balance"));
    dialog();
    save();
    await vi.waitFor(() => expect(h.pay).toHaveBeenCalledTimes(1));
    fireEvent.change(input("Amount"), { target: { value: "50.00" } });
    save();
    await vi.waitFor(() => expect(h.pay).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).not.toBe(keyOf(0));
    cleanup();
    dialog();
    save();
    await vi.waitFor(() => expect(h.pay).toHaveBeenCalledTimes(3));
    expect(keyOf(2)).not.toBe(keyOf(0));
  });

  it("shows the refusal of the server and keeps the fields", async () => {
    h.pay.mockResolvedValue(
      refused("period_closed", [
        { path: "periodStart", message: "2026-11-01" },
        { path: "periodEnd", message: "2026-11-30" },
      ]),
    );
    dialog();
    fireEvent.change(input("Amount"), { target: { value: "10.00" } });
    save();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "01/11/2026 to 30/11/2026 is closed. Use a date outside it, or ask an owner or admin to reopen it in Settings, Periods.",
    );
    expect(input("Amount").value).toBe("10.00");
  });
});

describe("an amount with a decimal comma", () => {
  it("is sent with a point", async () => {
    h.pay.mockResolvedValue({ ok: true });
    dialog();
    fireEvent.change(input("Amount"), { target: { value: "50,00" } });
    save();
    await vi.waitFor(() => expect(h.pay).toHaveBeenCalled());
    expect(h.pay.mock.calls[0][0].amount).toBe("50.00");
  });
});

describe("an exchange rate with a decimal comma", () => {
  const typeRate = async (value: string) => {
    h.rate.mockResolvedValue({ ok: true, data: { rate: "1.08000000" } });
    dialog("USD");
    await vi.waitFor(() =>
      expect(input("Exchange rate").value).toBe("1.08000000"),
    );
    fireEvent.change(input("Exchange rate"), { target: { value } });
    save();
  };

  it("is shown with a point while it is typed", async () => {
    await typeRate("1,234");
    expect(input("Exchange rate").value).toBe("1.234");
  });

  it("is sent with a point", async () => {
    h.pay.mockResolvedValue({ ok: true });
    await typeRate("0,8");
    await vi.waitFor(() => expect(h.pay).toHaveBeenCalled());
    expect(h.pay.mock.calls[0][0].exchangeRate).toBe("0.8");
  });

  it("says that the rate is not a number, and does not save", async () => {
    await typeRate("0,8,1");
    expect(screen.getByRole("alert").textContent).toBe(
      en.saleErrors.rateInvalid,
    );
    expect(h.pay).not.toHaveBeenCalled();
  });
});

describe("a change elsewhere", () => {
  it("reloads the page and says that it shows the current state", async () => {
    h.pay.mockResolvedValue(refused("changed_elsewhere"));
    dialog();
    save();
    expect((await screen.findByRole("alert")).textContent).toBe(
      en.saleErrors.changedElsewhereShown,
    );
    expect(h.refresh).toHaveBeenCalled();
  });
});

describe("a foreign currency", () => {
  it("shows the rate of the day, editable, and sends it", async () => {
    h.rate.mockResolvedValue({ ok: true, data: { rate: "1.08000000" } });
    h.pay.mockResolvedValue({ ok: true });
    dialog("USD");
    await vi.waitFor(() =>
      expect(input("Exchange rate").value).toBe("1.08000000"),
    );
    expect(h.rate).toHaveBeenCalledWith({
      currency: "USD",
      date: "2026-12-26",
    });
    fireEvent.change(input("Exchange rate"), { target: { value: "1.1" } });
    save();
    await vi.waitFor(() => expect(h.pay).toHaveBeenCalled());
    expect(h.pay.mock.calls[0][0].exchangeRate).toBe("1.1");
  });

  it("says that none is known and does not save", async () => {
    h.rate.mockResolvedValue(refused("exchange_rate_required"));
    dialog("USD");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "no exchange rate",
    );
    save();
    expect(h.pay).not.toHaveBeenCalled();
  });
});

describe("a rate the person typed", () => {
  type Answer = Record<string, unknown>;
  /** The next lookup waits until the test answers it. */
  const held = () => {
    let answer!: (a: Answer) => void;
    h.rate.mockImplementationOnce(
      () => new Promise<Answer>((resolve) => (answer = resolve)),
    );
    return (a: Answer) => act(async () => answer(a));
  };
  const type = (label: string, value: string) =>
    fireEvent.change(input(label), { target: { value } });

  it.each([
    ["finds 0.94366", { ok: true, data: { rate: "0.94366" } }],
    ["finds none", refused("exchange_rate_required")],
  ])("stays when the lookup answers later and %s", async (_, answer) => {
    h.pay.mockResolvedValue({ ok: true });
    const answered = held();
    dialog("USD");
    type("Exchange rate", "0.95");
    await answered(answer);

    expect(input("Exchange rate").value).toBe("0.95");
    save();
    await vi.waitFor(() => expect(h.pay).toHaveBeenCalled());
    expect(h.pay.mock.calls[0][0].exchangeRate).toBe("0.95");
  });

  it("stays when the date changes afterwards", () => {
    h.rate.mockResolvedValue({ ok: true, data: { rate: "0.94366" } });
    dialog("USD");
    type("Exchange rate", "0.95");
    type("Payment date", "2026-12-20");

    expect(input("Exchange rate").value).toBe("0.95");
    expect(h.rate).toHaveBeenCalledTimes(1);
  });

  it("does not keep the old day's rate while the new one is looked up", async () => {
    const first = held();
    dialog("USD");
    await first({ ok: true, data: { rate: "0.94366" } });
    held();
    type("Payment date", "2026-12-20");

    expect(input("Exchange rate").value).toBe("");
  });
});
