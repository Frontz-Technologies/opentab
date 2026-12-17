// AC-6: widget code cannot import report queries, by alias or relative path.
import path from "node:path";
import { beforeAll, describe, it, expect } from "vitest";
import { ESLint } from "eslint";

const root = path.resolve(__dirname, "..");

// One instance: each ESLint loads the whole flat config, which is slow when
// the machine is busy.
let eslint: ESLint;

beforeAll(async () => {
  eslint = new ESLint({ cwd: root });
  await eslint.lintText("export {};\n", { filePath: path.join(root, "x.ts") });
}, 60_000);

async function restricted(file: string, source: string) {
  const [result] = await eslint.lintText(source, {
    filePath: path.join(root, file),
  });
  return result.messages.filter((m) => m.ruleId === "no-restricted-imports");
}

describe("dashboard widget import rule", () => {
  const cases: [string, string][] = [
    [
      "lib/dashboard-widgets/x.ts",
      'import { a } from "@/lib/reports/queries";',
    ],
    ["lib/dashboard-widgets/x.ts", 'import { a } from "@/lib/reports";'],
    ["lib/dashboard-widgets/x.ts", 'import { a } from "../reports";'],
    ["components/dashboard/x.tsx", 'import { a } from "../../lib/reports";'],
    [
      "components/dashboard/x.tsx",
      'import { a } from "../../lib/reports/queries";',
    ],
  ];
  it.each(cases)("%s rejects %s", async (file, source) => {
    expect(
      await restricted(file, `${source}\nexport const b = a;\n`),
    ).toHaveLength(1);
  });

  it("allows the tool catalogue", async () => {
    expect(
      await restricted(
        "lib/dashboard-widgets/x.ts",
        'import { executeTool } from "@/lib/tool-catalogue";\nexport const b = executeTool;\n',
      ),
    ).toHaveLength(0);
  });
});
