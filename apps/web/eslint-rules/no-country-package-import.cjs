"use strict";

// Core code goes through @/lib/country; only the country provider files may
// import country packages directly.
const COUNTRY_PACKAGE = /^@opentab\/country-(?!kit(\/|$))/;
const EXEMPT_SUFFIXES = [
  "lib/country/countries.ts",
  "lib/country/providers/greece.ts",
];
const EXEMPT_PREFIX = "lib/country/providers/gr/";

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
    const check = (node, source) => {
      if (exempt || !COUNTRY_PACKAGE.test(source)) return;
      context.report({ node, messageId: "countryPackage" });
    };
    return {
      ImportDeclaration: (node) => check(node, node.source.value),
      ExportNamedDeclaration: (node) => {
        if (!node.source) return;
        check(node, node.source.value);
      },
      ExportAllDeclaration: (node) => check(node, node.source.value),
      ImportExpression: (node) =>
        node.source.type === "Literal" && check(node, node.source.value),
    };
  },
};

module.exports = rule;
