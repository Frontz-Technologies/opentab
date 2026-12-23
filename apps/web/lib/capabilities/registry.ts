import type { Capability } from "./core/define";
import { defineRegistry } from "./core/registry";
import { accountArea } from "./areas/account";
import { expenseCategoryArea } from "./areas/expense-category";
import { aiSettingsArea } from "./areas/ai-settings";
import { aiThreadArea } from "./areas/ai-thread";
import { connectedAppArea } from "./areas/connected-app";
import { invoiceNumberingArea } from "./areas/invoice-numbering";
import { mailboxArea } from "./areas/mailbox";
import { organisationArea } from "./areas/organisation";
import { productArea } from "./areas/product";
import { userPreferencesArea } from "./areas/user-preferences";

/** Every entity and capability. Add each area to this list, one line per area. */
const areas = [
  productArea,
  expenseCategoryArea,
  invoiceNumberingArea,
  userPreferencesArea,
  accountArea,
  organisationArea,
  mailboxArea,
  connectedAppArea,
  aiSettingsArea,
  aiThreadArea,
] as const;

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
