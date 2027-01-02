/**
 * Only MYDATA_API_BASE_URL replaces these, and only for a host in
 * OUTBOUND_ALLOWED_HOSTS. Only production has the /myDATA path.
 */
export const MYDATA_BASE_URLS = {
  production: "https://mydatapi.aade.gr/myDATA",
  sandbox: "https://mydataapidev.aade.gr",
} as const;

/** The hosts of MYDATA_BASE_URLS; the integration declares these as its outbound hosts. */
export const MYDATA_HOSTS: readonly string[] = Object.values(
  MYDATA_BASE_URLS,
).map((url) => new URL(url).hostname);
