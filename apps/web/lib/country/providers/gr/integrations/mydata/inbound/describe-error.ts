// Turns the error code stored in connector_sync_state.last_error into a
// message group the settings page can translate. The page never shows a raw
// code or response text; only a code that looks like a plain identifier is
// echoed, in a small details line, when it is not in the table.

export type SyncErrorGroup =
  | "auth"
  | "credentialsRemoved"
  | "unreachable"
  | "endpointChanged"
  | "unreadable"
  | "generic";

export interface SyncErrorView {
  group: SyncErrorGroup;
  /** Digits only: AADE error numbers that came with the code. */
  aadeNumbers: string | null;
  /** The code itself, only for a code that is not in the table. */
  details: string | null;
}

const GROUP_BY_CODE: Record<string, SyncErrorGroup> = {
  auth: "auth",
  no_credentials: "credentialsRemoved",
  credentials_removed: "credentialsRemoved",
  rate_limited: "unreachable",
  server_error: "unreachable",
  timeout: "unreachable",
  network: "unreachable",
  endpoint_not_found: "endpointChanged",
  invalid_document: "unreadable",
  pagination_loop: "unreadable",
  aade_error: "unreadable",
  not_xml: "unreadable",
  unsafe_xml: "unreadable",
  unsupported_encoding: "unreadable",
  too_large: "unreadable",
  redirect: "unreadable",
  bad_request: "unreadable",
  invalid_query: "unreadable",
  sync_failed: "generic",
};

const PLAIN_CODE = /^[a-z][a-z0-9_]{0,39}$/;
const NUMBERS = /^\d{1,6}(,\d{1,6}){0,9}$/;

/** `auth`, or `auth:101,102` with AADE error numbers after the colon. */
export function describeSyncError(code: string): SyncErrorView {
  const [base = "", rest] = code.split(":", 2);
  const aadeNumbers = rest !== undefined && NUMBERS.test(rest) ? rest : null;
  const group = Object.hasOwn(GROUP_BY_CODE, base)
    ? GROUP_BY_CODE[base]!
    : "generic";
  const known = Object.hasOwn(GROUP_BY_CODE, base);
  return {
    group,
    aadeNumbers,
    details: !known && PLAIN_CODE.test(base) ? base : null,
  };
}
