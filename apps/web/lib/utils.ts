import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { randomBytes } from "crypto";
import { EU_COUNTRY_CODES, VIES_TO_ISO_PREFIX } from "./country/eu-codes";

export { EU_COUNTRY_CODES };

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function generateUniqueSlug(base: string): string {
  const slug = slugify(base);
  const suffix = randomBytes(4).toString("hex");
  return `${slug}-${suffix}`;
}

/**
 * The country a tax ID names: by its EU prefix, or Greece for nine bare digits
 * when the organisation is Greek (other digits say nothing about a country).
 */
export function detectCountryFromTaxId(
  taxId: string,
  orgCountryCode: string | null | undefined,
): string | null {
  const cleaned = taxId.trim().replace(/\s/g, "").toUpperCase();
  if (/^\d{9}$/.test(cleaned)) {
    const org = orgCountryCode?.trim().toUpperCase();
    return org === "GR" || org === "EL" ? "GR" : null;
  }
  const euMatch = cleaned.match(/^([A-Z]{2})\d/);
  if (euMatch) {
    const prefix = VIES_TO_ISO_PREFIX.get(euMatch[1]) ?? euMatch[1];
    if (EU_COUNTRY_CODES.has(prefix)) return prefix;
  }
  return null;
}
