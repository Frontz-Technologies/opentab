// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { NumberFormatProvider } from "@/components/providers/number-format-provider";
import type { NumberFormat } from "@/lib/validation/money";
import en from "../../messages/en.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const { importRecords, cleanupImport } = vi.hoisted(() => ({
  importRecords: vi.fn(),
  cleanupImport: vi.fn(),
}));
vi.mock("@/app/(app)/import/[entity]/actions", () => ({
  importRecords,
  previewContacts: vi.fn(async () => ({ ok: false })),
}));
vi.mock("@/app/(app)/import/[entity]/temp-file-actions", () => ({
  cleanupImport,
  getAiSuggestions: vi.fn(async () => []),
  uploadImportCsv: vi.fn(async () => ({
    ok: true,
    parsed: { importId: "i1", headers: ["Number"], sample: [], rowCount: 0 },
  })),
}));
vi.mock("@/components/import/upload-dropzone", () => ({
  UploadDropzone: ({ onFile }: { onFile: (f: File) => void }) => (
    <button onClick={() => onFile(new File(["a"], "a.csv"))}>upload</button>
  ),
}));
vi.mock("@/components/import/review-list", () => ({ ReviewList: () => null }));

import { ImportWizard } from "@/app/(app)/import/[entity]/import-wizard";
// Loaded before the test: the first compile on a busy machine takes longer than the wait
// for the review step.
import "@/lib/import/core/mapper";
import "@/lib/import/importers";

afterEach(cleanup);

const batch = (over: Record<string, unknown> = {}) => ({
  ok: true,
  data: {
    created: 1,
    skipped: [],
    skippedByUser: 0,
    refused: [],
    existingDraftRows: [],
    nextRow: null,
    ...over,
  },
});
const failure = (code: string) => ({
  ok: false,
  error: { code, message: "no" },
});

function renderWizard(salesImport: boolean, numberFormat: NumberFormat = "eu") {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <NumberFormatProvider value={numberFormat}>
        <ImportWizard
          entityKey="invoices"
          salesImport={salesImport}
          fields={[{ name: "invoiceNumber", required: true }]}
        />
      </NumberFormatProvider>
    </NextIntlClientProvider>,
  );
}

async function goToReview() {
  const user = userEvent.setup();
  await user.click(screen.getByText("upload"));
  return {
    user,
    continueButton: await screen.findByRole("button", { name: "Continue" }),
  };
}

