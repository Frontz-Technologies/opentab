"use strict";

// Every module and root file of lib/, lowest first: it imports only earlier ones.
// A new one goes right after the last module it imports. Layers only group the order.
const LAYERS = {
  base: [
    "geo",
    "iso-date",
    "csv-cell",
    "pagination",
    "random-uuid",
    "receipt-limits",
    "share-paths",
    "visible-text",
    "content-disposition",
    "safe-redirect",
    "insecure-app-url",
    "sync-notice",
    "theme",
    "auth-errors",
    "auth-client",
    "auth-trusted-origins",
    "escape-html",
    "utils",
    "validation",
    "user-format",
    "currency",
    "config",
    "text-search",
    "ai-shared",
    "permissions",
  ],
  platform: [
    "logging",
    "sentry",
    "redis",
    "rate-limit",
    "net-safety",
    "email",
    "tenancy",
    "db",
    "security",
    "storage",
    "jobs",
    "backup",
    "ai-usage",
  ],
  records: [
    "contacts",
    "books",
    "entities",
    "activities",
    "ai-threads",
    "company",
    "fx",
    "files",
    "ai",
  ],
  intake: ["expenses", "inbox", "document-fetch", "document-files", "mailbox"],
  country: ["country", "business-lookup"],
  features: [
    "reports",
    "invoicing",
    "import",
    "demo",
    "accountant-package",
    "mcp",
  ],
  application: [
    "auth-server",
    "session",
    "authorize",
    "capabilities",
    "web-context",
    "assistant",
  ],
  composition: ["dashboard-widgets", "worker"],
};

const ORDER = Object.values(LAYERS).flat();

const LIB = ["lib-module", "lib-file"];
const ABOVE_LIB = ["app", "components", "hooks", "i18n", "entry", "tests"];

/** The `boundaries/dependencies` policies for the order. */
function layerPolicies() {
  const forbid = (from, to, pair) => ({
    from: { element: from },
    disallow: { to: { element: to } },
    message: `Wrong-way import ${pair}. See apps/web/lib-layers.cjs.`,
  });
  const lib = ORDER.flatMap((name, i) => {
    const from = { type: LIB, captured: { name } };
    const later = ORDER.slice(i + 1);
    return [
      ...(later.length
        ? [
            forbid(
              from,
              { type: LIB, captured: { name: later } },
              `${name} > {{to.element.captured.name}}`,
            ),
          ]
        : []),
      forbid(from, { type: ABOVE_LIB }, `${name} > {{to.element.types.[0]}}`),
    ];
  });
  // Entry files run outside Next.js: no pages, actions or components.
  const entry = forbid(
    { type: "entry" },
    { type: ["app", "components"] },
    "entry > {{to.element.types.[0]}}",
  );
  return [...lib, entry];
}

module.exports = { ORDER, layerPolicies };
