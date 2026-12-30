// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import el from "../../messages/el.json";
import en from "../../messages/en.json";
import es from "../../messages/es.json";

import { DoneSummary } from "@/components/import/done-summary";

afterEach(cleanup);

type Result = React.ComponentProps<typeof DoneSummary>["result"];

const baseResult: Result = {
  created: 2,
  skippedDup: 1,
  skippedByUser: 0,
  failed: 1,
  errorCsv: null,
};

const messages = { el, en, es } as const;

function renderSummary(
  result: Partial<Result>,
  locale: "el" | "en" | "es" = "en",
) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages[locale]}>
      <DoneSummary
        result={{ ...baseResult, ...result }}
        entityName="Invoices"
        onDownloadErrors={() => {}}
        onDone={() => {}}
      />
    </NextIntlClientProvider>,
  );
}

describe("DoneSummary", () => {
  it("shows the complete heading and documents wording by default", () => {
    const { container } = renderSummary({});
    expect(screen.getByRole("heading").textContent).toBe("Import complete");
    expect(container.querySelector("svg.lucide-circle-check")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Failed")).toBeTruthy();
  });

  it("keeps the document wording when the sales run finished without stopping", () => {
    renderSummary({ stoppedAtRow: null });
    expect(screen.getByRole("heading").textContent).toBe("Import complete");
    expect(screen.getByText("Rows refused")).toBeTruthy();
    expect(screen.getByText("Rows you left out")).toBeTruthy();
    expect(screen.queryByText("Failed")).toBeNull();
  });

  it("shows the stopped heading, triangle icon and alert when it stopped", () => {
    const { container } = renderSummary({ stoppedAtRow: 7 });
    expect(screen.getByRole("heading").textContent).toBe("Import stopped");
    const icon = container.querySelector("svg.text-warning");
    expect(icon).toBeTruthy();
    expect(container.querySelector("svg.lucide-triangle-alert")).toBeTruthy();
    expect(container.querySelector("svg.lucide-circle-check")).toBeNull();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "The import stopped before the end. 3 documents are saved.",
    );
  });

  it.each([
    ["en", "1 document is saved", "2 documents are saved"],
    ["el", "Αποθηκεύτηκε 1 παραστατικό", "Αποθηκεύτηκαν 2 παραστατικά"],
    ["es", "Se guardó 1 documento", "Se guardaron 2 documentos"],
  ] as const)("pluralizes the stopped count in %s", (locale, one, two) => {
    const first = renderSummary(
      { created: 1, skippedDup: 0, stoppedAtRow: 3 },
      locale,
    );
    expect(screen.getByRole("alert").textContent).toContain(one);
    first.unmount();
    const second = renderSummary(
      { created: 2, skippedDup: 0, stoppedAtRow: 3 },
      locale,
    );
    expect(screen.getByRole("alert").textContent).toContain(two);
    second.unmount();
  });

  it("moves the focus to the heading", () => {
    renderSummary({});
    expect(document.activeElement).toBe(screen.getByRole("heading"));
  });

  it("lists the first 20 existing draft rows and the rest marker", () => {
    renderSummary({
      existingDraftRows: Array.from({ length: 25 }, (_, i) => i + 1),
    });
    const text = screen.getByText(/already in OpenTab/).textContent ?? "";
    expect(text).toContain("1, 2, 3");
    expect(text).toContain("18, 19, 20, ...");
    expect(text).not.toContain("21");
    expect(text).toContain("1, 2, 3");
  });

  it("keeps the Failed wording for imports without a stoppedAtRow", () => {
    renderSummary({ existingDraftRows: [3] });
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.queryByText("Rows refused")).toBeNull();
  });
});
