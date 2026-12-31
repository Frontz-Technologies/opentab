import { DIRECTION, type Kind } from "./kinds";
import { Money } from "./money";

export type DocState = {
  kind: Kind;
  status: string;
  issuer: "opentab" | "external";
  origin: string;
  paidTotal: string;
  /** An issued credit note is linked to it. */
  credited: boolean;
  openBalance: string;
  deletedAt: Date | null;
};

export type ActionEntry = {
  action: string;
  from: readonly string[];
  to: string | null;
  when?: (d: DocState) => boolean;
  blockedHint?: string | ((d: DocState) => string);
};

export const KIND_STATUSES: Record<Kind, readonly string[]> = {
  invoice: ["draft", "issued", "void"],
  credit_note: ["draft", "issued", "void"],
  debit_note: ["draft", "issued", "void"],
  proforma: ["draft", "issued", "converted", "void"],
  quote: ["draft", "sent", "accepted", "rejected", "converted"],
  bill: ["booked", "void"],
  supplier_credit: ["booked", "void"],
};

const noPayments = (d: DocState): boolean => new Money(d.paidTotal).isZero();
/** Issued elsewhere and kept up to date by a sync, which voids it whatever credits it. */
const syncedElsewhere = (d: DocState): boolean =>
  d.issuer === "external" && d.origin !== "import";
const noPaymentsOrCredits = (d: DocState): boolean =>
  noPayments(d) && (syncedElsewhere(d) || !d.credited);
const hasOpenBalance = (d: DocState): boolean => new Money(d.openBalance).gt(0);
const voidBlockedHint = (d: DocState): string =>
  noPayments(d) ? "void_credit_note" : "void_payment";

/** A credit a supplier sent counts on its own: its bill goes only after it. */
const billVoidHint = (d: DocState): string =>
  noPayments(d) ? "void_supplier_credit" : "void_payment";

const saleDraftEntries = [
  { action: "update", from: ["draft"], to: null },
  { action: "delete", from: ["draft"], to: null },
  { action: "issue", from: ["draft"], to: "issued" },
  { action: "send", from: ["draft", "issued"], to: "issued" },
] as const satisfies readonly ActionEntry[];

// One map for every act, status changes (to) and the rest (to: null).
const MAP = {
  invoice: [
    ...saleDraftEntries,
    {
      action: "record_payment",
      from: ["issued"],
      to: null,
      when: hasOpenBalance,
    },
    {
      action: "void",
      from: ["issued"],
      to: "void",
      when: noPaymentsOrCredits,
      blockedHint: voidBlockedHint,
    },
  ],
  debit_note: [
    ...saleDraftEntries,
    {
      action: "record_payment",
      from: ["issued"],
      to: null,
      when: hasOpenBalance,
    },
    {
      action: "void",
      from: ["issued"],
      to: "void",
      when: noPaymentsOrCredits,
      blockedHint: voidBlockedHint,
    },
  ],
  credit_note: [
    ...saleDraftEntries,
    { action: "void", from: ["issued"], to: "void" },
  ],
  proforma: [
    { action: "update", from: ["draft"], to: null },
    { action: "delete", from: ["draft"], to: null },
    { action: "issue", from: ["draft"], to: "issued" },
    { action: "convert", from: ["issued"], to: "converted" },
    { action: "void", from: ["issued"], to: "void" },
  ],
  quote: [
    { action: "update", from: ["draft"], to: null },
    { action: "delete", from: ["draft"], to: null },
    { action: "send", from: ["draft"], to: "sent" },
    { action: "accept", from: ["sent"], to: "accepted" },
    { action: "reject", from: ["sent"], to: "rejected" },
    { action: "convert", from: ["accepted"], to: "converted" },
  ],
  bill: [
    { action: "update", from: ["booked"], to: null },
    {
      action: "record_payment",
      from: ["booked"],
      to: null,
      when: hasOpenBalance,
    },
    {
      action: "void",
      from: ["booked"],
      to: "void",
      when: (d) => noPayments(d) && !d.credited,
      blockedHint: billVoidHint,
    },
  ],
  supplier_credit: [
    { action: "update", from: ["booked"], to: null },
    { action: "void", from: ["booked"], to: "void" },
  ],
} as const satisfies Record<Kind, readonly ActionEntry[]>;
export const ACTIONS: Record<Kind, readonly ActionEntry[]> = MAP;

export type ActionName<K extends Kind> = (typeof MAP)[K][number]["action"];

// Purchase documents are always external; only sale documents are restricted.
const isExternalSale = (d: DocState): boolean =>
  d.issuer === "external" && DIRECTION[d.kind] === "sale";

const EXTERNAL_ACTIONS: readonly string[] = ["record_payment", "void"];

export function allowedActions(d: DocState): string[] {
  if (d.deletedAt) return ["restore"];
  return ACTIONS[d.kind]
    .filter(
      (e) =>
        e.from.includes(d.status) &&
        (e.when === undefined || e.when(d)) &&
        (!isExternalSale(d) || EXTERNAL_ACTIONS.includes(e.action)),
    )
    .map((e) => e.action);
}

export function resolveAction(
  d: DocState,
  action: string,
): { ok: true; to: string | null } | { ok: false; allowed: string[] } {
  if (d.deletedAt && action === "restore") return { ok: true, to: null };
  const allowed = allowedActions(d);
  const entry = ACTIONS[d.kind].find(
    (e) => e.action === action && allowed.includes(e.action),
  );
  if (entry) return { ok: true, to: entry.to };

  // A refused act whose guard failed names what to do first (e.g. void_payment).
  if (!d.deletedAt) {
    for (const e of ACTIONS[d.kind]) {
      if (e.action !== action || !e.blockedHint || !e.when) continue;
      const hint =
        typeof e.blockedHint === "function" ? e.blockedHint(d) : e.blockedHint;
      if (e.from.includes(d.status) && !e.when(d) && !allowed.includes(hint)) {
        allowed.push(hint);
      }
    }
  }
  return { ok: false, allowed };
}
