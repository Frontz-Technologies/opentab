import { Money } from "@/lib/books";

/** One document (invoice or credit note) built from its CSV rows. */
export interface SaleGroup {
  number: string | null;
  header: Record<string, unknown>;
  lines: Record<string, unknown>[];
  rowNumbers: number[];
}

const CONFLICT_FIELDS = [
  "contactName",
  "contactVatNumber",
  "issueDate",
  "dueDate",
  "currencyCode",
  "total",
  "parentInvoiceNumber",
  "reason",
  "reasonNote",
] as const;

function filled(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Groups CSV rows into documents: rows sharing the same number field (trimmed,
 * case-insensitive) belong to one group keeping the first spelling; a row
 * without a number becomes its own group with number null. Header fields take
 * the first non-empty cell among the group's rows.
 */
export function groupSaleRows(
  rows: { rowNumber: number; data: Record<string, unknown> }[],
  numberField: "invoiceNumber" | "creditNoteNumber",
): SaleGroup[] {
  const groups: SaleGroup[] = [];
  const byNumber = new Map<string, SaleGroup>();

  for (const { rowNumber, data } of rows) {
    const raw = data[numberField];
    const number = typeof raw === "string" ? raw.trim() : "";
    const key = number === "" ? null : number.toLowerCase();

    let group = key === null ? undefined : byNumber.get(key);
    if (!group) {
      group = {
        number: number === "" ? null : number,
        header: {},
        lines: [],
        rowNumbers: [],
      };
      groups.push(group);
      if (key !== null) byNumber.set(key, group);
    }

    group.lines.push(data);
    group.rowNumbers.push(rowNumber);
    for (const [field, value] of Object.entries(data)) {
      if (group.header[field] === undefined && filled(value)) {
        group.header[field] = value;
      }
    }
  }

  return groups;
}

/**
 * The first field (in the fixed comparison order) whose non-empty cells differ
 * across the group's rows; `total` compares numerically, other fields as
 * trimmed text. Null when every field agrees.
 */
export function headerConflict(group: SaleGroup): string | null {
  for (const field of CONFLICT_FIELDS) {
    const values = group.lines.map((line) => line[field]).filter(filled);
    for (let i = 1; i < values.length; i++) {
      const differs =
        field === "total"
          ? !new Money(values[0]).eq(new Money(values[i]))
          : values[0].trim() !== values[i].trim();
      if (differs) return field;
    }
  }
  return null;
}
