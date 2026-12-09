/**
 * Default myDATA API bases. Only `MYDATA_API_BASE_URL` can replace them, for
 * the sync read path (`inbound/request-docs.ts`), and the app refuses to start unless that host:port is in
 * `OUTBOUND_ALLOWED_HOSTS`. No stored setting or argument can change them.
 * The development host has no `/myDATA` path segment (checked against AADE's
 * published routes); production does.
 */
export const MYDATA_BASE_URLS = {
  production: "https://mydatapi.aade.gr/myDATA",
  sandbox: "https://mydataapidev.aade.gr",
} as const;
