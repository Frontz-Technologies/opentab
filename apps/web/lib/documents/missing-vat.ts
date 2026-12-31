import type { InboundDocument } from "@opentab/db/schema";
import type { ContentInput } from "@/lib/books";

/** What a fill would write for one record, prepared before the link. */
export interface PreparedVatFill {
  /** What the record's paper states and its VAT, both unsigned. */
  total: string;
  taxAmount: string;
  /** The record's lines as a bill states them, fees and withholding as rows. */
  content: Extract<ContentInput, { mode: "recorded" }>;
}

/** Keep the proposal used for screening paired with the one that is written. */
export function prepareSlot(
  afterLink: AfterLink | undefined,
  row: InboundDocument,
): { fill: PreparedVatFill | null; slot: AfterLink | undefined } {
  const fill = afterLink?.prepare(row) ?? null;
  return { fill, slot: fill ? { prepare: () => fill } : undefined };
}

/**
 * A source that knows a record's VAT lines fills what another source's draft
 * left out, after the link and inside its transaction.
 */
export interface AfterLink {
  /** What a fill of this row would write, or null when it would not fill. */
  prepare: (row: InboundDocument) => PreparedVatFill | null;
}
