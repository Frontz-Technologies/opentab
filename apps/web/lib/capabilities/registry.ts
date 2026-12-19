import { defineRegistry } from "./core/registry";

/** Every entity and capability. Add each area here, one line per area. */
export const registry = defineRegistry([], []);

export function getCapability(name: string) {
  return registry.get(name);
}
