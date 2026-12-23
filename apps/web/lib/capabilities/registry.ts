import { defineRegistry } from "./core/registry";
import { contactArea } from "./areas/contact";
import { productArea } from "./areas/product";

/** Every entity and capability. Add each area to this list, one line per area. */
const areas = [contactArea, productArea];

export const registry = defineRegistry(
  areas.flatMap((a) => a.entities),
  areas.flatMap((a) => a.capabilities),
);

export function getCapability(name: string) {
  return registry.get(name);
}
