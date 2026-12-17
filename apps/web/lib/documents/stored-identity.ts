import type { SourceRecordInput } from "./types";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";

type IdentityRecord = Pick<
  SourceRecordInput,
  | "direction"
  | "sourceUid"
  | "bareNumber"
  | "withheldAmount"
  | "counterpartyName"
  | "counterpartyTaxId"
>;

/**
 * The identity columns a record stores, for the insert and for a re-read.
 * The tax ID is normalised with the organisation's country, never the
 * row's, so a re-read cannot rewrite what the insert stored.
 */
export function storedIdentityOf(
  record: IdentityRecord,
  orgCountry: string | null | undefined,
) {
  return {
    direction: record.direction,
    sourceUid: record.sourceUid ?? null,
    bareNumber: record.bareNumber ?? null,
    withheldAmount: record.withheldAmount ?? null,
    counterpartyName: record.counterpartyName ?? null,
    counterpartyTaxId: record.counterpartyTaxId
      ? normalizeTaxId(record.counterpartyTaxId, orgCountry)
      : null,
  };
}

/** The three number columns of a document number, as every writer stores them. */
export function numberColumnsOf(number: string | null | undefined) {
  return {
    documentNumber: number ?? null,
    bareNumber: number ?? null,
    documentNumberNormalized: number ? normalizeDocumentNumber(number) : null,
  };
}
