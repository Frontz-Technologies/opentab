import type { SourceRecordInput } from "./types";
import { normalizeDocumentNumber } from "./normalize-number";
import { documentTaxIdKey } from "./tax-id-key";

type IdentityRecord = Pick<
  SourceRecordInput,
  | "direction"
  | "sourceUid"
  | "bareNumber"
  | "withheldAmount"
  | "counterpartyName"
  | "counterpartyTaxId"
  | "counterpartyCountry"
>;

/**
 * Identity columns a record stores, for the insert and for a re-read.
 * The tax ID is normalised with the record's country, else the organisation's,
 * so a re-read of the same record stores what the insert stored.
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
    counterpartyCountry: record.counterpartyCountry ?? null,
    counterpartyTaxId: record.counterpartyTaxId
      ? documentTaxIdKey(
          record.counterpartyTaxId,
          record.counterpartyCountry,
          orgCountry,
        )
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
