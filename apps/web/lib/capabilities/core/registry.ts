import type { Capability } from "./define";
import type { EntityDef } from "./entities";

export type Registry = {
  entities: readonly EntityDef[];
  capabilities: readonly Capability[];
  get(name: string): Capability | undefined;
};

/** Builds a registry; throws on a duplicate name or an unknown entity. */
export function defineRegistry(
  entities: readonly EntityDef[],
  capabilities: readonly Capability[],
): Registry {
  const entityNames = new Set(entities.map((e) => e.name));
  if (entityNames.size !== entities.length) {
    throw new Error("capabilities: duplicate entity name");
  }
  const byName = new Map(capabilities.map((c) => [c.name, c]));
  if (byName.size !== capabilities.length) {
    throw new Error("capabilities: duplicate capability name");
  }
  for (const c of capabilities) {
    if (!entityNames.has(c.entity)) {
      throw new Error(`capabilities: ${c.name} has unknown entity ${c.entity}`);
    }
  }
  return { entities, capabilities, get: (name) => byName.get(name) };
}
