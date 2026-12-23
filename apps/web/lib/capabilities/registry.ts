import { defineRegistry } from "./core/registry";
import { insightCapabilities, insightEntity } from "./areas/insights";

/** Every entity and capability. Add each area here, one line per area. */
export const registry = defineRegistry(
  [insightEntity],
  [...insightCapabilities],
);

export function getCapability(name: string) {
  return registry.get(name);
}
