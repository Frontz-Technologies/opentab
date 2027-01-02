// ESLint rules for Vitest files that catch a test which cannot fail or checks nothing.
// Each package passes its own `@vitest/eslint-plugin`: no dependencies here.

const SELF_COMPARE_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual"]);

// `expect(x).toBe(x)` and `expect(true).toBe(true)` pass whatever the code does.
// A side with a call or `new` is left alone: it can compare two real results.
const noSelfCompare = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      same: "This expect compares a value with itself, so it can never fail. Compare it with the expected value.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    const hasCall = (text) => /[(`]/.test(text);
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type !== "MemberExpression" ||
          callee.computed ||
          !SELF_COMPARE_MATCHERS.has(callee.property.name)
        )
          return;
        const subject = callee.object;
        if (
          subject.type !== "CallExpression" ||
          subject.callee.type !== "Identifier" ||
          subject.callee.name !== "expect" ||
          subject.arguments.length !== 1 ||
          node.arguments.length < 1
        )
          return;
        const actual = source.getText(subject.arguments[0]);
        if (actual === source.getText(node.arguments[0]) && !hasCall(actual))
          context.report({ node, messageId: "same" });
      },
    };
  },
};

// An `expect` that a test can skip: `catch`, `.catch()`, a one-sided branch, `&&`.
// `vitest/no-conditional-expect` is not used: it also flags type narrowing.
const noSkippableExpect = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      skipped:
        "This expect may never run, so the test can pass without it. Assert in every branch (or throw in the other one), assert the condition first, add expect.assertions(n), or end the try with expect.unreachable().",
    },
  },
  create(context) {
    const source = context.sourceCode;
    const keys = source.visitorKeys;
    const reported = new Set();
    const text = (n) => source.getText(n);
    const isTestFn = (n) =>
      /^(FunctionExpression|ArrowFunctionExpression)$/.test(n.type) &&
      n.parent?.type === "CallExpression" &&
      /^(it|test)\b/.test(text(n.parent.callee));
    const find = (node, pred) => {
      if (!node || typeof node.type !== "string") return false;
      if (pred(node)) return true;
      return (keys[node.type] ?? []).some((k) =>
        [].concat(node[k] ?? []).some((c) => find(c, pred)),
      );
    };
    const isExpect = (n) =>
      n.type === "CallExpression" &&
      n.callee.type === "Identifier" &&
      n.callee.name === "expect";
    const isUnreachable = (n) =>
      n.type === "CallExpression" && text(n.callee) === "expect.unreachable";
    const ends = (n) =>
      n.type === "ThrowStatement" || isExpect(n) || isUnreachable(n);
    const covered = (branch) => !!branch && find(branch, ends);
    // Statements of the block that holds `stmt`, before and after it.
    const around = (stmt) => {
      const body = stmt.parent?.body ?? stmt.parent?.consequent;
      const list = Array.isArray(body) ? body : [];
      const at = list.indexOf(stmt);
      return at < 0
        ? { before: [], after: [] }
        : { before: list.slice(0, at), after: list.slice(at + 1) };
    };
    const branchesOf = (n) => {
      const list = [n.consequent];
      let alt = n.alternate;
      while (alt?.type === "IfStatement") {
        list.push(alt.consequent);
        alt = alt.alternate;
      }
      list.push(alt ?? null);
      return list;
    };
    const skippable = (up, child) => {
      if (up.type === "CatchClause") {
        const attempt = up.parent;
        return !(
          find(attempt.block, isUnreachable) ||
          around(attempt).after.some((st) => find(st, ends))
        );
      }
      if (up.type === "IfStatement" && child !== up.test)
        return !branchesOf(up).every(covered);
      if (up.type === "ConditionalExpression" && child !== up.test)
        return !covered(up.consequent) || !covered(up.alternate);
      return up.type === "LogicalExpression" && child === up.right;
    };
    // The construct that makes the assertion `node` skippable, or null.
    const culpritOf = (node) => {
      let child = node;
      for (let up = node.parent; up; child = up, up = up.parent) {
        if (isTestFn(up)) return null;
        if (skippable(up, child)) return up;
      }
      return null;
    };
    const isAssertCall = (n) =>
      n.type === "CallExpression" &&
      n.callee.type === "Identifier" &&
      /^expect([A-Z]|$)/.test(n.callee.name);
    const isCatchCallback = (n) =>
      /Function/.test(n.type) && n.parent?.callee?.property?.name === "catch";
    const ancestor = (node, pred) => {
      let up = node;
      while (up && !pred(up)) up = up.parent;
      return up;
    };
    return {
      CallExpression(node) {
        if (!isExpect(node)) return;
        // Skipped whenever the promise resolves, whatever else the test asserts.
        if (ancestor(node, isCatchCallback))
          return context.report({ node, messageId: "skipped" });
        const culprit = culpritOf(node);
        if (!culprit || reported.has(culprit)) return;
        const fn =
          ancestor(culprit, isTestFn) ??
          ancestor(culprit, (n) => /Function/.test(n.type));
        // A test or helper that also asserts for certain can fail: not flagged.
        if (
          fn &&
          (/expect\.(assertions|hasAssertions)\(/.test(text(fn)) ||
            find(fn, (n) => isAssertCall(n) && !culpritOf(n)))
        )
          return;
        reported.add(culprit);
        context.report({ node: culprit, messageId: "skipped" });
      },
    };
  },
};

/**
 * Flat-config block for `files`. `vitest` is the calling package's plugin.
 */
export function vitestTestConfig(vitest, files) {
  return {
    files,
    plugins: {
      vitest,
      "opentab-tests": {
        rules: {
          "no-self-compare-expect": noSelfCompare,
          "no-skippable-expect": noSkippableExpect,
        },
      },
    },
    rules: {
      // A test needs an assertion: `expect`, `expect<Name>` helpers, `expectTypeOf`.
      "vitest/expect-expect": [
        "error",
        {
          // Helpers that assert are named `expect<Something>`.
          assertFunctionNames: [
            "expect",
            "expect*",
            "expect.unreachable",
            "expectTypeOf",
            "assertType",
          ],
        },
      ],
      // Awaits or returns `expect(...).resolves/rejects`, so it cannot float.
      "vitest/valid-expect": ["error", { maxArgs: 2 }],
      "vitest/valid-expect-in-promise": "error",
      "opentab-tests/no-skippable-expect": "error",
      "vitest/no-focused-tests": "error",
      "vitest/no-identical-title": "error",
      "opentab-tests/no-self-compare-expect": "error",
    },
  };
}
