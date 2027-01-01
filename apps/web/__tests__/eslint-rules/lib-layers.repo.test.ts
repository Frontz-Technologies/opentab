// The import order of lib/ (lib-layers.cjs), as ESLint enforces it.
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { ORDER, ALLOWED, layerPolicies } = require("../../lib-layers.cjs");

const root = path.resolve(__dirname, "..", "..");
const RULE = "layers/dependencies";

function linter(options: ESLint.Options = {}) {
  return new ESLint({
    cwd: root,
    ruleFilter: ({ ruleId }) => ruleId === RULE,
    ...options,
  });
}

/** The wrong-way pairs in a lint result, as `from > to`, disabled ones too. */
function pairs(results: ESLint.LintResult[]) {
  return results.flatMap((r) =>
    [...r.messages, ...r.suppressedMessages].map(
      (m) => /^Wrong-way import (\S+ > \S+)\./.exec(m.message)?.[1],
    ),
  );
}

describe("lib layers rule", () => {
  let eslint: ESLint;

  beforeAll(async () => {
    eslint = linter();
    await eslint.lintText("export {};\n", {
      filePath: path.join(root, "lib/x.ts"),
    });
  }, 120_000);

  async function lint(file: string, source: string) {
    return pairs(
      await eslint.lintText(`${source}\n`, {
        filePath: path.join(root, file),
      }),
    );
  }

  it.each([
    ["a value import", 'import { a } from "@/lib/inbox";', "inbox"],
    ["a type import", 'import type { A } from "@/lib/inbox";', "inbox"],
    ["import()", 'export const a = () => import("@/lib/inbox");', "inbox"],
    [
      "typeof import()",
      'export type A = typeof import("@/lib/inbox");',
      "inbox",
    ],
    ["a re-export", 'export { a } from "@/lib/inbox";', "inbox"],
    ["export *", 'export * from "@/lib/inbox";', "inbox"],
    ["a relative path", 'import { a } from "../inbox";', "inbox"],
    ["a root file", 'import { a } from "@/lib/session";', "session"],
    ["the worker", 'import { a } from "../../worker";', "entry"],
    ["a page", 'import a from "@/app/layout";', "app"],
    [
      "a component",
      'import a from "@/components/sync-status-notice";',
      "components",
    ],
    ["a hook", 'import a from "@/hooks/use-mobile";', "hooks"],
    ["the i18n setup", 'import a from "@/i18n/request";', "i18n"],
    [
      "a test helper",
      'import a from "@/__tests__/helpers/mailbox-sync";',
      "tests",
    ],
    [
      "a disabled line",
      '// eslint-disable-next-line\nimport { a } from "@/lib/inbox";',
      "inbox",
    ],
  ])("refuses %s from an earlier module", async (_, source, to) => {
    expect(await lint("lib/books/x.ts", source)).toEqual([`books > ${to}`]);
  });

  it("checks root files of lib", async () => {
    expect(
      await lint("lib/utils.ts", 'import { a } from "@/lib/session";'),
    ).toEqual(["utils > session"]);
  });

  it.each(["worker.ts", "instrumentation.ts", "middleware.ts", "scripts/x.ts"])(
    "keeps pages and components out of %s",
    async (file) => {
      expect(
        await lint(
          file,
          'import a from "@/app/layout";\nimport b from "@/components/sync-status-notice";',
        ),
      ).toEqual(["entry > app", "entry > components"]);
    },
  );

  // Folder and file names inside a module do not make it a hook or an entry.
  it.each(["lib/books/hooks/x.ts", "lib/books/worker.ts"])(
    "holds %s to its module",
    async (file) => {
      expect(await lint(file, 'import { a } from "@/lib/inbox";')).toEqual([
        "books > inbox",
      ]);
    },
  );

  it("allows an import of an earlier module", async () => {
    expect(
      await lint("lib/inbox/x.ts", 'import { a } from "@/lib/books";'),
    ).toEqual([]);
  });
});

describe("lib layers list", () => {
  it("names every module and root file of lib once", () => {
    const entries = readdirSync(path.join(root, "lib"), {
      withFileTypes: true,
    }).map((e) => (e.isDirectory() ? e.name : e.name.replace(/\.tsx?$/, "")));
    expect([...ORDER].sort()).toEqual(entries.sort());
  });

  it("allows only wrong-way pairs that still occur", async () => {
    const strict = linter({
      overrideConfig: {
        rules: {
          [RULE]: ["error", { default: "allow", policies: layerPolicies([]) }],
        },
      },
    });
    const found = new Set(
      pairs(
        await strict.lintFiles([
          "lib",
          "worker.ts",
          "instrumentation.ts",
          "middleware.ts",
          "scripts",
        ]),
      ),
    );
    expect([...found].sort()).toEqual([...ALLOWED].sort());
  }, 300_000);
});
