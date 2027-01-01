import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

import { PURCHASE_KEYS, saleErrorKey } from "@/lib/invoicing/sale-error-key";

const REASONS: [string, string][] = [
  ["busy", "busy"],
  ["changed_elsewhere", "changedElsewhere"],
  ["stale_rate", "changedElsewhere"],
  ["payment_voided", "changedElsewhere"],
  ["not_payable", "changedElsewhere"],
  ["target_state", "changedElsewhere"],
  ["exceeds_open_balance", "exceedsOpen"],
  ["over_credit", "overCredit"],
  ["credit_empty", "creditEmpty"],
  ["total_below_committed", "totalBelowCommitted"],
  ["currency_locked", "currencyLocked"],
  ["void_document", "creditTargetVoid"],
  ["external_target", "issuedElsewhere"],
  ["external_document", "issuedElsewhere"],
  ["contact_mismatch", "creditOtherClient"],
  ["exchange_rate_required", "rateRequired"],
  ["exchange_rate_invalid", "rateInvalid"],
  ["due_before_issue", "dueBeforeIssue"],
  ["valid_until_before_issue", "validBeforeIssue"],
  ["empty_document", "noLines"],
  ["too_many_lines", "tooManyLines"],
  ["period_closed", "periodClosed"],
  ["exemption_reason_required", "exemptionReason"],
  ["exemption_reason_unknown", "exemptionUnknown"],
  ["exemption_reason_not_allowed", "exemptionNotAllowed"],
  ["quantity_not_positive", "quantityNotPositive"],
  ["quote_rate_outdated", "quoteRateOutdated"],
  ["already_restored_invoice", "alreadyRestored"],
  ["already_restored_credit_note", "alreadyRestoredCreditNote"],
  ["already_restored_quote", "alreadyRestoredQuote"],
  ["replayed_draft", "savedAsDraft"],
  ["replayed_void", "alreadySavedGone"],
  ["replayed_deleted", "alreadySavedGone"],
  ["nothing_to_cancel", "nothingToCancel"],
  ["not_unclear", "nothingToDecide"],
  ["send_running", "sendRunning"],
  ["cancel_running", "cancelRunning"],
  ["mark_invalid", "markInvalid"],
  ["mark_mismatch", "markMismatch"],
  ["mark_taken", "markTaken"],
  ["mark_unverified", "markUnverified"],
  ["not_at_authority", "notAtAuthority"],
  ["lookup_failed", "lookupFailed"],
  ["too_soon", "tooSoon"],
  ["no_credentials", "noCredentials"],
  ["reference", "referenceGone"],
  ["text_invalid", "textInvalid"],
  ["too_many_decimals", "tooManyDecimals"],
  ["invalid_amount", "invalidAmount"],
  ["invalid_value", "invalidValue"],
  ["line_too_large", "lineTooLarge"],
  ["total_too_large", "totalTooLarge"],
  ["supplier_required", "supplierRequired"],
  ["unreadable_tax_id", "unreadableTaxId"],
  ["zero_total", "zeroTotal"],
  ["inbox_zero_total", "inboxZeroTotal"],
  ["several_payments", "severalPayments"],
  ["amount_locked", "amountLocked"],
  ["source_file_locked", "sourceFileLocked"],
  ["recorded_amounts", "recordedAmounts"],
  ["file_in_use", "fileInUse"],
  ["file_gone", "fileGone"],
];

