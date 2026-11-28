"use strict";

const path = require("path");
const fs = require("fs");

/**
 * Turbo runs in strict env mode: an env var that is not allow-listed in the
 * repo-root turbo.json is silently dropped under `pnpm dev` / turbo tasks.
 * This rule flags `process.env.X` reads whose name is not allow-listed.
 */
const BUILTIN_ALLOWED = new Set([
  "NODE_ENV",
  "NEXT_RUNTIME",
  "CI",
  "NEXT_PHASE",
  "PORT",
  "HOSTNAME",
  "TZ",
]);

const allowedNames = new Set();
const allowedPrefixes = [];
let turboLoaded = false;

try {
  const turbo = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../../turbo.json"), "utf-8"),
  );
  const collect = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      if (typeof entry !== "string") continue;
      if (entry.endsWith("*")) allowedPrefixes.push(entry.slice(0, -1));
      else allowedNames.add(entry);
    }
  };
  collect(turbo.globalEnv);
  collect(turbo.globalPassThroughEnv);
  for (const task of Object.values(turbo.tasks || {})) {
    if (task && typeof task === "object") {
      collect(task.env);
      collect(task.passThroughEnv);
    }
  }
  turboLoaded = true;
} catch {
  // No readable turbo.json: the rule does nothing.
}

function isAllowed(name, extraAllow) {
  return (
    BUILTIN_ALLOWED.has(name) ||
    allowedNames.has(name) ||
    extraAllow.includes(name) ||
    allowedPrefixes.some((prefix) => name.startsWith(prefix))
  );
}

function isProcessEnv(node) {
  return (
    node &&
    node.type === "MemberExpression" &&
    !node.computed &&
    node.object.type === "Identifier" &&
    node.object.name === "process" &&
    node.property.type === "Identifier" &&
    node.property.name === "env"
  );
}

/** @type {import("eslint").Rule.RuleModule} */
module.exports = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag reads of env vars that are not allow-listed in turbo.json. Turbo strict env mode silently drops them under `pnpm dev`.",
    },
    schema: [
      {
        type: "object",
        properties: {
          allow: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      notInTurbo:
        "Env var `{{name}}` is not in turbo.json `globalPassThroughEnv`. Turbo strict env mode drops it under `pnpm dev`. Add it there (see the running-local-stack skill).",
    },
  },
  create(context) {
    if (!turboLoaded) return {};
    const extraAllow = (context.options[0] && context.options[0].allow) || [];

    function check(name, node) {
      if (!isAllowed(name, extraAllow)) {
        context.report({ node, messageId: "notInTurbo", data: { name } });
      }
    }

    return {
      MemberExpression(node) {
        if (!isProcessEnv(node.object)) return;
        if (!node.computed && node.property.type === "Identifier") {
          check(node.property.name, node.property);
        } else if (
          node.computed &&
          node.property.type === "Literal" &&
          typeof node.property.value === "string"
        ) {
          check(node.property.value, node.property);
        }
      },
      VariableDeclarator(node) {
        if (!isProcessEnv(node.init) || node.id.type !== "ObjectPattern") {
          return;
        }
        for (const prop of node.id.properties) {
          if (prop.type !== "Property") continue;
          if (prop.key.type === "Identifier") check(prop.key.name, prop.key);
          else if (
            prop.key.type === "Literal" &&
            typeof prop.key.value === "string"
          ) {
            check(prop.key.value, prop.key);
          }
        }
      },
    };
  },
};
