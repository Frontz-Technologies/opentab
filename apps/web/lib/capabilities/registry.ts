import type { Capability } from "./core/define";
import { defineRegistry } from "./core/registry";
import { contactArea } from "./areas/contact";
import { productArea } from "./areas/product";

/** Every entity and capability. Add each area to this list, one line per area. */
const areas = [contactArea, productArea] as const;

export const registry = defineRegistry(
  areas.flatMap((a) => a.entities),
  areas.flatMap((a): readonly Capability[] => a.capabilities),
);

type Registered = (typeof areas)[number]["capabilities"][number];

/** The name of every registered capability. */
export type CapabilityName = Registered["name"];

/** What a registered capability returns on success. */
export type CapabilityOutput<N extends CapabilityName> = Exclude<
  Extract<Registered, { name: N }>["outputType"],
  undefined
>;

export function getCapability(name: string) {
  return registry.get(name);
}
