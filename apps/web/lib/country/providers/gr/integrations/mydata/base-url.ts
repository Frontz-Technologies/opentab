import {
  assertOverrideListed,
  MYDATA_API_BASE_URL_ENV,
  resolveBaseUrl,
} from "@/lib/net-safety";
import { MYDATA_BASE_URLS } from "./endpoints";
import type { MyDataConfig } from "./types";

/**
 * Base URL for every myDATA call: the environment default or
 * MYDATA_API_BASE_URL. An override whose host and port are not allowlisted
 * throws, even if the startup check was skipped, so keys are never sent
 * elsewhere.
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
