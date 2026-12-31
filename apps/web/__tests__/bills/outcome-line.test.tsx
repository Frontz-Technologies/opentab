// @vitest-environment jsdom
/** A refusal the server sends for a line reads as words, with the line once. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";

vi.mock("@/components/providers/number-format-provider", () => ({
  useNumberFormat: () => undefined,
  useDateFormat: () => undefined,
}));

const { DocumentOutcomeNotice } =
  await import("@/components/documents/outcome-notice");

afterEach(cleanup);

describe("a line over the limit, refused by the server", () => {
  it("names the line once, in words", () => {
    const view = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <DocumentOutcomeNotice
          outcome={{ refused: { key: "lineTooLarge", line: 2 } }}
          path="/expenses"
          texts={{ kept: "", open: "", lost: "", refusedLink: "" }}
        />
      </NextIntlClientProvider>,
    );

    expect(view.container.textContent).toContain(
      "Line 2: This line is too large to save",
    );
  });
});
