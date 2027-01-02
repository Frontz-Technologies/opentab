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
  skipped: [{ row: 4, message: { key: "skippedAlreadyThere" } }],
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
      "The import stopped before the end. 3 records are saved.",
    );
  });

  it.each([
    ["en", "1 record is saved", "2 records are saved"],
    ["el", "Αποθηκεύτηκε 1 εγγραφή", "Αποθηκεύτηκαν 2 εγγραφές"],
    ["es", "Se guardó 1 registro", "Se guardaron 2 registros"],
  ] as const)("pluralizes the stopped count in %s", (locale, one, two) => {
    const first = renderSummary(
      { created: 1, skipped: [], stoppedAtRow: 3 },
      locale,
    );
    expect(screen.getByRole("alert").textContent).toContain(one);
    first.unmount();
    const second = renderSummary(
      { created: 2, skipped: [], stoppedAtRow: 3 },
      locale,
    );
    expect(screen.getByRole("alert").textContent).toContain(two);
    second.unmount();
  });

  it.each([
    ["en", "Row 4: already in OpenTab"],
    ["el", "Γραμμή 4: υπάρχει ήδη στο OpenTab"],
    ["es", "Fila 4: ya está en OpenTab"],
  ] as const)("lists a skipped row with its reason in %s", (locale, line) => {
    renderSummary({}, locale);
    expect(screen.getByRole("listitem").textContent).toBe(line);
  });

  it("draws the first 20 skipped rows and the rest marker", () => {
    renderSummary({
      skipped: Array.from({ length: 25 }, (_, i) => ({
        row: i + 2,
        message: { key: "skippedAlreadyThere" },
      })),
    });
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toHaveLength(21);
    expect(items.slice(-2)).toEqual(["Row 21: already in OpenTab", "..."]);
    expect(screen.getByText("25")).toBeTruthy();
  });

  it("lists a skipped draft without a number only once", () => {
    const skipped = [2, 4].map((row) => ({
      row,
      message: { key: "skippedAlreadyThere" },
    }));
    renderSummary({ skipped, existingDraftRows: [2, 3] });
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["Row 4: already in OpenTab"]);
    expect(screen.getByText(/^Rows without a number/).textContent).toContain(
      "2, 3",
    );
  });

  it("moves the focus to the heading", () => {
    renderSummary({});
    expect(document.activeElement).toBe(screen.getByRole("heading"));
  });

  it("lists the first 20 existing draft rows and the rest marker", () => {
    renderSummary({
      skipped: [],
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
