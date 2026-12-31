// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useCallback, useState } from "react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({ rate: vi.fn() }));
vi.mock("@/app/(app)/invoices/sale-actions", () => ({ getSaleRate: h.rate }));

import { SaleRateField } from "@/app/(app)/documents/sale-rate-field";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the exchange rate field of the sale form", () => {
  function field(
    overrides: Partial<Parameters<typeof SaleRateField>[0]> = {},
    onFill = vi.fn(),
    onType = vi.fn(),
  ) {
    const view = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleRateField
          currency="USD"
          base="EUR"
          date="2026-12-01"
          value=""
          touched={false}
          onFill={onFill}
          onType={onType}
          {...overrides}
        />
      </NextIntlClientProvider>,
    );
    return { view, onFill, onType };
  }

  it("renders nothing and looks nothing up when currency equals base", () => {
    const { view } = field({ currency: "EUR", base: "EUR" });
    expect(view.container.firstChild).toBeNull();
    expect(h.rate).not.toHaveBeenCalled();
  });

  it("fills the looked-up rate and shows the label", async () => {
    h.rate.mockResolvedValue({ ok: true, data: { rate: "0.92000000" } });
    const { onFill } = field();
    await vi.waitFor(() => expect(onFill).toHaveBeenCalledWith("0.92000000"), {
      timeout: 1000,
    });
    expect(h.rate).toHaveBeenCalledWith({
      currency: "USD",
      date: "2026-12-01",
    });
    expect(screen.getByText("Exchange rate (1 USD in EUR)")).toBeTruthy();
  });

  it("does not look anything up when the rate was touched", () => {
    field({ touched: true });
    expect(h.rate).not.toHaveBeenCalled();
  });

  it("reports a missing rate with an alert", async () => {
    h.rate.mockResolvedValue({
      ok: false,
      error: {
        code: "invalid_state",
        message: "",
        issues: [{ path: "reason", message: "exchange_rate_required" }],
      },
    });
    const { onFill } = field();
    await vi.waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), {
      timeout: 1000,
    });
    expect(onFill).toHaveBeenCalledWith("");
    expect(screen.getByRole("alert").textContent).toBe(
      "There is no exchange rate for this date. Pick another date or try again later.",
    );
  });

  it("ignores a slow answer for another currency", async () => {
    let resolveSlow: (r: {
      ok: true;
      data: { rate: string };
    }) => void = () => {};
    h.rate
      .mockImplementationOnce(
        () =>
          new Promise<{ ok: true; data: { rate: string } }>((resolve) => {
            resolveSlow = resolve;
          }),
      )
      .mockResolvedValue({ ok: true, data: { rate: "1.17000000" } });
    const onFill = vi.fn();
    const { view, onType } = field({}, onFill);
    view.rerender(
      <NextIntlClientProvider locale="en" messages={en}>
        <SaleRateField
          currency="GBP"
          base="EUR"
          date="2026-12-01"
          value=""
          touched={false}
          onFill={onFill}
          onType={onType}
        />
      </NextIntlClientProvider>,
    );
    await vi.waitFor(() => expect(onFill).toHaveBeenCalledWith("1.17000000"), {
      timeout: 1000,
    });
    resolveSlow({ ok: true, data: { rate: "0.92000000" } });
    await vi.waitFor(() => expect(onFill).toHaveBeenCalledTimes(3), {
      timeout: 1000,
    });
    expect(onFill).not.toHaveBeenCalledWith("0.92000000");
  });

  it("reports what the user typed", () => {
    const { onType } = field();
    fireEvent.change(screen.getByLabelText("Exchange rate (1 USD in EUR)"), {
      target: { value: "0.95" },
    });
    expect(onType).toHaveBeenCalledWith("0.95");
  });

  it("shows the given error and marks the input invalid", () => {
    field({ error: "Bad rate" });
    expect(screen.getByRole("alert").textContent).toBe("Bad rate");
    expect(
      screen
        .getByLabelText("Exchange rate (1 USD in EUR)")
        .getAttribute("aria-invalid"),
    ).toBe("true");
  });

  it("empties the field before each lookup", async () => {
    h.rate.mockReturnValue(new Promise(() => {}));
    const { onFill } = field();
    await vi.waitFor(() => expect(onFill).toHaveBeenCalledWith(""), {
      timeout: 1000,
    });
    expect(onFill).toHaveBeenCalledTimes(1);
  });

  it("drops its error once the user types", async () => {
    h.rate.mockResolvedValue({
      ok: false,
      error: {
        code: "invalid_state",
        message: "",
        issues: [{ path: "reason", message: "exchange_rate_required" }],
      },
    });
    const { onType } = field();
    await vi.waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), {
      timeout: 1000,
    });
    fireEvent.change(screen.getByLabelText("Exchange rate (1 USD in EUR)"), {
      target: { value: "0.95" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen
        .getByLabelText("Exchange rate (1 USD in EUR)")
        .getAttribute("aria-invalid"),
    ).toBeNull();
    expect(onType).toHaveBeenCalledWith("0.95");
  });

  it("reads a decimal comma as a dot", () => {
    const { onType } = field();
    fireEvent.change(screen.getByLabelText("Exchange rate (1 USD in EUR)"), {
      target: { value: "0,95" },
    });
    expect(onType).toHaveBeenCalledWith("0.95");
  });

  it("reports a lookup that throws", async () => {
    h.rate.mockRejectedValue(new Error("boom"));
    field();
    await vi.waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), {
      timeout: 1000,
    });
    expect(screen.getByRole("alert").textContent).toBe(en.saleErrors.generic);
  });
});

// The harness holds the state as the sale, quote and bill forms do.
function Held() {
  const [value, setValue] = useState("");
  const [touched, setTouched] = useState(false);
  const fill = useCallback((rate: string) => setValue(rate), []);
  return (
    <SaleRateField
      currency="USD"
      base="EUR"
      date="2026-12-01"
      value={value}
      touched={touched}
      onFill={fill}
      onType={(rate) => {
        setTouched(true);
        setValue(rate);
      }}
    />
  );
}

it("keeps a rate typed before the looked-up one arrives", async () => {
  let answer!: (a: unknown) => void;
  h.rate.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  );
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <Held />
    </NextIntlClientProvider>,
  );
  const field = screen.getByLabelText(
    "Exchange rate (1 USD in EUR)",
  ) as HTMLInputElement;
  fireEvent.change(field, { target: { value: "0.95" } });
  await act(async () => answer({ ok: true, data: { rate: "0.94366" } }));

  expect(field.value).toBe("0.95");
});
