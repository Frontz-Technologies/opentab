import {
  INBOX_ITEM_PDF_STATE as STATE,
  INBOX_SOURCE_INTEGRATION,
  type InboxItem,
  type InboxItemSource,
} from "@opentab/db/schema";

/** The cancellation the tax office stated for a record, as its payload keeps it. */
export function cancelMarkOf(payload: unknown): string | null {
  const mark = (payload as { cancelledByMark?: unknown } | null)
    ?.cancelledByMark;
  return typeof mark === "string" && mark ? mark : null;
}

/** The provider's download link in a stored payload; null when blank or absent. */
export function pdfLinkOf(payload: unknown): string | null {
  const url = (payload as { downloadingInvoiceUrl?: unknown } | null)
    ?.downloadingInvoiceUrl;
  return typeof url === "string" && url.trim() ? url : null;
}

/** The PDF state of a record at intake: a tax record without a link is never due. */
export const pdfStateAtIntake = (source: string, payload: unknown) =>
  INBOX_SOURCE_INTEGRATION[source as InboxItemSource] && !pdfLinkOf(payload)
    ? STATE.NO_LINK
    : null;

/** What a new payload changes of the PDF state; a finished fetch keeps its state. */
export function pdfStateAfterRead(
  row: Pick<InboxItem, "pdfState">,
  payload: unknown,
) {
  if (pdfLinkOf(payload)) {
    return row.pdfState === STATE.NO_LINK
      ? { pdfState: null, pdfAttempts: 0 }
      : {};
  }
  return row.pdfState === null ||
    row.pdfState === STATE.PENDING ||
    row.pdfState === STATE.FAILED
    ? { pdfState: STATE.NO_LINK, pdfNextAttemptAt: null }
    : {};
}
