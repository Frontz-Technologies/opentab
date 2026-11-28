"use strict";

/**
 * OpenTab styles with semantic Tailwind v4 tokens (bg-primary,
 * text-on-surface, ...) defined in apps/web/app/globals.css. Hardcoded
 * colours do not switch between the dark and light themes. Only strings in
 * `className` and in cn/clsx/cva/twMerge calls are inspected.
 */
const CLASS_FNS = new Set(["cn", "clsx", "cva", "twMerge"]);
const PATTERNS = [
  ["hex", /\[#[0-9a-fA-F]{3,8}\]/],
  [
    "palette",
    /\b(?:[a-z]+:)*(?:bg|text|border|ring|outline|fill|stroke|from|via|to|divide|placeholder|caret|accent|decoration|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)(?:\/\d{1,3})?\b/,
  ],
  ["gradient", /\bbtn-gradient\b/],
];

function collectStrings(node, out) {
  if (!node) return;
  switch (node.type) {
    case "Literal":
      if (typeof node.value === "string") out.push([node, node.value]);
      break;
    case "TemplateLiteral":
      for (const q of node.quasis) {
        if (q.value.cooked != null) out.push([node, q.value.cooked]);
      }
      for (const e of node.expressions) collectStrings(e, out);
      break;
    case "ConditionalExpression":
      collectStrings(node.consequent, out);
      collectStrings(node.alternate, out);
      break;
    case "LogicalExpression":
      collectStrings(node.left, out);
      collectStrings(node.right, out);
      break;
  }
}

/** @type {import("eslint").Rule.RuleModule} */
module.exports = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow hardcoded colours and raw Tailwind palette classes in className and class helper calls.",
    },
    schema: [],
    messages: {
      hex: "Hardcoded colour `{{match}}`. Use a semantic token class from apps/web/app/globals.css (see the applying-design-system skill).",
      palette:
        "Raw Tailwind palette class `{{match}}` does not follow the theme. Use a semantic token class (see the applying-design-system skill).",
      gradient:
        "`btn-gradient` is reserved and must not be used in new code (see docs/DESIGN.md).",
    },
  },
  create(context) {
    function check(root) {
      const strings = [];
      collectStrings(root, strings);
      for (const [node, text] of strings) {
        for (const [messageId, re] of PATTERNS) {
          const m = text.match(re);
          if (m) context.report({ node, messageId, data: { match: m[0] } });
        }
      }
    }

    return {
      JSXAttribute(node) {
        if (node.name.name !== "className" || !node.value) return;
        check(
          node.value.type === "JSXExpressionContainer"
            ? node.value.expression
            : node.value,
        );
      },
      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          CLASS_FNS.has(node.callee.name)
        ) {
          for (const arg of node.arguments) check(arg);
        }
      },
    };
  },
};
