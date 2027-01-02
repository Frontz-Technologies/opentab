import { greekProvider } from "@opentab/country-gr";
import { MYDATA_HOSTS, type MyDataTransport } from "@opentab/country-gr/mydata";
import { createCountryHost } from "@/lib/country/host";
import { defaultHostDeps } from "@/lib/country/default-host-deps";
import { mydataBaseUrl } from "./base-url";

/** The transport of every myDATA call: the package's host port plus the base URL. */
export const mydataTransport: MyDataTransport = {
  host: createCountryHost(
    { code: greekProvider.code, outboundHosts: MYDATA_HOSTS },
    defaultHostDeps,
  ),
  baseUrl: mydataBaseUrl,
};
