"use strict";

const path = require("path");

const WEB_ROOT = path.resolve(__dirname, "..");
// A package by name, or by a path into packages/country-*; country-kit is the contract.
const BY_NAME = /^@opentab\/country-(?!kit(\/|$))/;
const BY_PATH = /(^|\/)packages\/country-(?!kit(\/|$))/;
const EXEMPT_SUFFIXES = [
  "lib/country/countries.ts",
  "lib/country/providers/greece.ts",
];
const EXEMPT_PREFIX = "lib/country/providers/gr/";

/** The text of a string or template literal; a template gives what precedes its first `${`. */
function literalText(node) {
  if (node?.type === "Literal") return String(node.value);
  if (node?.type === "TemplateLiteral") return node.quasis[0].value.cooked;
  return null;
}

/**
 * Core code goes through @/lib/country, so that a country can be added or
 * changed without touching it. Only the country provider files may import a
 * country package.
 */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      countryPackage:
        "Do not import a country package here: core code uses @/lib/country.",
    },
  },
  create(context) {
    const file = context.filename.split("\\").join("/");
    const exempt =
      EXEMPT_SUFFIXES.some((s) => file.endsWith(s)) ||
      file.includes(EXEMPT_PREFIX);
    if (exempt) return {};

    const isCountryPackage = (source) => {
      if (BY_NAME.test(source)) return true;
      let target = source;
      if (source.startsWith("."))
        target = path.resolve(path.dirname(context.filename), source);
      else if (source.startsWith("@/"))
        target = path.resolve(WEB_ROOT, source.slice(2));
      return BY_PATH.test(target.split("\\").join("/"));
    };
    const check = (node, sourceNode) => {
      const source = literalText(sourceNode);
      if (source !== null && isCountryPackage(source)) {
        context.report({ node, messageId: "countryPackage" });
      }
    };
    const checkSource = (node) => check(node, node.source);

    return {
      ImportDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      ExportAllDeclaration: checkSource,
      ImportExpression: checkSource,
      // `import("x").Y` in a type; older parsers give the string as `argument`.
      TSImportType: (node) =>
        check(node, node.source ?? node.argument?.literal ?? node.argument),
      CallExpression: (node) => {
        if (node.callee.name === "require") check(node, node.arguments[0]);
      },
    };
  },
};

module.exports = rule;
