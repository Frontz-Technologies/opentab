"use strict";

/**
 * Forms use the shadcn primitives in apps/web/components/ui (Select,
 * Combobox, DatePicker, Checkbox/FormCheckbox) instead of native controls,
 * for consistent styling and locale-aware dates. The ESLint config excludes
 * components/ui/**, where the primitives themselves live.
 */
const BANNED_INPUT_TYPES = new Set([
  "date",
  "datetime-local",
  "month",
  "checkbox",
]);

/** @type {import("eslint").Rule.RuleModule} */
module.exports = {
  meta: {
    type: "problem",
    docs: {
      description:
        'Disallow native `<select>` and `<input type="date|datetime-local|month|checkbox">` in favour of the shadcn primitives in `@/components/ui`.',
    },
    schema: [],
    messages: {
      select:
        "Native `<select>` is not allowed. Use `Select` or `Combobox` from `@/components/ui` (see the adding-ui-component skill).",
      input:
        'Native `<input type="{{type}}">` is not allowed. Use `DatePicker` or `Checkbox`/`FormCheckbox` from `@/components/ui` (see the adding-ui-component skill).',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier") return;

        if (node.name.name === "select") {
          context.report({ node, messageId: "select" });
          return;
        }
        if (node.name.name !== "input") return;

        const typeAttr = node.attributes.find(
          (attr) =>
            attr.type === "JSXAttribute" &&
            attr.name &&
            attr.name.name === "type",
        );
        if (!typeAttr || !typeAttr.value) return;

        let raw = null;
        if (typeAttr.value.type === "Literal") raw = typeAttr.value.value;
        else if (
          typeAttr.value.type === "JSXExpressionContainer" &&
          typeAttr.value.expression.type === "Literal"
        ) {
          raw = typeAttr.value.expression.value;
        }
        if (typeof raw !== "string") return;

        const type = raw.toLowerCase();
        if (BANNED_INPUT_TYPES.has(type)) {
          context.report({ node, messageId: "input", data: { type } });
        }
      },
    };
  },
};
