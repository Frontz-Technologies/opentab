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
 * A host not allowlisted throws even if the startup check was skipped, so keys
 * are never sent elsewhere. The package sees only a fixed code.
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
