import { describe, it, expect, vi } from "vitest";
import { creditNotes, invoices, CREDIT_NOTE_STATUS } from "@opentab/db/schema";

vi.mock("@/lib/db", () => ({ db: {} }));

const { lockCreditNoteForTransition } =
  await import("@/lib/invoicing/credit-cap");

// PGlite runs one connection, so a concurrency test cannot show the invoice
// lock. This pins it instead: the invoice row is read FOR UPDATE first, then
// the credit note row FOR UPDATE, before any credit is summed.
function stubTx() {
  const log: string[] = [];
  const rows = [
    [{ id: "inv" }],
    [
      {
        status: CREDIT_NOTE_STATUS.DRAFT,
        invoiceId: "inv",
        contactId: "c",
        currencyCode: "EUR",
        total: "10.00",
      },
    ],
    [{ contactId: "c", currencyCode: "EUR", total: "100.00" }],
    [{ cents: "0" }],
  ];
  const tx = {
    select: () => {
      const result = rows.shift();
      let table = "";
      const builder = {
        from: (t: unknown) => {
          table =
            t === invoices
              ? "invoices"
              : t === creditNotes
                ? "credit_notes"
                : "?";
          return builder;
        },
        where: () => builder,
        for: (mode: string) => {
          log.push(`${table} for ${mode}`);
          return Promise.resolve(result);
        },
        // Unlocked reads await the builder itself.
        then: (resolve: (v: unknown) => unknown) => {
          log.push(`${table} read`);
          return resolve(result);
        },
      };
      return builder;
    },
  };
  return { tx, log };
}

describe("lockCreditNoteForTransition", () => {
  it("locks the invoice, then the credit note, then reads the credit", async () => {
    const { tx, log } = stubTx();
    const result = await lockCreditNoteForTransition(tx as never, {
      orgId: "o",
      creditNoteId: "cn",
      invoiceId: "inv",
      fromStatuses: [CREDIT_NOTE_STATUS.DRAFT],
    });
    expect(result).toEqual({ ok: true });
    expect(log).toEqual([
      "invoices for update",
      "credit_notes for update",
      "invoices read",
      "credit_notes read",
    ]);
  });
});
