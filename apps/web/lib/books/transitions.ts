import { DIRECTION, type Kind } from "./kinds";
import { Money } from "./money";

export type DocState = {
  kind: Kind;
  status: string;
  issuer: "opentab" | "external";
  paidTotal: string;
  openBalance: string;
  deletedAt: Date | null;
};

export type ActionEntry = {
  action: string;
  from: readonly string[];
  to: string | null;
  when?: (d: DocState) => boolean;
  blockedHint?: string;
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
const hasOpenBalance = (d: DocState): boolean => new Money(d.openBalance).gt(0);

const saleDraftEntries = [
  { action: "update", from: ["draft"], to: null },
  { action: "delete", from: ["draft"], to: null },
  { action: "issue", from: ["draft"], to: "issued" },
  { action: "send", from: ["draft", "issued"], to: "issued" },
] as const satisfies readonly ActionEntry[];

// One map for every act, status changes (to) and the rest (to: null).
export const ACTIONS = {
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
      when: noPayments,
      blockedHint: "void_payment",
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
      when: noPayments,
      blockedHint: "void_payment",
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
      when: noPayments,
      blockedHint: "void_payment",
    },
  ],
  supplier_credit: [
    { action: "update", from: ["booked"], to: null },
    { action: "void", from: ["booked"], to: "void" },
  ],
} as const satisfies Record<Kind, readonly ActionEntry[]>;

/** The action names of a kind, as literal types (the capability names are built from them). */
export type ActionName<K extends Kind> = (typeof ACTIONS)[K][number]["action"];

/** The entries of a kind with the general type, for code that reads `when` and `blockedHint`. */
export const entriesOf = (kind: Kind): readonly ActionEntry[] => ACTIONS[kind];

// Purchase documents are always external; only sale documents are restricted.
const isExternalSale = (d: DocState): boolean =>
  d.issuer === "external" && DIRECTION[d.kind] === "sale";

const EXTERNAL_ACTIONS: readonly string[] = ["record_payment", "void"];

export function allowedActions(d: DocState): string[] {
  if (d.deletedAt) return ["restore"];
  return entriesOf(d.kind)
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
  const entry = entriesOf(d.kind).find(
    (e) => e.action === action && allowed.includes(e.action),
  );
  if (entry) return { ok: true, to: entry.to };

  // A refused act whose guard failed names what to do first (e.g. void_payment).
  if (!d.deletedAt) {
    for (const e of entriesOf(d.kind)) {
      if (e.action !== action || !e.blockedHint || !e.when) continue;
      if (
        e.from.includes(d.status) &&
        !e.when(d) &&
        !allowed.includes(e.blockedHint)
      ) {
        allowed.push(e.blockedHint);
      }
    }
  }
  return { ok: false, allowed };
}