describe("saleErrorKey", () => {
  it.each(REASONS)("maps reason %s to %s", (reason, key) => {
    expect(
      saleErrorKey({
        code: "invalid_state",
        issues: [{ path: "reason", message: reason }],
      }),
    ).toEqual({ key });
  });

  it("maps forbidden with demo reason to demo", () => {
    expect(
      saleErrorKey({
        code: "forbidden",
        issues: [{ path: "reason", message: "demo" }],
      }),
    ).toEqual({ key: "demo" });
  });

  it("maps forbidden without issues to noPermission", () => {
    expect(saleErrorKey({ code: "forbidden" })).toEqual({
      key: "noPermission",
    });
  });

  it("maps forbidden with a known reason to noPermission", () => {
    expect(
      saleErrorKey({
        code: "forbidden",
        issues: [{ path: "reason", message: "over_credit" }],
      }),
    ).toEqual({ key: "noPermission" });
  });

  it("includes the remaining amount", () => {
    expect(
      saleErrorKey({
        code: "invalid_state",
        issues: [
          { path: "reason", message: "exceeds_open_balance" },
          { path: "remaining", message: "86.00" },
        ],
      }),
    ).toEqual({ key: "exceedsOpen", amount: "86.00" });
  });

  it("includes the minimum amount for an unknown reason", () => {
    expect(
      saleErrorKey({
        code: "invalid_state",
        issues: [{ path: "minimum", message: "12.00" }],
      }),
    ).toEqual({ key: "generic", amount: "12.00" });
  });

  it.each([["void_payment"], ["void_payment_invoice"]])(
    "maps invalid_state with nextAction %s to voidPaymentFirst",
    (action) => {
      expect(
        saleErrorKey({ code: "invalid_state", nextActions: [action] }),
      ).toEqual({
        key: "voidPaymentFirst",
      });
    },
  );

  it("carries the closed period that the text names", () => {
    expect(
      saleErrorKey({
        code: "invalid_state",
        issues: [
          { path: "reason", message: "period_closed" },
          { path: "periodStart", message: "2026-11-01" },
          { path: "periodEnd", message: "2026-11-30" },
        ],
      }),
    ).toEqual({ key: "periodClosed", start: "2026-11-01", end: "2026-11-30" });
  });

  it("maps invalid_state with nextAction void_credit_note to voidCreditFirst", () => {
    expect(
      saleErrorKey({
        code: "invalid_state",
        nextActions: ["void_credit_note"],
      }),
    ).toEqual({ key: "voidCreditFirst" });
  });

  it("maps invalid_state with nextAction void_supplier_credit to voidSupplierCreditFirst", () => {
    expect(
      saleErrorKey({
        code: "invalid_state",
        nextActions: ["void_supplier_credit"],
      }),
    ).toEqual({ key: "voidSupplierCreditFirst" });
  });

  it("prefers a known reason over nextActions", () => {
    expect(
      saleErrorKey({
        code: "invalid_state",
        issues: [{ path: "reason", message: "period_closed" }],
        nextActions: ["void_payment"],
      }),
    ).toEqual({ key: "periodClosed" });
  });

  it("maps nextActions on a validation error to generic", () => {
    expect(
      saleErrorKey({ code: "validation", nextActions: ["void_payment"] }),
    ).toEqual({
      key: "generic",
    });
  });

  it("maps not_found to notFound", () => {
    expect(saleErrorKey({ code: "not_found" })).toEqual({ key: "notFound" });
  });

  it.each(["conflict", "idempotency_mismatch"])(
    "maps %s to changedElsewhere",
    (code) => {
      expect(saleErrorKey({ code })).toEqual({ key: "changedElsewhere" });
    },
  );

  it.each(["something_new", "constructor", "toString"])(
    "maps unknown reason %s to generic",
    (reason) => {
      expect(
        saleErrorKey({
          code: "invalid_state",
          issues: [{ path: "reason", message: reason }],
        }),
      ).toEqual({ key: "generic" });
    },
  );
});

