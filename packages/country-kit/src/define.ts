import { z } from "zod";
import type { CountryProvider } from "./types";

const fn = z.custom<(...args: never[]) => unknown>(
  (value) => typeof value === "function",
  "must be a function",
);

/**
 * The shape every registered country provider must have. Extra fields are
 * allowed; the provider itself is returned unchanged after a successful parse.
 * Registered codes are exactly two upper-case letters, as the database columns
 * store two. The INTL fallback is not registered, so it is not parsed here.
 */
export const countryProviderSchema = z.looseObject({
  code: z.string().regex(/^[A-Z]{2}$/, "must be two upper-case letters"),
  name: z.string().trim().min(1, "must not be empty"),
  capabilities: z.object({
    taxOfficeList: z.boolean(),
    eInvoicing: z.boolean(),
    taxProjection: z.boolean(),
    vatReport: z.boolean(),
    expenseClassification: z.boolean(),
  }),
  vatRates: z
    .array(
      z.object({
        rate: z.number(),
        label: z.string(),
        isDefault: z.boolean(),
      }),
    )
    .refine((rates) => rates.filter((r) => r.isDefault).length <= 1, {
      message: "more than one default VAT rate",
    }),
  validateTaxId: fn,
  getDefaultVatRate: fn,
  integrations: z
    .array(
      z.looseObject({
        kind: z
          .string()
          .regex(
            /^[a-z0-9]+(-[a-z0-9]+)*$/,
            "kind must be lower-case words joined by hyphens",
          ),
        label: z.string().trim().min(1, "must not be empty"),
        sync: z
          .object({
            everyMs: z.number().int().min(60_000),
            run: fn,
          })
          .optional(),
        outboundHosts: z
          .array(
            z
              .string()
              .refine(
                isCanonicalHost,
                "outbound host is not a canonical bare host name",
              ),
          )
          .optional(),
      }),
    )
    .refine((list) => new Set(list.map((i) => i.kind)).size === list.length, {
      message: "integration kinds must be unique",
    }),
  documentTypes: z.array(z.unknown()),
  requiredContactFields: z.array(z.unknown()),
  lineItemExtensions: z.array(z.unknown()),
  taxRegimes: z.array(z.unknown()),
  numberingRules: z.array(z.unknown()),
});

/** True for a host already in URL form: lower-case, punycode, no port, path or other part. */
function isCanonicalHost(host: string): boolean {
  if (/[\s/\\?#@:[\]%]/.test(host)) return false;
  try {
    return new URL(`https://${host}`).hostname === host;
  } catch {
    return false;
  }
}

/** A provider that breaks the contract: names the country and each issue. */
export class CountryContractError extends Error {
  constructor(
    readonly country: string,
    readonly issues: string[],
  ) {
    super(
      `Country ${country} breaks the provider contract: ${issues.join("; ")}`,
    );
    this.name = "CountryContractError";
  }
}

/** Parses a provider against the contract; throws CountryContractError. */
export function assertCountryProvider(provider: CountryProvider): void {
  const result = countryProviderSchema.safeParse(provider);
  if (result.success) return;
  const code = (provider as { code?: unknown }).code;
  throw new CountryContractError(
    typeof code === "string" ? code : "(no code)",
    result.error.issues.map((i) =>
      [...i.path, i.message].join(i.path.length ? ": " : ""),
    ),
  );
}

/** Checks the contract and returns the provider unchanged. */
export function defineCountry<P extends CountryProvider>(provider: P): P {
  assertCountryProvider(provider);
  return provider;
}
