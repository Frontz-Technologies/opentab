import type { z } from "zod";
import type { ActionName, Kind } from "@/lib/books";
import type { detail } from "./view";

type IdActs<K extends Kind> =
  | Exclude<ActionName<K>, "update" | "convert" | "record_payment">
  | ("delete" extends ActionName<K> ? "restore" : never);

type NamesOf<K extends Kind> =
  | `get_${K}`
  | `search_${K}s`
  | `create_${K}`
  | ("update" extends ActionName<K> ? `update_${K}` : never)
  | `${IdActs<K>}_${K}`;

/** Every document capability name, built from the action map: a new action adds its name here. */
export type DocumentCapabilityName = { [K in Kind]: NamesOf<K> }[Kind];

/** What a document capability answers: the stored document (the PR with payments adds its prefixes). */
export type DocumentCapabilityOutput<_N extends DocumentCapabilityName> =
  z.infer<typeof detail>;
