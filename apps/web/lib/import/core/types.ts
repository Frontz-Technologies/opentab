import type { ZodSchema } from "zod";
import type { AliasMap } from "./alias-table";

// Per-row outcome from validator.ts. `kind: "blocked"` skips the
// commit; `kind: "warning"` commits with the warning visible in the
// preview UI; `kind: "ok"` is a clean row.
export type RowResult<T> =
  | { kind: "ok"; rowNumber: number; data: T; idempotencyKey: string }
  | {
      kind: "warning";
      rowNumber: number;
      data: T;
      idempotencyKey: string;
      messages: string[];
    }
  | {
      kind: "blocked";
      rowNumber: number;
      raw: Record<string, string>;
      messages: string[];
    };

export interface ImportRunResult {
  created: number;
  skippedDup: number;
  skippedByUser: number;
  failed: number;
  errorCsv: string | null; // populated only when failed > 0
}

// Per-entity descriptor. Each importer file under
// `lib/import/importers/<name>.ts` exports one of these.
export interface ImporterDescriptor<T extends Record<string, unknown>> {
  // Stable key used in the URL: /import/<entityKey>.
  entityKey: string;
  // Human label for the wizard heading and the entity-list "Import"
  // button (driven by the i18n key, this is the fallback).
  label: string;
  // Field names we accept from a CSV. Used by the mapper + the
  // sample-CSV download. Order is the sample-CSV column order.
  fields: Array<{
    name: string;
    required: boolean;
    type: "string" | "number" | "date" | "uuid" | "enum";
    enum?: readonly string[];
    // Tells the AI column matcher what the field is, and what it is not.
    hint?: string;
    // The AI matcher may suggest this field but never fills it unasked.
    confirmOnly?: boolean;
  }>;
  aliases: AliasMap;
  // Amount columns and their decimal places. The validator reads each one in
  // the user's number format before the row schema runs, so the schema only
  // ever sees "1234.56". A required one that is missing is a row error.
  amountFields?: Record<string, 2 | 4>;
  // Highest value an amount column may hold (a tax rate is at most 100).
  amountMax?: Record<string, number>;
  // Amount columns read strictly: a lone separator with three digits after it
  // ("1.500") is asked about, not guessed. Quantities (4 decimals) are always
  // strict; list a 2-decimal column here when it needs the same, such as a rate.
  strictAmounts?: readonly string[];
  // Also refuse a row whose quantity x unit price, tax included, is above
  // the money limit. Needs quantity, unitPrice and taxRate columns.
  checksLineTotal?: boolean;
  // Per-row Zod schema. Unmapped optional fields default to null/empty
  // before parsing — handled in validator.ts.
  rowSchema: ZodSchema<T>;
  // Returns a stable hash key tuple. Engine SHA-256s the joined string.
  idempotencyKeyParts(row: T, orgId: string): string[];
}

// State held by the React wizard between Map and Preview/Commit.
export interface WizardState {
  parsed: { headers: string[]; rows: Record<string, string>[] } | null;
  mapping: Record<string, string | null>;
  autoCreateToggles: Record<string, boolean>;
  validatedRows: RowResult<Record<string, unknown>>[];
  skippedByUser: Set<number>; // rowNumber set
  result: ImportRunResult | null;
}
