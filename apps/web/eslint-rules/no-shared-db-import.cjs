"use strict";

const path = require("path");
const legacyImporters = require("./legacy-shared-db-importers.json");

const WEB_ROOT = path.resolve(__dirname, "..");
const legacy = new Set(legacyImporters);
// The files that keep the shared connection, each with its reason.
const FIXED = {
  "app/api/healthz/route.ts": "pings the connection itself",
  "lib/auth-server.ts": "Better Auth: sign-in runs before a user is known",
  "lib/capabilities/core/context.ts": "the pool the executor opens scopes on",
  "lib/fx/db.ts": "the rate cache belongs to no organisation",
};
// The shared pool and the files that hand it out, as paths under the web root.
const SHARED_DB = new Set(["lib/db", "lib/tenancy/pool"]);
const TENANCY_BARREL = "lib/tenancy";
// The system role bypasses row-level security: only these job files may use it.
// The tenancy barrel does not export it, so the file path is the only way in.
const SYSTEM_LOOKUPS = new Set([
  "lib/tenancy/system",
  "lib/tenancy/system-pool",
]);
const SYSTEM_USERS = [
  "lib/jobs/define-job.ts",
  "lib/jobs/outbox.ts",
  "lib/worker/integration-schedulers.ts",
  "lib/worker/purge-idempotency-keys.ts",
];
// The backup reads every organisation on its own connection: only the backup code may use it.
const BACKUP_LOOKUPS = new Set(["lib/tenancy/backup"]);
const BACKUP_USERS = ["lib/backup/", "lib/worker/backup.ts"];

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

function mayUse(file, users) {
  const rel = relPath(file);
  return (
    rel.startsWith("lib/tenancy/") ||
    rel.startsWith("__tests__/") ||
    users.some((u) => (u.endsWith("/") ? rel.startsWith(u) : rel === u))
  );
}

function isExempt(file) {
  const rel = relPath(file);
  return (
    legacy.has(rel) ||
    Object.hasOwn(FIXED, rel) ||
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
      backupLookups:
        "The backup lookup is for the backup job only (lib/backup, lib/worker/backup.ts).",
      systemLookups:
        "The system role is for the listed job files only: use inOrg.",
    },
  },
  create(context) {
    const file = context.filename;
    const checkShared = !isExempt(file);
    const checkSystem = !mayUse(file, SYSTEM_USERS);
    const checkBackup = !mayUse(file, BACKUP_USERS);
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
      if (checkBackup && BACKUP_LOOKUPS.has(target)) {
        context.report({ node, messageId: "backupLookups" });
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
