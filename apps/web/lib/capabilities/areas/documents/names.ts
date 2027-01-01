import type { z } from "zod";
import type { ActionName, Kind } from "@/lib/books";
import type { OfferedKind } from "./surfaces";
import type { paymentView } from "./payments";
import type { billSearchOutput } from "./search";
import type { detail, searchItem } from "./view";

type IdActs<K extends Kind> =
  | Exclude<ActionName<K>, "update" | "convert" | "record_payment">
  | ("delete" extends ActionName<K> ? "restore" : never);

type PaymentNames<K extends Kind> =
  "record_payment" extends ActionName<K> ? `record_payment_${K}` : never;

type IssuedNames<K extends Kind> =
  "issue" extends ActionName<K> ? `create_issued_${K}` : never;

type NamesOf<K extends Kind> =
  | `get_${K}`
  | IssuedNames<K>
  | (K extends "supplier_credit" ? never : `search_${K}s`)
  | `create_${K}`
  | ("update" extends ActionName<K> ? `update_${K}` : never)
  | `${IdActs<K>}_${K}`
  | PaymentNames<K>;

/** Every document capability name, built from the action map: a new action adds its name here. */
export type DocumentCapabilityName =
  | { [K in OfferedKind]: NamesOf<K> }[OfferedKind]
  | "search_payments"
  | "get_payment"
  | "void_payment"
  | "resolve_send_invoice"
  | "resolve_send_credit_note"
  | "cancel_copy_invoice"
  | "convert_quote";

export type DocumentCapabilityOutput<N extends DocumentCapabilityName> =
  N extends "convert_quote"
    ? { invoiceId: string; created: boolean }
    : N extends "search_payments"
      ? { items: z.infer<typeof paymentView>[]; total: number }
      : N extends "search_bills"
        ? z.infer<typeof billSearchOutput>
        : N extends `search_${Kind}s`
          ? {
              items: z.infer<typeof searchItem>[];
              total: number;
              nextCursor: string | null;
            }
          : N extends "get_payment" | "void_payment"
            ? z.infer<typeof paymentView>
            : N extends `record_payment_${string}`
              ? z.infer<typeof detail> & {
                  paymentId: string;
                  notice: "payer_differs" | null;
                }
              : N extends `create_${string}`
                ? z.infer<typeof detail> & { replayed: boolean }
                : z.infer<typeof detail>;
