// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { ReviewList } from "@/components/import/review-list";
import en from "@/messages/en.json";

afterEach(cleanup);

describe("ReviewList", () => {
  it("shows the cell that is imported when two columns map to one field", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ReviewList
          entityKey="invoices"
          rows={[{ Number: "INV-1", No: "" }]}
          mapping={{ Number: "invoiceNumber", No: "invoiceNumber" }}
          skipped={new Set()}
          onToggleSkip={() => {}}
        />
      </NextIntlClientProvider>,
    );
    expect(
      document.querySelector('[data-slot="review-card-primary"]')?.textContent,
    ).toBe("INV-1");
  });
});
