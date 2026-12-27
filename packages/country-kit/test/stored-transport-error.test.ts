import { describe, expect, it } from "vitest";
import {
  isStoredRefusal,
  storedErrorText,
  storedErrorsText,
  storedTransportCode,
  CREDENTIALS_UNREADABLE_MESSAGE,
  LINE_TOTALS_MISMATCH_MESSAGE,
  MISSING_PARENT_MARK_MESSAGE,
  NO_TAX_ID_MESSAGE,
  VAT_EXEMPTION_REQUIRED_MESSAGE,
  VAT_RATE_NOT_SUPPORTED_MESSAGE,
} from "../src";

const t = (key: string) => `translated:${key}`;

describe("stored transport error", () => {
  it("translates a known code", () => {
    expect(storedTransportCode("transport:too_large")).toBe("too_large");
    expect(storedErrorText("transport:timeout", t)).toBe(
      "translated:transportTimeout",
    );
  });

  it("translates each part of a joined list", () => {
    expect(storedErrorsText("transport:network; Invalid credentials", t)).toBe(
      "translated:transportNetwork; Invalid credentials",
    );
  });

  it("keeps an unknown code and plain text as they are", () => {
    expect(storedTransportCode("transport:other")).toBeNull();
    expect(storedErrorText("transport:other", t)).toBe("transport:other");
    expect(storedErrorText("HTTP 500: myDATA API error", t)).toBe(
      "HTTP 500: myDATA API error",
    );
  });

  it("translates the 0% line without a reason message", () => {
    expect(VAT_EXEMPTION_REQUIRED_MESSAGE).toBe("vat:exemption_required");
    expect(storedErrorText(VAT_EXEMPTION_REQUIRED_MESSAGE, t)).toBe(
      "translated:vatExemptionRequired",
    );
  });

  it("translates the 0% line message with the numbers of the lines", () => {
    const tWithValues = (key: string, values?: { lines: string }) =>
      values ? `translated:${key}(${values.lines})` : `translated:${key}`;
    expect(storedErrorText("vat:exemption_required:2", tWithValues)).toBe(
      "translated:vatExemptionRequiredLines(2)",
    );
    expect(storedErrorText("vat:exemption_required:2,5", tWithValues)).toBe(
      "translated:vatExemptionRequiredLines(2, 5)",
    );
    expect(storedErrorText(VAT_EXEMPTION_REQUIRED_MESSAGE, tWithValues)).toBe(
      "translated:vatExemptionRequired",
    );
    expect(storedErrorText("vat:exemption_required:x", tWithValues)).toBe(
      "vat:exemption_required:x",
    );
  });

  it("translates the refusals of a line's VAT rate and amounts", () => {
    expect(VAT_RATE_NOT_SUPPORTED_MESSAGE).toBe("vat:rate_not_supported");
    expect(storedErrorText(VAT_RATE_NOT_SUPPORTED_MESSAGE, t)).toBe(
      "translated:vatRateNotSupported",
    );
    expect(LINE_TOTALS_MISMATCH_MESSAGE).toBe("amounts:lines_mismatch");
    expect(storedErrorText(LINE_TOTALS_MISMATCH_MESSAGE, t)).toBe(
      "translated:lineTotalsMismatch",
    );
  });

  it("translates the refusals of a credit note before sending", () => {
    expect(NO_TAX_ID_MESSAGE).toBe("mydata:no_tax_id");
    expect(storedErrorText(NO_TAX_ID_MESSAGE, t)).toBe("translated:noTaxId");
    expect(MISSING_PARENT_MARK_MESSAGE).toBe("mydata:missing_parent_mark");
    expect(storedErrorText(MISSING_PARENT_MARK_MESSAGE, t)).toBe(
      "translated:missingParentMark",
    );
    expect(CREDENTIALS_UNREADABLE_MESSAGE).toBe(
      "mydata:credentials_unreadable",
    );
    expect(storedErrorText(CREDENTIALS_UNREADABLE_MESSAGE, t)).toBe(
      "translated:credentialsUnreadable",
    );
  });

  it("recognises our own stored refusal codes", () => {
    expect(isStoredRefusal("vat:exemption_required")).toBe(true);
    expect(isStoredRefusal("vat:exemption_required:2,5")).toBe(true);
    expect(isStoredRefusal(LINE_TOTALS_MISMATCH_MESSAGE)).toBe(true);
    expect(isStoredRefusal(null)).toBe(false);
    expect(isStoredRefusal("")).toBe(false);
    expect(isStoredRefusal("vat:exemption_required:x")).toBe(false);
    expect(isStoredRefusal("Invalid tax ID of Example Ltd")).toBe(false);
    expect(
      isStoredRefusal("vat:exemption_required:2; amounts:lines_mismatch"),
    ).toBe(true);
    expect(
      isStoredRefusal(
        "vat:exemption_required:2; Invalid tax ID of Example Ltd",
      ),
    ).toBe(false);
  });

  it("translates two refusals stored together", () => {
    expect(
      storedErrorsText(
        `${VAT_RATE_NOT_SUPPORTED_MESSAGE}; ${LINE_TOTALS_MISMATCH_MESSAGE}`,
        t,
      ),
    ).toBe("translated:vatRateNotSupported; translated:lineTotalsMismatch");
  });
});
