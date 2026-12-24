"use strict";

const path = require("path");
const legacy = new Set(require("./legacy-error-text-loggers.json"));

const WEB_ROOT = path.resolve(__dirname, "..");
const LEVELS = new Set(["debug", "info", "warn", "error"]);
// A value built from a caught error under one of these names.
const TEXT_KEYS = /^(errorMessage|errorText|stack)$/;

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
 * SQLSTATE and constraint. `.message`, `.stack`, `String(x)`, a template
 * string or a shorthand `{ errorMessage }` in the data keeps the full error
 * text. Files in legacy-error-text-loggers.json still do it: a shrink-only list.
 */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      errorText:
        "Pass the caught error as `err` in the log data; the logger writes its name, SQLSTATE and constraint. Not `.message`, `.stack`, `String(err)` or a template string.",
    },
  },
  create(context) {
    const rel = path
      .relative(WEB_ROOT, context.filename)
      .split(path.sep)
      .join("/");
    if (legacy.has(rel)) return {};
    // Ranges of the data argument of the log calls being visited.
    const data = [];
    const inData = (node) =>
      data.some((r) => node.range[0] >= r[0] && node.range[1] <= r[1]);
    const report = (node) => context.report({ node, messageId: "errorText" });
    return {
      CallExpression(node) {
        if (isLogCall(node) && node.arguments[1]) {
          data.push(node.arguments[1].range);
        } else if (node.callee.name === "String" && inData(node)) {
          report(node);
        }
      },
      "CallExpression:exit"(node) {
        if (isLogCall(node) && node.arguments[1]) data.pop();
      },
      MemberExpression(node) {
        if (
          inData(node) &&
          !node.computed &&
          (node.property.name === "message" || node.property.name === "stack")
        ) {
          report(node);
        }
      },
      TemplateLiteral(node) {
        if (node.expressions.length > 0 && inData(node)) report(node);
      },
      Property(node) {
        if (node.shorthand && inData(node) && TEXT_KEYS.test(node.key.name)) {
          report(node);
        }
      },
    };
  },
};

module.exports = rule;
