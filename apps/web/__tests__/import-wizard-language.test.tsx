// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import el from "../messages/el.json";
import en from "../messages/en.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/(app)/import/[entity]/actions", () => ({
  previewContacts: vi.fn(async () => ({ ok: false })),
  importRecords: vi.fn(async () => ({
    ok: true,
    data: {
      created: 1,
      skippedDup: 0,
      skippedByUser: 0,
      refused: [],
      existingDraftRows: [],
      nextRow: null,
    },
  })),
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
vi.mock("@/components/import/mapping-panel", () => ({
  MappingPanel: ({ onContinue }: { onContinue: () => void }) => (
    <button onClick={onContinue}>commit</button>
  ),
}));
vi.mock("@/components/import/review-list", () => ({ ReviewList: () => null }));

import { ImportWizard } from "@/app/(app)/import/[entity]/import-wizard";
import { DoneSummary } from "@/components/import/done-summary";
import { WizardStepper } from "@/components/import/wizard-stepper";
// Loaded after the upload by the wizard. Loaded here first: the first load
// compiles them, which on a busy machine takes longer than a test waits.
import "@/lib/import/core/mapper";
import "@/lib/import/importers";

afterEach(cleanup);

const messages = { el, en } as const;
function inLocale(locale: "el" | "en", ui: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages[locale]}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("import page language", () => {
  it.each([
    ["invoices", "Τιμολόγια"],
    ["credit-notes", "Πιστωτικά"],
    ["contacts", "Επαφές"],
    ["expenses", "Δαπάνες"],
  ])("names %s in Greek in the title", (entityKey, name) => {
    inLocale(
      "el",
      <ImportWizard entityKey={entityKey} salesImport={false} fields={[]} />,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      `Εισαγωγή ${name}`,
    );
  });

  it("names the entity in the user's language on the last button", () => {
    inLocale(
      "el",
      <DoneSummary
        result={{
          created: 1,
          skippedDup: 0,
          skippedByUser: 0,
          failed: 0,
          errorCsv: null,
        }}
        entityName="Τιμολόγια"
        onDownloadErrors={() => {}}
        onDone={() => {}}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Μετάβαση σε Τιμολόγια" }),
    ).toBeTruthy();
  });

  it("lets the steps wrap on a narrow screen instead of cutting the last one", () => {
    inLocale(
      "el",
      <WizardStepper
        steps={[
          { id: "upload", label: el.import.step.upload },
          { id: "review", label: el.import.step.review },
          { id: "done", label: el.import.step.done },
        ]}
        currentId="upload"
      />,
    );
    expect(screen.getByRole("list").className).toContain("flex-wrap");
  });

  it.each([
    ["invoices", "Μετάβαση σε Τιμολόγια"],
    ["credit-notes", "Μετάβαση σε Πιστωτικά"],
  ])(
    "the wizard names %s in Greek on the last button",
    async (entityKey, label) => {
      const user = userEvent.setup();
      inLocale(
        "el",
        <ImportWizard
          entityKey={entityKey}
          salesImport={entityKey === "invoices" || entityKey === "credit-notes"}
          fields={[]}
        />,
      );
      await user.click(screen.getByText("upload"));
      await user.click(await screen.findByText("commit"));
      expect(await screen.findByRole("button", { name: label })).toBeTruthy();
    },
  );
});
