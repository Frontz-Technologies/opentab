// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";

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

function renderSummary(result: Partial<Result>) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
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
    renderSummary({});
    expect(screen.getByRole("heading").textContent).toBe("Import complete");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Failed")).toBeTruthy();
  });

  it("keeps the document wording when the sales run finished without stopping", () => {
    renderSummary({ stoppedAtRow: null });
    expect(screen.getByRole("heading").textContent).toBe("Import complete");
    expect(screen.getByText("Rows refused")).toBeTruthy();
    expect(screen.queryByText("Failed")).toBeNull();
  });

  it("shows the stopped heading, warning icon and alert when it stopped", () => {
    const { container } = renderSummary({ stoppedAtRow: 7 });
    expect(screen.getByRole("heading").textContent).toBe("Import stopped");
    const icon = container.querySelector("svg.text-warning");
    expect(icon).toBeTruthy();
    expect(container.querySelector("svg.lucide-check-circle2")).toBeNull();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "The connection was lost. 3 documents are saved.",
    );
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
