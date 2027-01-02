import type { SourceRecordInput } from "./types";
import { normalizeDocumentNumber } from "@/lib/books";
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
 * The tax ID is normalised with the record's country, else the org's, so a
 * re-read stores what the insert stored.
 */
export function storedIdentityOf(record: IdentityRecord, orgCountry: string) {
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
