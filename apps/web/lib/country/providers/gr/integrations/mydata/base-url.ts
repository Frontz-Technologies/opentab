import {
  assertOverrideListed,
  MYDATA_API_BASE_URL_ENV,
  resolveBaseUrl,
} from "@/lib/net-safety";
import { MYDATA_BASE_URLS } from "./endpoints";
import type { MyDataConfig } from "./types";

/**
 * The base URL for every myDATA call, reads and writes alike: the default
 * for the environment, or the operator's `MYDATA_API_BASE_URL`. An override
 * whose host and port are not in the allowlist throws, so the keys cannot be
 * sent to it even when the startup check was skipped.
 */
export function mydataBaseUrl(
  environment: MyDataConfig["environment"],
): string {
  const base = resolveBaseUrl(
    MYDATA_API_BASE_URL_ENV,
    MYDATA_BASE_URLS[environment],
  );
  assertOverrideListed(MYDATA_API_BASE_URL_ENV);
  return base;
}
