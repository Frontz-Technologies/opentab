/**
 * Fixed myDATA API bases. No setting, env value or argument can change them.
 * The development host has no `/myDATA` path segment (checked against AADE's
 * published routes); production does.
 */
export const MYDATA_BASE_URLS = {
  production: "https://mydatapi.aade.gr/myDATA",
  sandbox: "https://mydataapidev.aade.gr",
} as const;
