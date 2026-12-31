/**
 * Cross-org safety helpers: every Drizzle query on an org-owned table must
 * scope by orgId. See docs/CONVENTIONS.md "Cross-org safety".
 */
export { assertExpenseCategoryInOrg } from "./assert-same-org";
export { sanitizeUntrusted, untrustedText } from "./sanitize";
