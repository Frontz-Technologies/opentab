// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { CreditNote } from "@opentab/db/schema";
import en from "../messages/en.json";

// A credit note copied from the tax authority is read-only here: no cancel,
// send, delete or PDF button.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/app/(app)/credit-notes/actions", () => ({
  publishCreditNote: vi.fn(),
  sendCreditNote: vi.fn(),
  cancelCreditNote: vi.fn(),
  deleteCreditNote: vi.fn(),
}));

const { CreditNoteActions } =
  await import("../app/(app)/credit-notes/[id]/credit-note-actions");

function renderActions(origin: string, status: number) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <CreditNoteActions
        creditNote={{ id: "c-1", status, origin } as CreditNote}
      />
    </NextIntlClientProvider>,
  );
}

const names = () => screen.getAllByRole("button").map((b) => b.textContent);

describe("CreditNoteActions", () => {
  it("shows only the activity download for an external sent note", () => {
    renderActions("external", 3);
    expect(names()).toEqual([en.creditNotes.downloadActivityCsv]);
  });

  it("says an external note is read-only, and an own note does not", () => {
    renderActions("external", 3);
    expect(screen.getByText(en.creditNotes.importedReadOnly)).toBeTruthy();
    cleanup();
    renderActions("opentab", 3);
    expect(screen.queryByText(en.creditNotes.importedReadOnly)).toBeNull();
  });

  it("shows cancel and the PDF for a sent note issued here", () => {
    renderActions("opentab", 3);
    expect(names()).toEqual([
      en.creditNotes.cancel,
      en.creditNotes.downloadPdf,
      en.creditNotes.downloadActivityCsv,
    ]);
  });
});
