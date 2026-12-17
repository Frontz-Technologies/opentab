import { describe, expect, it } from "vitest";
import {
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
} from "@opentab/db/schema";
import { methodOfVia } from "@/lib/documents/link-method";
import { isReceivedCreditNoteRow } from "@/lib/documents/purchase";

describe("methodOfVia", () => {
  it("M-1 maps uid", () => {
    expect(methodOfVia("uid")).toBe(INBOUND_DOCUMENT_LINK_METHOD.UID);
  });
  it("M-2 maps mark", () => {
    expect(methodOfVia("mark")).toBe(INBOUND_DOCUMENT_LINK_METHOD.MARK);
  });
  it("M-3 maps number_amount", () => {
    expect(methodOfVia("number_amount")).toBe(
      INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT,
    );
  });
});

describe("isReceivedCreditNoteRow", () => {
  it.each([
    INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
    INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
    INBOUND_DOCUMENT_SOURCE.MAILBOX,
  ])("P-1..P-3 a purchase credit note from %s is true", () => {
    expect(
      isReceivedCreditNoteRow({ kind: "credit_note", direction: "purchase" }),
    ).toBe(true);
  });
  it("P-4 a sale credit note is false", () => {
    expect(
      isReceivedCreditNoteRow({ kind: "credit_note", direction: "sale" }),
    ).toBe(false);
  });
  it("P-5 a purchase invoice is false", () => {
    expect(
      isReceivedCreditNoteRow({ kind: "invoice", direction: "purchase" }),
    ).toBe(false);
  });
  it("P-6 a purchase receipt is false", () => {
    expect(
      isReceivedCreditNoteRow({ kind: "receipt", direction: "purchase" }),
    ).toBe(false);
  });
});
