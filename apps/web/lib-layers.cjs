"use strict";

// Every module and root file of lib/, lowest first: it imports only earlier ones.
// A new one goes right after the last module it imports. Layers only group the order.
const LAYERS = {
  base: [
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
  application: ["auth-server", "session", "capabilities"],
  composition: ["dashboard-widgets", "actions"],
};

const ORDER = Object.values(LAYERS).flat();

// Wrong-way imports that exist today. Only delete lines; a test fails on a stale one.
const ALLOWED = [
  "ai > capabilities",
  "ai > country",
  "ai > invoicing",
  "ai > session",
  "books > entities",
  "country > components",
  "demo > auth-server",
  "entities > country",
  "expenses > components",
  "expenses > inbox",
  "inbox > country",
  "invoicing > components",
  "jobs > accountant-package",
  "jobs > ai",
  "jobs > ai-usage",
  "jobs > country",
  "jobs > document-fetch",
  "jobs > expenses",
  "jobs > files",
  "jobs > fx",
  "jobs > inbox",
  "jobs > mailbox",
  "mailbox > country",
  "permissions > session",
  "utils > country",
];

const LIB = ["lib-module", "lib-file"];
const ABOVE_LIB = ["app", "components", "hooks", "i18n", "entry", "tests"];

/** The `boundaries/dependencies` policies for the order, minus `allowed`. */
function layerPolicies(allowed = ALLOWED) {
  const allow = new Set(allowed);
  const forbid = (from, to, pair) => ({
    from: { element: from },
    disallow: { to: { element: to } },
    message: `Wrong-way import ${pair}. See apps/web/lib-layers.cjs.`,
  });
  const lib = ORDER.flatMap((name, i) => {
    const from = { type: LIB, captured: { name } };
    const open = (to) => !allow.has(`${name} > ${to}`);
    const later = ORDER.slice(i + 1).filter(open);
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
      forbid(
        from,
        { type: ABOVE_LIB.filter(open) },
        `${name} > {{to.element.types.[0]}}`,
      ),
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

module.exports = { ORDER, ALLOWED, layerPolicies };
