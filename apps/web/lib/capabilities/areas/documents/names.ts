import type { z } from "zod";
import type { ActionName, Kind } from "@/lib/books";
import type { detail, summary } from "./view";

type IdActs<K extends Kind> =
  | Exclude<ActionName<K>, "update" | "convert" | "record_payment">
  | ("delete" extends ActionName<K> ? "restore" : never);

type NamesOf<K extends Kind> =
  | `search_${K}s`
  | `get_${K}`
  | `create_${K}`
  | ("update" extends ActionName<K> ? `update_${K}` : never)
  | `${IdActs<K>}_${K}`
  | ("record_payment" extends ActionName<K> ? `record_payment_${K}` : never);

/** Every document capability name, built from the action map: a new action adds its name here. */
export type DocumentCapabilityName = { [K in Kind]: NamesOf<K> }[Kind];

/** What a document capability answers, by the prefix of its name. */
export type DocumentCapabilityOutput<N extends DocumentCapabilityName> =
  N extends `search_${string}`
    ? { items: z.infer<typeof summary>[]; total: number }
    : N extends `record_payment_${string}`
      ? z.infer<typeof detail> & {
          paymentId: string;
          notice: "payer_differs" | null;
        }
      : z.infer<typeof detail>;
