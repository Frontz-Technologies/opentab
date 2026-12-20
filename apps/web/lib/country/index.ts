import type { CountryProvider } from "@opentab/country-kit";
import { internationalProvider } from "./providers/international";
import { COUNTRIES } from "./countries";
import { createCountryHost } from "./host";
import { defaultHostDeps } from "./default-host-deps";
import { createCountryRegistry, type CountryRegistry } from "./registry";

export type {
  CountryProvider,
  VatRate,
  TaxOffice,
  CompanyLookupResult,
  TaxCodeMapping,
} from "@opentab/country-kit";

export { encryptField, decryptField } from "./crypto";
export { throttleTestConnection } from "./test-connection-throttle";
export {
  fillMissingVat,
  prepareReceivedFromRow,
} from "./providers/gr/integrations/mydata";
export { generateMyDataQR } from "./providers/gr/integrations/mydata/qr";
export {
  isPurchaseRecord,
  purchaseSupplierOf,
} from "./providers/gr/integrations/mydata/inbound/purchase-record";
export { creditParkReason } from "./providers/gr/integrations/mydata/inbound/park-reason";

// Built on first use: a provider module can import this index while
// countries.ts is still loading, so COUNTRIES is not readable at import time.
let registry: CountryRegistry | undefined;

function countryRegistry(): CountryRegistry {
  registry ??= createCountryRegistry(COUNTRIES, (provider) =>
    createCountryHost(provider, defaultHostDeps),
  );
  return registry;
}

export function getCountryProvider(code: string | null): CountryProvider {
  if (!code) return internationalProvider;
  return countryRegistry().get(code) ?? internationalProvider;
}
