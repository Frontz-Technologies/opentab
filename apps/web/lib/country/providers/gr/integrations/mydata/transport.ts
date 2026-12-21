import type { CountryHost } from "@opentab/country-kit";
import type { MyDataTransport } from "@opentab/country-gr/mydata";
import { createCountryHost } from "@/lib/country/host";
import { defaultHostDeps } from "@/lib/country/default-host-deps";
import { greeceProvider } from "../../../greece";
import { mydataBaseUrl } from "./base-url";

let host: CountryHost | undefined;

/** The transport of every myDATA call: the package's host port plus the base URL. */
export const mydataTransport: MyDataTransport = {
  // Built on first call: greece.ts and this module import each other.
  get host() {
    host ??= createCountryHost(greeceProvider, defaultHostDeps);
    return host;
  },
  baseUrl: mydataBaseUrl,
};
