// @vitest-environment jsdom
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import { reasonKey, useRefusal } from "@/components/forms/use-refusal";
import { NumberFormatProvider } from "@/components/providers/number-format-provider";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import { purchaseErrorKey } from "@/lib/invoicing/client";

const wrapper = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <NumberFormatProvider value="eu" dateFormat="MM/DD/YYYY">
      {children}
    </NumberFormatProvider>
  </NextIntlClientProvider>
);

const refused = (
  issues: Record<string, string>,
  code: CapabilityErrorDto["code"] = "invalid_state",
): CapabilityErrorDto => ({
  code,
  message: "for a model",
  issues: Object.entries(issues).map(([path, message]) => ({ path, message })),
});

const word = (error: CapabilityErrorDto, keyOf?: typeof purchaseErrorKey) =>
  renderHook(() => useRefusal(keyOf), { wrapper }).result.current(error);

describe("useRefusal", () => {
  it("names the line", () => {
    const found = word(
      refused({ reason: "exemption_reason_required", line: "2" }),
    );
    expect(found).toMatchObject({ key: "exemptionReason", line: 2 });
    expect(found.text).toBe(
      "Line 2: A line without VAT needs its exemption reason before the document is issued.",
    );
  });

  it("writes the closed period in the user's format", () => {
    const { text } = word(
      refused({
        reason: "period_closed",
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
      }),
    );
    expect(text).toContain("11/01/2026 to 11/30/2026 is closed.");
  });

  it("gives a refused demo account the demo text", () => {
    expect(word(refused({ reason: "demo" }, "forbidden")).text).toBe(
      en.saleErrors.demo,
    );
  });

  it("uses the general text of the capability when the table has none", () => {
    expect(word(refused({}, "unavailable")).text).toBe(
      en.common.capabilityErrors.unavailable,
    );
    // A schema refusal holds text for a model, never for the screen.
    expect(word(refused({ currency: "Too small" }, "invalid_input")).text).toBe(
      en.saleErrors.generic,
    );
  });

  it("names the document already saved, in the words of an expense", () => {
    const found = word(
      refused({ reason: "credit_contact_x", documentId: "d1" }, "conflict"),
      purchaseErrorKey,
    );
    expect(found).toMatchObject({ documentId: "d1", key: "changedElsewhere" });
  });

  it("words a reason from the area's own texts", () => {
    const area = "integrations.mydata.sync.refused";
    const wordIn = (error: CapabilityErrorDto) =>
      renderHook(() => useRefusal(reasonKey, area), { wrapper }).result.current(
        error,
      ).text;
    expect(wordIn(refused({ reason: "busy" }, "conflict"))).toBe(
      "Another change was in progress. Try again.",
    );
    // A reason the area has no text for, or none, gets the general words.
    expect(wordIn(refused({ reason: "other" }, "unavailable"))).toBe(
      en.common.capabilityErrors.unavailable,
    );
    expect(wordIn(refused({ reason: "demo" }, "forbidden"))).toBe(
      en.common.demoNotAvailable,
    );
    expect(wordIn(refused({ date: "Too small" }, "invalid_input"))).toBe(
      "Too small",
    );
  });
});
