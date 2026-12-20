import type { CountryProvider } from "./types";
import { internationalProvider } from "./providers/international";
import { greeceProvider } from "./providers/gr";

export type {
  CountryProvider,
  VatRate,
  TaxOffice,
  CompanyLookupResult,
  TaxCodeMapping,
} from "./types";

export { enabledIntegrations, integrationNavItems } from "./enablement";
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

// Loaders, so no provider is read while the import graph is still loading.
const providers = new Map<string, () => CountryProvider>([
  ["GR", () => greeceProvider],
]);

export function getCountryProvider(code: string | null): CountryProvider {
  if (!code) return internationalProvider;
  return providers.get(code)?.() ?? internationalProvider;
}
