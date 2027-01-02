import type { ZodSchema } from "zod";
import type { AliasMap } from "./alias-table";

// A text of the "import" messages, worded by whoever shows it. `column` is the
// column or field the text is about and goes in front of it.
export type ImportMessage = {
  key: string;
  values?: Record<string, string | number>;
  column?: string;
};

// blocked skips the commit; warning commits and surfaces in the preview UI.
export type RowResult<T> =
  | { kind: "ok"; rowNumber: number; data: T; idempotencyKey: string }
  | {
      kind: "warning";
      rowNumber: number;
      data: T;
      idempotencyKey: string;
      messages: ImportMessage[];
    }
  | {
      kind: "blocked";
      rowNumber: number;
      raw: Record<string, string>;
      messages: ImportMessage[];
    };

// A row that was not imported, with its cells as uploaded.
export type RefusedRow = {
  row: number;
  cells: Record<string, string>;
  messages: ImportMessage[];
};

// A row that adds nothing: what it says is there already.
export type SkippedRow = { row: number; message: ImportMessage };

export const skippedRow = (row: number): SkippedRow => ({
  row,
  message: { key: "skippedAlreadyThere" },
});

export interface RunCounts {
  created: number;
  skipped: SkippedRow[];
  refused: RefusedRow[];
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
  // Validator parses these in the user's number format first, so the row schema
  // only sees "1234.56". A missing required amount is a row error.
  amountFields?: Record<string, 2 | 4>;
  // Highest value an amount column may hold (a tax rate is at most 100).
  amountMax?: Record<string, number>;
  // List a 2-decimal column (such as a rate) to read "1.500" strictly: asked, not
  // guessed. Quantities (4 decimals) are always strict.
  strictAmounts?: readonly string[];
  // Also refuse a row whose quantity x unit price, tax included, is above
  // the money limit. Needs quantity, unitPrice and taxRate columns.
  checksLineTotal?: boolean;
  // Per-row Zod schema. Unmapped optional fields default to null/empty
  // before parsing — handled in validator.ts.
  rowSchema: ZodSchema<T>;
  // True when rows of one file with this key are separate records, not one said twice.
  repeatsAreSeparate?(row: T): boolean;
  // Returns a stable hash key tuple. Engine SHA-256s the joined string.
  idempotencyKeyParts(row: T, orgId: string): string[];
}
