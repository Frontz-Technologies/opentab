/**
 * Cross-org safety helpers: every Drizzle query on an org-owned table must
 * scope by orgId. See docs/CONVENTIONS.md "Cross-org safety".
 */
export {
  assertContactInOrg,
  assertExpenseCategoryInOrg,
  assertDocumentInOrg,
  assertFileInOrg,
  assertInvoiceInOrg,
  assertProductsInOrg,
  CROSS_ORG_ACCESS_ERROR,
} from "./assert-same-org";
export { sanitizeUntrusted, untrustedText } from "./sanitize";
export { ContactNotFoundError } from "./contact-not-found";