describe("import wizard commit", () => {
  beforeEach(() => {
    importRecords.mockReset();
    cleanupImport.mockReset();
    vi.mocked(toast.error).mockReset();
  });

  it("commits once when Continue is clicked twice fast", async () => {
    importRecords.mockImplementation(() => new Promise(() => {}));
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    // Both clicks dispatch before React re-renders, so the button is still
    // enabled for the second one.
    const first = user.click(continueButton);
    const second = user.click(continueButton);
    await Promise.all([first, second]);
    expect(importRecords).toHaveBeenCalledTimes(1);
  });

  it("shows the sum of three batches, then removes the upload", async () => {
    importRecords
      .mockResolvedValueOnce(batch({ created: 200, nextRow: 201 }))
      .mockResolvedValueOnce(
        batch({
          created: 199,
          skipped: [{ row: 205, message: { key: "skippedAlreadyThere" } }],
          nextRow: 401,
          refused: [{ row: 300, cells: {}, messages: [{ key: "created" }] }],
        }),
      )
      .mockResolvedValueOnce(batch({ created: 50 }));
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    await user.click(continueButton);
    await screen.findByText("Import complete");
    expect(importRecords.mock.calls.map(([a]) => a.afterRow)).toEqual([
      undefined,
      201,
      401,
    ]);
    expect(screen.getByText("449")).toBeTruthy();
    expect(screen.getByRole("button", { name: /error CSV/i })).toBeTruthy();
    expect(cleanupImport).toHaveBeenCalledWith({ importId: "i1" });
  });

  it("shows the count saved so far while it runs", async () => {
    importRecords
      .mockResolvedValueOnce(batch({ created: 200, nextRow: 201 }))
      .mockImplementation(() => new Promise(() => {}));
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    await user.click(continueButton);
    await screen.findByText(/200 saved so far/);
    expect(cleanupImport).not.toHaveBeenCalled();
  });

  it("sends the user's number format", async () => {
    importRecords.mockResolvedValue(batch());
    renderWizard(false, "us");
    const { user, continueButton } = await goToReview();
    await user.click(continueButton);
    await screen.findByText("Import complete");
    expect(importRecords).toHaveBeenCalledWith(
      expect.objectContaining({ numberFormat: "us" }),
    );
  });

  it("repeats a call that got no answer, once, from the same row", async () => {
    importRecords
      .mockResolvedValueOnce(batch({ created: 200, nextRow: 201 }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(
        batch({
          created: 0,
          skipped: [
            { row: 203, message: { key: "skippedAlreadyThere" } },
            { row: 202, message: { key: "skippedAlreadyThere" } },
          ],
        }),
      );
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    await user.click(continueButton);
    await screen.findByText("Import complete");
    expect(importRecords.mock.calls.map(([a]) => a.afterRow)).toEqual([
      undefined,
      201,
      201,
    ]);
    // What the lost call saved comes back as skipped, in the order of the file.
    const rows = screen.getAllByText(/^Row \d+: /).map((li) => li.textContent);
    expect(rows).toEqual([
      "Row 202: already in OpenTab",
      "Row 203: already in OpenTab",
    ]);
  });

  it("lists no draft as already there that the lost call saved itself", async () => {
    importRecords
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(
        batch({
          created: 0,
          skipped: [
            { row: 2, message: { key: "skippedAlreadyThere" } },
            { row: 3, message: { key: "skippedAlreadyThere" } },
          ],
          existingDraftRows: [2, 3],
        }),
      );
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    await user.click(continueButton);
    await screen.findByText("Import complete");
    expect(screen.queryByText(/^Rows without a number/)).toBeNull();
    const rows = screen.getAllByText(/^Row \d+: /).map((li) => li.textContent);
    expect(rows).toEqual([
      "Row 2: already in OpenTab",
      "Row 3: already in OpenTab",
    ]);
  });

  it.each([
    ["answers with a failure", () => Promise.resolve(failure("internal"))],
    ["cannot be reached", () => Promise.reject(new Error("offline"))],
  ])("shows Import stopped when a later batch %s", async (_name, second) => {
    importRecords
      .mockResolvedValueOnce(batch({ created: 200, nextRow: 201 }))
      .mockImplementation(second);
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    await user.click(continueButton);
    await screen.findByText("Import stopped");
    expect(screen.getByRole("alert").textContent).toContain("200");
  });

  it.each([
    ["not_found", en.import.notRun],
    ["forbidden", en.common.noPermission],
  ])(
    "says why when the first call is refused with %s",
    async (code, message) => {
      importRecords.mockResolvedValue(failure(code));
      renderWizard(false);
      const { user, continueButton } = await goToReview();
      await user.click(continueButton);
      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
      expect(screen.queryByText("Import complete")).toBeNull();
      expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    },
  );

  it("sends pricesIncludeTax false before the switch is turned on", async () => {
    importRecords.mockResolvedValue(batch());
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    await user.click(continueButton);
    await vi.waitFor(() => expect(importRecords).toHaveBeenCalledTimes(1));
    expect(importRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        pricesIncludeTax: false,
        createContacts: true,
      }),
    );
  });

  it("sends pricesIncludeTax true after the switch is turned on", async () => {
    importRecords.mockResolvedValue(batch());
    renderWizard(true);
    const { user, continueButton } = await goToReview();
    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(2);
    await user.click(switches[1]);
    await user.click(continueButton);
    await vi.waitFor(() => expect(importRecords).toHaveBeenCalledTimes(1));
    expect(importRecords).toHaveBeenCalledWith(
      expect.objectContaining({ pricesIncludeTax: true }),
    );
  });

  it("has no prices switch without salesImport", async () => {
    renderWizard(false);
    await goToReview();
    expect(screen.queryByText("Prices in the file include VAT")).toBeNull();
    expect(screen.getAllByRole("switch")).toHaveLength(1);
  });
});
