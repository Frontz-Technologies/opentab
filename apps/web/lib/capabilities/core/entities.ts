/** What a capability works on. One entity per document kind. */
export type EntityDef = {
  /** snake_case, unique in the registry. */
  name: string;
  title: string;
  description: string;
  /** One record per organisation or user, so no `id` in the input. */
  singleton: boolean;
};

export function defineEntity(def: EntityDef): EntityDef {
  return def;
}
