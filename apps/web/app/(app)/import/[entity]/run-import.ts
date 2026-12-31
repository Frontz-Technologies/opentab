// The wizard's loop over the batches of one file.
import type { CapabilityErrorDto } from "@/lib/capabilities";
import type { RefusedRow } from "@/lib/import/core/types";
import { importRecords } from "./actions";

export interface ImportArgs {
  entityKey: string;
  importId: string;
  mapping: Record<string, string | null>;
  skippedByUser: number[];
  createContacts: boolean;
  pricesIncludeTax: boolean;
  numberFormat: string;
}

export interface ImportTotals {
  created: number;
  skippedDup: number;
  skippedByUser: number;
  refused: RefusedRow[];
  existingDraftRows: number[];
  // A call failed: what was saved before it stays.
  stopped: boolean;
}

/**
 * Imports the file batch by batch until no row is left. `error` is a first call
 * that was refused, so nothing was imported. A later failure, or one of the
 * server, ends the run with `stopped`: the same file again adds what is missing.
 */
export async function runImportBatches(
  args: ImportArgs,
  onProgress?: (created: number) => void,
): Promise<
  { ok: true; totals: ImportTotals } | { ok: false; error: CapabilityErrorDto }
> {
  const totals: ImportTotals = {
    created: 0,
    skippedDup: 0,
    skippedByUser: 0,
    refused: [],
    existingDraftRows: [],
    stopped: false,
  };
  let afterRow: number | undefined;
  do {
    // A call that gives no answer may have saved its batch: the same call once
    // more reports those documents as already there.
    let repeated = false;
    const call = () => importRecords({ ...args, afterRow });
    const result = await call()
      .catch(() => {
        repeated = true;
        return call();
      })
      .catch(() => null);
    if (!result?.ok) {
      if (
        result &&
        afterRow === undefined &&
        result.error.code !== "internal"
      ) {
        return { ok: false, error: result.error };
      }
      totals.stopped = true;
      break;
    }
    const batch = result.data;
    totals.created += batch.created;
    totals.skippedDup += batch.skippedDup;
    totals.skippedByUser += batch.skippedByUser;
    totals.refused.push(...batch.refused);
    // A repeated call also finds the drafts the lost one saved: listed as
    // "already there" they would be imported a second time.
    if (!repeated) totals.existingDraftRows.push(...batch.existingDraftRows);
    onProgress?.(totals.created);
    afterRow = batch.nextRow ?? undefined;
  } while (afterRow !== undefined);
  totals.refused.sort((a, b) => a.row - b.row);
  totals.existingDraftRows.sort((a, b) => a - b);
  return { ok: true, totals };
}
