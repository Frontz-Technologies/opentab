"use strict";

const path = require("path");
const legacyImporters = require("./legacy-shared-db-importers.json");

const WEB_ROOT = path.resolve(__dirname, "..");
const legacy = new Set(legacyImporters);
// The shared pool and the files that hand it out, as paths under the web root.
const SHARED_DB = new Set(["lib/db", "lib/tenancy/pool"]);
const TENANCY_BARREL = "lib/tenancy";
// The system role bypasses row-level security: only the job code and the
// public share routes may use its lookups.
const SYSTEM_LOOKUPS = new Set([
  "lib/tenancy/system",
  "lib/tenancy/system-pool",
]);
const SYSTEM_USERS = [
  "worker.ts",
  "lib/jobs/",
  "app/share/",
  "lib/accountant-package/share-public.ts",
];

/** Where an import source points, relative to the web root, without extension or /index. */
function resolveSource(source, fromFile) {
  if (typeof source !== "string") return null;
  let abs;
  if (source.startsWith("@/")) abs = path.join(WEB_ROOT, source.slice(2));
  else if (source.startsWith("."))
    abs = path.resolve(path.dirname(fromFile), source);
  else return null;
  return path
    .relative(WEB_ROOT, abs)
    .split(path.sep)
    .join("/")
    .replace(/\.(c|m)?[jt]sx?$/, "")
    .replace(/\/index$/, "");
}

/** True when an import source, seen from `fromFile`, names the shared db. */
function isSharedDbSource(source, fromFile) {
  return SHARED_DB.has(resolveSource(source, fromFile));
}

function relPath(file) {
  return path.relative(WEB_ROOT, file).split(path.sep).join("/");
}

function mayUseSystem(file) {
  const rel = relPath(file);
  return (
    rel.startsWith("lib/tenancy/") ||
    rel.startsWith("__tests__/") ||
    SYSTEM_USERS.some((u) => (u.endsWith("/") ? rel.startsWith(u) : rel === u))
  );
}

function isExempt(file) {
  const rel = relPath(file);
  return (
    legacy.has(rel) ||
    rel === "lib/db.ts" ||
    rel.startsWith("lib/tenancy/") ||
    rel.startsWith("__tests__/") ||
    rel.startsWith("e2e/")
  );
}

/**
 * The shared connection is being retired: new code takes a tenant `db`
 * (lib/tenancy). Files that still import it are listed in
 * legacy-shared-db-importers.json, a shrink-only list. Imports are resolved
 * to a real path, so `../../lib/db` is caught and a local `./db` is not.
 */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      sharedDb:
        "Do not import the shared db: take a `db: Db` parameter or use inOrg from @/lib/tenancy.",
      systemLookups:
        "The system role is for jobs and share links only: use inOrg, or put the lookup in lib/jobs.",
    },
  },
  create(context) {
    const file = context.filename;
    const checkShared = !isExempt(file);
    const checkSystem = !mayUseSystem(file);
    const named = (node, name) =>
      (node.specifiers ?? []).some(
        (s) => (s.imported ?? s.local)?.name === name,
      );
    const check = (node, source) => {
      const target = resolveSource(source, file);
      if (checkShared && SHARED_DB.has(target)) {
        context.report({ node, messageId: "sharedDb" });
      }
      if (checkSystem && SYSTEM_LOOKUPS.has(target)) {
        context.report({ node, messageId: "systemLookups" });
      }
    };
    const checkBarrel = (node) => {
      if (!node.source) return;
      if (resolveSource(node.source.value, file) !== TENANCY_BARREL) return;
      if (checkShared && named(node, "appDb")) {
        context.report({ node, messageId: "sharedDb" });
      }
      if (checkSystem && named(node, "system")) {
        context.report({ node, messageId: "systemLookups" });
      }
    };
    return {
      ImportDeclaration: (node) => {
        check(node, node.source.value);
        checkBarrel(node);
      },
      ExportNamedDeclaration: (node) => {
        if (!node.source) return;
        check(node, node.source.value);
        checkBarrel(node);
      },
      ExportAllDeclaration: (node) => check(node, node.source.value),
      ImportExpression: (node) =>
        node.source.type === "Literal" && check(node, node.source.value),
    };
  },
};

module.exports = rule;
module.exports.isSharedDbSource = isSharedDbSource;
