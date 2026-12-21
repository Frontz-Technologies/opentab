import { HostError } from "@opentab/country-kit";
import {
  MYDATA_BASE_URLS,
  type MyDataConfig,
} from "@opentab/country-gr/mydata";
import {
  assertOverrideListed,
  MYDATA_API_BASE_URL_ENV,
  resolveBaseUrl,
} from "@/lib/net-safety";

/**
 * Base URL for every myDATA call: the environment default or
 * MYDATA_API_BASE_URL. An override whose host and port are not allowlisted
 * throws, even if the startup check was skipped, so keys are never sent
 * elsewhere. A bad override is a setup fault: the package sees a fixed code.
 */
export function mydataBaseUrl(
  environment: MyDataConfig["environment"],
): string {
  try {
    const base = resolveBaseUrl(
      MYDATA_API_BASE_URL_ENV,
      MYDATA_BASE_URLS[environment],
    );
    assertOverrideListed(MYDATA_API_BASE_URL_ENV);
    return base;
  } catch {
    throw new HostError("setup");
  }
}
