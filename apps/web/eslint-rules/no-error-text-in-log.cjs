"use strict";

const path = require("path");
const legacy = new Set(require("./legacy-error-text-loggers.json"));

const WEB_ROOT = path.resolve(__dirname, "..");
const LEVELS = new Set(["debug", "info", "warn", "error"]);

function isLogCall(node) {
  const { callee } = node;
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    /^log(ger)?$/.test(callee.object.name) &&
    callee.property.type === "Identifier" &&
    LEVELS.has(callee.property.name)
  );
}

/**
 * A log call passes a caught error as `err`, which the logger writes by name,
 * SQLSTATE and constraint. `.message` or `String(x)` in the data would put a
 * full error text in the log. Files in legacy-error-text-loggers.json
 * still do it: a shrink-only list.
 */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      errorText:
        "Pass the caught error as `err` in the log data; the logger writes its name, SQLSTATE and constraint. Not `.message` or `String(err)`.",
    },
  },
  create(context) {
    const rel = path
      .relative(WEB_ROOT, context.filename)
      .split(path.sep)
      .join("/");
    if (legacy.has(rel)) return {};
    let depth = 0;
    return {
      CallExpression(node) {
        if (isLogCall(node)) depth++;
        else if (depth > 0 && node.callee.name === "String") {
          context.report({ node, messageId: "errorText" });
        }
      },
      "CallExpression:exit"(node) {
        if (isLogCall(node)) depth--;
      },
      MemberExpression(node) {
        if (depth > 0 && !node.computed && node.property.name === "message") {
          context.report({ node, messageId: "errorText" });
        }
      },
    };
  },
};

module.exports = rule;
