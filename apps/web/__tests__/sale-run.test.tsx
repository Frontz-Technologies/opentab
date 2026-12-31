// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({
  act: vi.fn(),
  refresh: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: h.toastError } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: h.refresh }),
}));

import { useSaleRun } from "@/app/(app)/documents/sale-run";

const refused = (reason: string, line?: number) => ({
  ok: false,
  error: {
    code: "invalid_state",
    issues: [
      { path: "reason", message: reason },
      ...(line ? [{ path: "line", message: String(line) }] : []),
    ],
  },
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="en" messages={en}>
    {children}
  </NextIntlClientProvider>
);

afterEach(() => {
  vi.clearAllMocks();
});

describe("useSaleRun", () => {
  it("names the line of a refusal in the toast", async () => {
    h.act.mockResolvedValue(refused("exemption_reason_required", 2));
    const { result } = renderHook(() => useSaleRun(), { wrapper });

    await act(async () => {
      result.current.run(h.act);
    });

    expect(h.toastError).toHaveBeenCalledWith(
      "Line 2: A line without VAT needs its exemption reason before the document is issued.",
    );
  });

  it("says after a lost answer that the outcome is not known, and reloads", async () => {
    h.act.mockRejectedValue(new Error("no answer"));
    const { result } = renderHook(() => useSaleRun(), { wrapper });

    await act(async () => {
      result.current.run(h.act);
    });

    expect(h.toastError).toHaveBeenCalledWith(en.saleErrors.outcomeUnknown);
    expect(h.refresh).toHaveBeenCalled();
  });

  it("toasts a refusal without a line without the line prefix", async () => {
    h.act.mockResolvedValue(refused("exemption_reason_required"));
    const { result } = renderHook(() => useSaleRun(), { wrapper });

    await act(async () => {
      result.current.run(h.act);
    });

    const text = h.toastError.mock.calls[0][0] as string;
    expect(text).toBe(
      "A line without VAT needs its exemption reason before the document is issued.",
    );
    expect(text).not.toContain("Line");
  });

  it("says the page shows the current state after a change elsewhere, and tells the caller", async () => {
    h.act.mockResolvedValue(refused("changed_elsewhere"));
    const changed = vi.fn();
    const { result } = renderHook(() => useSaleRun(), { wrapper });

    await act(async () => {
      result.current.run(h.act, undefined, changed);
    });

    expect(h.toastError).toHaveBeenCalledWith(
      "This document was changed elsewhere. The page now shows its current state.",
    );
    expect(h.refresh).toHaveBeenCalled();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["period_closed", 1],
    ["text_invalid", 0],
  ])("closes the dialog after %s: %d times", async (reason, times) => {
    h.act.mockResolvedValue(refused(reason));
    const changed = vi.fn();
    const { result } = renderHook(() => useSaleRun(), { wrapper });

    await act(async () => {
      result.current.run(h.act, undefined, changed);
    });

    expect(changed).toHaveBeenCalledTimes(times);
  });
});
