import { unitCodeFor, type NewDocument } from "@/lib/books";
import { contactNameKey } from "@/lib/documents";
import { computeIdempotencyKey } from "../core/idempotency";
import type { SaleGroup } from "./group";
export type SaleKind = "invoice" | "credit_note";
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}
/** The key of an imported document; the kind is in it because one unique index covers invoices and credit notes. */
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
  return computeIdempotencyKey([
    orgId,
    kind,
    "nonum",
    contactNameKey(text(group.header.contactName) ?? ""),
    text(group.header.issueDate) ?? "",
    Number(group.header.total).toString(),
    text(group.lines[0].itemName) ?? "",
    text(group.lines[0].quantity) ?? "",
    text(group.lines[0].unitPrice) ?? "",
    text(group.lines[0].taxRate) ?? "",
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
      counterpartyTaxId: text(header.contactVatNumber) ?? null,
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
