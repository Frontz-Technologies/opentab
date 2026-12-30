import {
  DocumentConflictError,
  InvalidContentError,
  InvalidLinkError,
  PeriodClosedError,
} from "@/lib/books";
import { isRowError } from "@/lib/import/core/runner";

/** A refused document: `key` is a message key of the "import" namespace, `values` fill its placeholders. */
export class SaleRefused extends Error {
  constructor(
    readonly key: string,
    readonly values: Record<string, string> = {},
  ) {
    super(key);
    this.name = "SaleRefused";
  }
}

/** Maps a document-writer error to a SaleRefused; returns null for anything else, so the caller stops the run. */
export function saleRefusal(e: unknown): SaleRefused | null {
  if (e instanceof SaleRefused) return e;
  if (e instanceof PeriodClosedError) {
    return new SaleRefused("errorPeriodClosed", { date: e.date });
  }
  if (
    e instanceof DocumentConflictError ||
    e instanceof InvalidContentError ||
    e instanceof InvalidLinkError ||
    isRowError(e)
  ) {
    return new SaleRefused("errorRowRefused");
  }
  return null;
}
