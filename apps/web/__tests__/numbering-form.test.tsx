// @vitest-environment jsdom
import type { ReactNode } from "react";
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

vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange: (v: string) => void;
    children: ReactNode;
  }) => (
    <select
      aria-label="digitCount"
      value={value ?? ""}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const previewInvoiceNumbering = vi.hoisted(() => vi.fn());
vi.mock("../app/(app)/settings/numbering/actions", () => ({
  updateInvoiceNumbering: vi.fn(),
  previewInvoiceNumbering,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { NumberingForm } from "../app/(app)/settings/numbering/numbering-form";

// The stored format, and the first answer the page got for it.
const initial = {
  prefix: "INV-",
  digitCount: 4,
  includeYear: false,
  pattern: null,
  number: "INV-0058",
  counter: 58,
};

const answer = (number: string, counter: number) => ({
  ok: true as const,
  data: { number, counter },
});

const preview = () => screen.getByTestId("numbering-preview").textContent;
const prefixInput = () => screen.getByDisplayValue("INV-");

function form() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberingForm initial={initial} />
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  previewInvoiceNumbering.mockReset();
});

describe("the numbering form preview", () => {
  it("shows the first answer the page passed, and asks nothing on its own", async () => {
    vi.useFakeTimers();
    form();
    expect(preview()).toBe("INV-0058");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(previewInvoiceNumbering).not.toHaveBeenCalled();
  });

  it("asks 300 ms after the last change, keeps the last answer while waiting, then shows the answer", async () => {
    vi.useFakeTimers();
    previewInvoiceNumbering.mockResolvedValue(answer("A-0001", 1));
    form();
    const input = prefixInput();
    fireEvent.change(input, { target: { value: "A" } });
    fireEvent.change(input, { target: { value: "A-" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(previewInvoiceNumbering).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(previewInvoiceNumbering).toHaveBeenCalledTimes(1);
    expect(preview()).toBe("A-0001");
  });

  it("ignores an answer that arrives out of order", async () => {
    vi.useFakeTimers();
    let resolveFirst: (v: unknown) => void = () => {};
    let resolveSecond: (v: unknown) => void = () => {};
    previewInvoiceNumbering
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveFirst = r;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveSecond = r;
          }),
      );
    form();
    const input = prefixInput();
    fireEvent.change(input, { target: { value: "A-" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    fireEvent.change(input, { target: { value: "B-" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(previewInvoiceNumbering).toHaveBeenCalledTimes(2);
    // The second answer lands first, then the stale first one.
    await act(async () => {
      resolveSecond(answer("B-0001", 1));
    });
    await act(async () => {
      resolveFirst(answer("A-0001", 1));
    });
    expect(preview()).toBe("B-0001");
  });

  it("shows no number for a format the schema refuses", async () => {
    vi.useFakeTimers();
    previewInvoiceNumbering.mockResolvedValue(answer("A-0001", 1));
    form();
    fireEvent.change(prefixInput(), { target: { value: "" } });
    expect(preview()).toBe("");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(previewInvoiceNumbering).not.toHaveBeenCalled();
  });
});
