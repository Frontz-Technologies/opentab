// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import en from "../../messages/en.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const { commitImport } = vi.hoisted(() => ({ commitImport: vi.fn() }));
vi.mock("@/app/(app)/import/[entity]/actions", () => ({
  commitImport,
  getSampleCsv: vi.fn(),
}));
vi.mock("@/app/(app)/import/[entity]/temp-file-actions", () => ({
  cleanupImport: vi.fn(),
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
// The wizard loads these two after the upload. Loaded here first: the first load
// compiles them, which on a busy machine takes longer than a test waits.
import "@/lib/import/core/mapper";
import "@/lib/import/importers";

afterEach(cleanup);

const okResult = {
  success: true,
  created: 1,
  skippedDup: 0,
  skippedByUser: 0,
  failed: 0,
  errorCsv: null,
};

function renderWizard(salesImport: boolean) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ImportWizard
        entityKey="invoices"
        salesImport={salesImport}
        fields={[{ name: "invoiceNumber", required: true }]}
      />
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
    commitImport.mockReset();
  });

  it("commits once when Continue is clicked twice fast", async () => {
    commitImport.mockImplementation(() => new Promise(() => {}));
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    // Both clicks dispatch before React re-renders, so the button is still
    // enabled for the second one.
    const first = user.click(continueButton);
    const second = user.click(continueButton);
    await Promise.all([first, second]);
    expect(commitImport).toHaveBeenCalledTimes(1);
  });

  it("shows the notRun toast and no Import complete when the answer is ok:false", async () => {
    commitImport.mockResolvedValue({
      created: 0,
      skippedDup: 0,
      skippedByUser: 0,
      failed: 0,
      errorCsv: null,
      ok: false,
      error: "Import session expired",
    });
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    await user.click(continueButton);
    await vi.waitFor(
      () =>
        expect(toast.error).toHaveBeenCalledWith(
          "Nothing was imported. Upload the file again.",
        ),
      { timeout: 2000 },
    );
    expect(screen.queryByText("Import complete")).toBeNull();
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
  });

  it("sends pricesIncludeTax false before the switch is turned on", async () => {
    commitImport.mockResolvedValue(okResult);
    renderWizard(false);
    const { user, continueButton } = await goToReview();
    await user.click(continueButton);
    await vi.waitFor(() => expect(commitImport).toHaveBeenCalledTimes(1), {
      timeout: 2000,
    });
    expect(commitImport).toHaveBeenCalledWith(
      expect.objectContaining({ pricesIncludeTax: false }),
    );
  });

  it("sends pricesIncludeTax true after the switch is turned on", async () => {
    commitImport.mockResolvedValue(okResult);
    renderWizard(true);
    const { user, continueButton } = await goToReview();
    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(2);
    await user.click(switches[1]);
    await user.click(continueButton);
    await vi.waitFor(() => expect(commitImport).toHaveBeenCalledTimes(1), {
      timeout: 2000,
    });
    expect(commitImport).toHaveBeenCalledWith(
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
