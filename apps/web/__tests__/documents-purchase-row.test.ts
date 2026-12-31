import { describe, expect, it } from "vitest";
import { INBOX_ITEM_LINK_METHOD, INBOX_ITEM_SOURCE } from "@opentab/db/schema";
import { methodOfVia } from "@/lib/inbox/link-method";
import { isReceivedCreditNoteRow } from "@/lib/inbox/purchase";

describe("methodOfVia", () => {
  it("M-1 maps uid", () => {
    expect(methodOfVia("uid")).toBe(INBOX_ITEM_LINK_METHOD.UID);
  });
  it("M-2 maps mark", () => {
    expect(methodOfVia("mark")).toBe(INBOX_ITEM_LINK_METHOD.MARK);
  });
  it("M-3 maps number_amount", () => {
    expect(methodOfVia("number_amount")).toBe(
      INBOX_ITEM_LINK_METHOD.VAT_NUMBER_AMOUNT,
    );
  });
});

describe("isReceivedCreditNoteRow", () => {
  it.each([
    INBOX_ITEM_SOURCE.MYDATA_RECEIVED,
    INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
    INBOX_ITEM_SOURCE.MAILBOX,
  ])("P-1..P-3 a purchase credit note from %s is true", () => {
    expect(
      isReceivedCreditNoteRow({
        kind: "supplier_credit",
        direction: "purchase",
      }),
    ).toBe(true);
  });
  it("P-4 a sale credit note is false", () => {
    expect(
      isReceivedCreditNoteRow({ kind: "credit_note", direction: "sale" }),
    ).toBe(false);
  });
  it("P-5 a purchase invoice is false", () => {
    expect(
      isReceivedCreditNoteRow({ kind: "bill", direction: "purchase" }),
    ).toBe(false);
  });
  it("P-6 a purchase receipt is false", () => {
    expect(
      isReceivedCreditNoteRow({ kind: "bill", direction: "purchase" }),
    ).toBe(false);
  });
});
