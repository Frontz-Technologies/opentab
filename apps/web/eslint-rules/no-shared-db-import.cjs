"use strict";

const path = require("path");
const legacyImporters = require("./legacy-shared-db-importers.json");

const WEB_ROOT = path.resolve(__dirname, "..");
const legacy = new Set(legacyImporters);
const SHARED_DB_SOURCE = /^(@\/lib|\.{1,2})\/db$/;

/** True when an import source names the shared db module. */
function isSharedDbSource(source) {
  return typeof source === "string" && SHARED_DB_SOURCE.test(source);
}

function isExempt(file) {
  const rel = path.relative(WEB_ROOT, file).split(path.sep).join("/");
  return (
    legacy.has(rel) ||
    rel.startsWith("lib/tenancy/") ||
    rel.startsWith("__tests__/") ||
    rel.startsWith("e2e/")
  );
}

/**
 * The shared connection is being retired: new code takes a tenant `db`
 * (lib/tenancy). Files that still import it are listed in
 * legacy-shared-db-importers.json, a shrink-only list.
 */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      sharedDb:
        "Do not import the shared db: take a `db: Db` parameter or use inOrg from @/lib/tenancy.",
    },
  },
  create(context) {
    if (isExempt(context.filename)) return {};
    const check = (node, source) => {
      if (isSharedDbSource(source)) {
        context.report({ node, messageId: "sharedDb" });
      }
    };
    return {
      ImportDeclaration: (node) => check(node, node.source.value),
      ExportNamedDeclaration: (node) =>
        node.source && check(node, node.source.value),
      ExportAllDeclaration: (node) => check(node, node.source.value),
      ImportExpression: (node) =>
        node.source.type === "Literal" && check(node, node.source.value),
    };
  },
};

module.exports = rule;
module.exports.isSharedDbSource = isSharedDbSource;
