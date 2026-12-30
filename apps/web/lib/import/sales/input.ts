import { unitCodeFor, type NewDocument } from "@/lib/books";
import { canonicalTaxId } from "@/lib/contacts";
import { computeIdempotencyKey } from "../core/idempotency";
import { cellText } from "../core/cell-text";
import { readTaxId } from "./contacts";
import type { SaleGroup } from "./group";
export type SaleKind = "invoice" | "credit_note";
function text(value: unknown): string | undefined {
  return typeof value === "string" && cellText(value) !== ""
    ? value
    : undefined;
}
/** A number as one value: "1" and "1.00" are the same amount. */
function num(value: unknown): string {
  return Number(value).toString();
}
/**
 * The key of an imported document; the kind is in it because one unique index
 * covers invoices and credit notes. Every field of the row is in the key,
 * because a field left out makes two different rows one and shifts nth between
 * two files. DE and EL with the same digits give one key on purpose, so that
 * "EL123456789" and "123456789" stay one. The name counts as written, because
 * contacts are also told apart by their spelling.
 */
export function saleImportKey(
  orgId: string,
  kind: SaleKind,
  group: SaleGroup,
  nth: number,
): string {
  if (group.number !== null) {
    const num = group.number.toLowerCase();
    return computeIdempotencyKey([orgId, kind, "num", num]);
  }
  const raw = cellText(group.header.contactVatNumber);
  const readable = readTaxId(raw, null, null);
  const taxPart = readable
    ? readable.number
    : canonicalTaxId(raw, null, null) !== null || raw === ""
      ? ""
      : `?${raw.toUpperCase()}`;
  const line = group.lines[0];
  return computeIdempotencyKey([
    orgId,
    kind,
    "nonum",
    cellText(group.header.contactName),
    taxPart,
    cellText(group.header.issueDate),
    cellText(group.header.dueDate),
    cellText(group.header.currencyCode),
    num(cellText(group.header.total)),
    cellText(line.itemName),
    cellText(line.unit).toLowerCase(),
    num(cellText(line.quantity)),
    num(cellText(line.unitPrice)),
    num(cellText(line.taxRate)),
    cellText(group.header.parentInvoiceNumber).toLowerCase(),
    cellText(group.header.reason),
    cellText(group.header.reasonNote),
    String(nth),
  ]);
}
function lineBase(line: Record<string, unknown>) {
  const trimmed = (text(line.unit) ?? "").trim();
  const word = trimmed.toLowerCase();
  let unit: { unitCode: string | null; description: string | null };
  try {
    unit = { unitCode: unitCodeFor(word), description: null };
  } catch {
    unit = { unitCode: null, description: trimmed };
  }
  return {
    name: text(line.itemName) ?? "",
    quantity: text(line.quantity) ?? "",
    unitPrice: text(line.unitPrice) ?? "",
    rate: text(line.taxRate) ?? "",
    ...unit,
  };
}
function vat(code: "S" | "Z", rate: string) {
  return { taxType: "vat" as const, categoryCode: code, rate };
}
/** The createDocumentOnce input of one group: numbered records the file's amounts as issued elsewhere; unnumbered becomes a draft. Only a credit note carries a reason. */
export function saleDocument(args: {
  orgId: string;
  kind: SaleKind;
  group: SaleGroup;
  amounts: { netAmount: string; categoryCode: "S" | "Z"; taxAmount: string }[];
  contactId: string;
  exchangeRate: string;
  pricesIncludeTax: boolean;
  key: string;
}): NewDocument & { importIdempotencyKey: string } {
  const header = args.group.header;
  const amounts = args.amounts;
  const base = {
    orgId: args.orgId,
    kind: args.kind,
    origin: "import" as const,
    contactId: args.contactId,
    issueDate: text(header.issueDate) ?? "",
    dueDate: text(header.dueDate),
    currencyCode: text(header.currencyCode) ?? "",
    exchangeRate: args.exchangeRate,
    pricesIncludeTax: args.pricesIncludeTax,
    importIdempotencyKey: args.key,
  };
  const reason =
    args.kind === "credit_note"
      ? { reason: text(header.reason), reasonNote: text(header.reasonNote) }
      : {};
  if (args.group.number !== null) {
    return {
      ...base,
      issuer: "external",
      status: "issued",
      number: args.group.number,
      issuedAt: new Date(`${base.issueDate}T00:00:00Z`),
      counterpartyName: text(header.contactName) ?? "",
      counterpartyTaxId:
        readTaxId(text(header.contactVatNumber) ?? "", null, null) !== null
          ? (text(header.contactVatNumber) ?? null)
          : null,
      ...reason,
      content: {
        mode: "recorded",
        lines: args.group.lines.map((line, i) => {
          const { categoryCode: c, netAmount: n, taxAmount: t } = amounts[i];
          const { rate, ...rest } = lineBase(line);
          return {
            ...rest,
            netAmount: n,
            taxes: [{ ...vat(c, rate), baseAmount: n, amount: t }],
          };
        }),
      },
    };
  }
  return {
    ...base,
    issuer: "opentab",
    ...reason,
    content: {
      mode: "computed",
      lines: args.group.lines.map((line, i) => {
        const { rate, ...rest } = lineBase(line);
        return { ...rest, taxes: [vat(amounts[i].categoryCode, rate)] };
      }),
    },
  };
}

// Control characters the database refuses or must not store; tab and line
// breaks are allowed because a quoted CSV cell may hold them.
const UNSTOREABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * The name of the first field of any line whose string value holds a control
 * character the database refuses; null when every cell is storable. The
 * database refuses a NUL byte, so the row is refused with a readable text
 * before any query.
 */
export function unreadableField(group: SaleGroup): string | null {
  for (const line of group.lines) {
    for (const [field, value] of Object.entries(line)) {
      if (typeof value === "string" && UNSTOREABLE.test(value)) {
        return field;
      }
    }
  }
  return null;
}

/**
 * The first required cell of the group that is missing or holds only blanks
 * (spaces, tabs, U+00A0), with its row number; null when every cell is filled.
 */
export function blankCell(
  group: SaleGroup,
): { field: "contactName" | "itemName"; row: number } | null {
  const name = group.header.contactName;
  if (cellText(name) === "") {
    return { field: "contactName", row: group.rowNumbers[0] };
  }
  for (let i = 0; i < group.lines.length; i++) {
    const itemName = group.lines[i].itemName;
    if (cellText(itemName) === "") {
      return { field: "itemName", row: group.rowNumbers[i] };
    }
  }
  return null;
}
