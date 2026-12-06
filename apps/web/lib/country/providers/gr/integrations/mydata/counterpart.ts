import { detectCountryFromTaxId } from "@/lib/utils";
import type { MyDataCounterpart } from "./types";

/** Country used when the client has none and the VAT number has no usable prefix. */
const DEFAULT_COUNTRY = "GR";

/**
 * Removes the country prefix from a VAT number. myDATA carries the country in
 * its own element, so the number is sent bare. Greece is written "EL" in VIES
 * but also seen as "GR".
 */
export function stripVatPrefix(vatNumber: string, countryCode: string): string {
  const cleaned = vatNumber.trim().replace(/\s/g, "").toUpperCase();
  const prefixes = countryCode === "GR" ? ["EL", "GR"] : [countryCode];
  for (const prefix of prefixes) {
    if (cleaned.startsWith(prefix)) return cleaned.slice(prefix.length);
  }
  return cleaned;
}

/**
 * Country the client is reported under in myDATA.
 * Fallback order when the contact has no country: the VAT number (a VIES
 * prefix such as "DE" or "EL", or 9 digits for Greece), then "GR", which is
 * what the plugin reported for every client before the country was passed in.
 */
export function resolveCounterpartCountry(
  contactCountryCode: string | null,
  vatNumber: string | null,
): string {
  const fromContact = contactCountryCode?.trim().toUpperCase();
  if (fromContact) return fromContact;
  if (vatNumber) {
    const fromVat = detectCountryFromTaxId(vatNumber);
    if (fromVat) return fromVat;
  }
  return DEFAULT_COUNTRY;
}

interface CounterpartSource {
  contactVatNumber: string | null;
  contactName: string;
  contactPostalCode: string | null;
  contactCity: string | null;
}

/**
 * The myDATA counterpart for a client, or undefined for a consumer (no VAT
 * number). myDATA rejects a name for a Greek counterpart (error 220), so name
 * and address are sent for foreign clients only.
 */
export function buildCounterpart(
  source: CounterpartSource,
  country: string,
): MyDataCounterpart | undefined {
  if (!source.contactVatNumber) return undefined;
  const counterpart: MyDataCounterpart = {
    vatNumber: stripVatPrefix(source.contactVatNumber, country),
    country,
    branch: 0,
  };
  if (country === "GR") return counterpart;
  counterpart.name = source.contactName;
  if (source.contactPostalCode && source.contactCity) {
    counterpart.address = {
      postalCode: source.contactPostalCode,
      city: source.contactCity,
    };
  }
  return counterpart;
}