describe("the texts of the sale errors", () => {
  const used = new Set([
    ...REASONS.map(([, key]) => key),
    ...Object.values(PURCHASE_KEYS),
    "demo",
    "fileEmpty",
    "fileTooLarge",
    "fileType",
    "tooManyFiles",
    "alreadyAttached",
    "waitsInInbox",
    "waitsAsCreditNote",
    "demoStorage",
    "uploadFailed",
    "statedTotal",
    "zeroTotal",
    // the forms of an inbox file and "name the supplier" (bill-actions)
    "inboxBusy",
    "inboxCreditNote",
    "inboxFileGone",
    "inboxGone",
    "inboxZeroTotal",
    "paymentPeriodClosed",
    "unreadableTaxId",
    "entryTooLong",
    "contactNameRequired",
    "noPermission",
    "voidPaymentFirst",
    "voidCreditFirst",
    "voidSupplierCreditFirst",
    "notFound",
    "generic",
    // returned by the actions that book a bill from the inbox
    "inboxGone",
    "inboxFileGone",
    "unreadableTaxId",
    "inboxZeroTotal",
    "inboxCreditNote",
    "inboxBusy",
    // said by the inbox bill form and by useSaleRun after a lost answer
    "inboxBooked",
    "inboxIgnored",
    "outcomeUnknown",
    // said by useSaleRun, which has reloaded the page by then
    "changedElsewhereShown",
  ]);
  const texts = { en, el, es } as Record<string, Record<string, unknown>>;

  it.each(["en", "el", "es"])(
    "has a text for every key in %s, and none without a key",
    (l) => {
      const have = Object.keys(texts[l].saleErrors as object).sort();
      expect(have).toEqual([...used].sort());
      for (const text of Object.values(texts[l].saleErrors as object)) {
        expect(String(text).length).toBeGreaterThan(5);
      }
    },
  );

  it("says 'No tiene permiso' in Spanish", () => {
    expect((es.saleErrors as Record<string, string>).noPermission).toMatch(
      /^No tiene permiso/,
    );
  });
});

describe("saleErrorKey line and schema issues", () => {
  it("includes the line from a line issue", () => {
    expect(
      saleErrorKey({
        code: "invalid_input",
        issues: [
          { path: "reason", message: "quantity_not_positive" },
          { path: "line", message: "2" },
        ],
      }),
    ).toEqual({ key: "quantityNotPositive", line: 2 });
  });

  it("maps a number_invalid schema issue to invalidAmount with the line", () => {
    expect(
      saleErrorKey({
        code: "invalid_input",
        issues: [{ path: "lines.1.quantity", message: "number_invalid" }],
      }),
    ).toEqual({ key: "invalidAmount", line: 2 });
  });

  it("maps a text_invalid schema issue to textInvalid with the line", () => {
    expect(
      saleErrorKey({
        code: "invalid_input",
        issues: [{ path: "lines.0.name", message: "text_invalid" }],
      }),
    ).toEqual({ key: "textInvalid", line: 1 });
  });

  it("maps a text_invalid schema issue outside a line to textInvalid", () => {
    expect(
      saleErrorKey({
        code: "invalid_input",
        issues: [{ path: "notes", message: "text_invalid" }],
      }),
    ).toEqual({ key: "textInvalid" });
  });

  it("includes the documentId from a documentId issue", () => {
    expect(
      saleErrorKey({
        code: "conflict",
        issues: [
          { path: "reason", message: "replayed_draft" },
          {
            path: "documentId",
            message: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a11",
          },
        ],
      }),
    ).toEqual({
      key: "savedAsDraft",
      documentId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a11",
    });
  });

  it("maps the reference reason to referenceGone", () => {
    expect(
      saleErrorKey({
        code: "invalid_input",
        issues: [{ path: "reason", message: "reference" }],
      }),
    ).toEqual({ key: "referenceGone" });
  });
});

describe("refusals of an edit of a paid or credited document", () => {
  const refusal = (reason: string, issues: object[] = []) =>
    saleErrorKey({
      code: "invalid_state",
      issues: [{ path: "reason", message: reason }, ...issues] as never,
    });

  it("names what the total cannot go below", () => {
    expect(
      refusal("total_below_committed", [
        { path: "minimum", message: "124.00" },
      ]),
    ).toEqual({ key: "totalBelowCommitted", amount: "124.00" });
    expect(en.saleErrors.totalBelowCommitted).toContain("{amount}");
  });

  it("says the currency stays", () => {
    expect(refusal("currency_locked")).toEqual({ key: "currencyLocked" });
    expect(en.saleErrors.currencyLocked).toBeTruthy();
  });
});
