"use strict";

/**
 * A file that starts with the "use server" directive may only export async
 * functions. Anything else (constants, Zod schemas, sync functions) fails at
 * runtime or build. Type-only exports are allowed.
 */

/** @type {import("eslint").Rule.RuleModule} */
module.exports = {
  meta: {
    type: "problem",
    docs: {
      description:
        'Enforce that "use server" files only export async functions.',
    },
    schema: [],
    messages: {
      nonAsync:
        '"use server" files may only export async functions; `{{name}}` is not. Move it to another module (e.g. apps/web/lib/entities/) or make it async (see the adding-feature-page skill).',
      reExport:
        'Re-export `{{name}}` from a "use server" file cannot be verified as async. Wrap it: `export async function {{name}}(...args) { return impl(...args); }`.',
    },
  },
  create(context) {
    let hasUseServer = false;
    for (const stmt of context.sourceCode.ast.body) {
      if (stmt.type !== "ExpressionStatement" || !stmt.directive) break;
      if (stmt.directive === "use server") hasUseServer = true;
    }
    if (!hasUseServer) return {};

    const isAsyncFn = (n) =>
      !!n &&
      (n.type === "ArrowFunctionExpression" ||
        n.type === "FunctionExpression" ||
        n.type === "FunctionDeclaration") &&
      n.async;

    return {
      ExportNamedDeclaration(node) {
        if (node.exportKind === "type") return;
        const decl = node.declaration;

        if (decl) {
          if (decl.type === "FunctionDeclaration") {
            if (!decl.async) {
              context.report({
                node: decl,
                messageId: "nonAsync",
                data: { name: decl.id ? decl.id.name : "default" },
              });
            }
          } else if (decl.type === "VariableDeclaration") {
            for (const d of decl.declarations) {
              if (!isAsyncFn(d.init)) {
                context.report({
                  node: d,
                  messageId: "nonAsync",
                  data: {
                    name: d.id.type === "Identifier" ? d.id.name : "unknown",
                  },
                });
              }
            }
          } else if (decl.type === "ClassDeclaration") {
            context.report({
              node: decl,
              messageId: "nonAsync",
              data: { name: decl.id ? decl.id.name : "default" },
            });
          }
          // TS interfaces / type aliases / enums: not runtime function exports
          // the directive cares about; typescript-eslint marks types with
          // exportKind "type" above.
          return;
        }

        for (const spec of node.specifiers) {
          if (spec.exportKind === "type") continue;
          context.report({
            node: spec,
            messageId: "reExport",
            data: { name: spec.exported.name || spec.exported.value },
          });
        }
      },

      ExportDefaultDeclaration(node) {
        if (isAsyncFn(node.declaration)) return;
        context.report({
          node: node.declaration,
          messageId: "nonAsync",
          data: { name: "default" },
        });
      },

      ExportAllDeclaration(node) {
        if (node.exportKind === "type") return;
        context.report({ node, messageId: "reExport", data: { name: "*" } });
      },
    };
  },
};
