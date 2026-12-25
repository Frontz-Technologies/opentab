import { canonicalTaxId } from "@/lib/contacts";
import { detectCountryFromTaxId } from "@/lib/utils";
import type { MyDataCounterpart } from "@opentab/country-gr/mydata";

/** Country used when the client has none and the VAT number has no usable prefix. */
const DEFAULT_COUNTRY = "GR";

/** A French VAT number is FR, two key characters and the nine-digit SIREN; a bare SIREN starting with letters is not one. */
const FULL_LENGTH: Record<string, number> = { FR: 11 };

/**
 * Strips the country prefix from a VAT number; myDATA carries the country
 * separately. Greece appears as both "EL" and "GR". The letters are cut only
 * when a full number follows them.
 */
export function stripVatPrefix(vatNumber: string, countryCode: string): string {
  const cleaned = vatNumber.trim().replace(/\s/g, "").toUpperCase();
  // A Swiss number is written CHE-…, and the letters are part of it.
  const swiss =
    countryCode === "CH" ? canonicalTaxId(cleaned, "CH", null) : null;
  if (swiss?.number.startsWith("CHE")) return swiss.number;
  const prefixes = countryCode === "GR" ? ["EL", "GR"] : [countryCode];
  for (const prefix of prefixes) {
    const rest = cleaned.slice(prefix.length);
    if (
      cleaned.startsWith(prefix) &&
      rest.length >= (FULL_LENGTH[prefix] ?? 0)
    ) {
      return rest;
    }
  }
  return cleaned;
}

/**
 * Country the client is reported under in myDATA. Falls back to the VAT number
 * prefix (or 9 digits for Greece), then "GR".
 */
export function resolveCounterpartCountry(
  contactCountryCode: string | null,
  vatNumber: string | null,
): string {
  const fromContact = contactCountryCode?.trim().toUpperCase();
  if (fromContact) return fromContact;
  if (vatNumber) {
    const fromVat = detectCountryFromTaxId(vatNumber, DEFAULT_COUNTRY);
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
 * myDATA counterpart for a client; undefined for a consumer without a VAT
 * number. myDATA rejects a name for a Greek counterpart (error 220), so name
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
