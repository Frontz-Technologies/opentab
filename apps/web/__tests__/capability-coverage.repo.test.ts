import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registry } from "@/lib/capabilities";
import { ACTIONS, resolveEntry } from "./helpers/action-permissions";
import { actionFiles } from "./helpers/server-actions";
import {
  coverageProblems,
  factsOf,
  readTree,
  writeMethodsOf,
  type CoverageLists,
} from "./helpers/capability-scan";

const state = vi.hoisted(() => ({
  touched: [] as string[],
  runAction: vi.fn(),
}));

vi.mock("@/lib/capabilities", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runAction: state.runAction,
}));

vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        state.touched.push(String(prop));
        throw new Error(`db touched: ${String(prop)}`);
      },
    },
  ),
}));

/** Never capabilities, with the reason. */
const EXEMPT: Record<string, string> = {
  "app/(app)/import/[entity]/temp-file-actions.ts":
    "temporary upload of the import wizard, no record is written",
  "app/api/import/cleanup/route.ts":
    "temporary upload of the import wizard, no record is written; a beacon cannot call an action",
  "app/(auth)/login/actions.ts": "public demo login, no principal",
  "app/(app)/expenses/upload-actions.ts":
    "takes a file's bytes, which no capability input holds; its writes are claim_file and confirm_file",
  "app/(app)/proposals/actions.ts":
    "approving runs the proposals service: a command cannot run inside a command",
  "app/api/ai/chat/route.ts":
    "streams the assistant; its tool calls run capabilities",
  "app/api/mcp/route.ts": "the MCP transport; its tools run capabilities",
  "app/api/auth/[...all]/route.ts": "Better Auth, before any principal exists",
  "app/share/package/[token]/unlock/route.ts":
    "the accountant's link and password, no principal",
  "app/.well-known/oauth-authorization-server/api/auth/route.ts":
    "OAuth discovery, answers the same on every method",
  "app/.well-known/oauth-protected-resource/[[...path]]/route.ts":
    "OAuth discovery, answers the same on every method",
};

const entriesOf = (file: string) =>
  Object.entries(ACTIONS).filter(([k]) => k.startsWith(`${file}#`));

const ALLOWED_IMPORTS = ["@/lib/capabilities", "next/navigation"];

const tree = readTree();
const writeRoutes = Object.entries(tree)
  .filter(([f]) => /(^|\/)route\.tsx?$/.test(f))
  .filter(([f, src]) => writeMethodsOf(factsOf(f, src)).length > 0)
  .map(([f]) => f);
const files = [...new Set([...actionFiles(), ...writeRoutes])].sort();
const moved = files.filter((f) => !(f in EXEMPT));

const LISTS: CoverageLists = {
  exempt: EXEMPT,
  allowedImports: ALLOWED_IMPORTS,
  noSharedDb: ["app/(app)/expenses/upload-actions.ts"],
};

/**
 * The one write that pages run while they render, outside any capability: it
 * adds the fixed system categories of a country, so it is safe to repeat.
 */
const CATEGORY_SEED = "ensureCategoriesSeeded";
const CATEGORY_SEED_CALLERS = [
  "app/(app)/expenses/active-categories.ts",
  "app/(app)/expenses/categories/page.tsx",
  "app/(app)/expenses/new/load-form.ts",
  "lib/demo/populate.ts",
  "lib/expenses/category-seed.ts",
  "lib/import/resolve-expense-rows.ts",
];

beforeEach(() => {
  state.touched.length = 0;
  state.runAction.mockReset();
  state.runAction.mockResolvedValue({ ok: true, data: {} });
});

describe("capability coverage", () => {
  it("moved at least the contact and product files", () => {
    expect(moved).toEqual(
      expect.arrayContaining([
        "app/(app)/contacts/actions.ts",
        "app/(app)/products/actions.ts",
      ]),
    );
  });

  it("exempts only files that exist and are not thin", () => {
    const stale = Object.keys(EXEMPT).filter(
      (f) =>
        !files.includes(f) ||
        (entriesOf(f).length > 0 &&
          entriesOf(f).every(([, e]) => "capability" in e)),
    );
    expect(stale).toEqual([]);
  });

  it("seeds categories only from the places named here", () => {
    const callers = Object.keys(tree)
      .filter((f) => tree[f].includes(`${CATEGORY_SEED}(`))
      .sort();
    expect(callers).toEqual(CATEGORY_SEED_CALLERS);
  });

  it.each(moved)(
    "%s: every export runs a registered capability",
    async (file) => {
      const mod = (await import(/* @vite-ignore */ `@/${file}`)) as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const listed = entriesOf(file);
      expect(Object.keys(mod).sort()).toEqual(
        listed.map(([k]) => k.slice(file.length + 1)).sort(),
      );
      for (const [key, entry] of listed) {
        state.runAction.mockClear();
        await mod[key.slice(file.length + 1)](new FormData(), new FormData());
        const [name] = state.runAction.mock.calls[0] ?? [];
        expect("capability" in entry, key).toBe(true);
        expect(name, key).toBe((entry as { capability: string }).capability);
        expect(registry.get(name)?.effect, key).toBe(resolveEntry(entry).kind);
      }
      expect(state.touched).toEqual([]);
    },
  );

  // Scans the whole source tree; on a busy CI machine it can exceed the default 5 s.
  it("finds nothing wrong in the tree", () => {
    expect(coverageProblems(tree, LISTS)).toEqual([]);
  }, 30_000);
});

/**
 * The check itself: each way past it, tried on a small tree, turns it red.
 */
describe("the coverage check turns red for", () => {
  const THIN = `"use server";
import { runAction } from "@/lib/capabilities";
export async function a() { return runAction("x", {}); }
`;
  const lists: CoverageLists = {
    exempt: { "app/(app)/upload/actions.ts": "takes bytes" },
    allowedImports: ALLOWED_IMPORTS,
    noSharedDb: ["app/(app)/upload/actions.ts"],
  };
  const base = {
    "app/(app)/new/actions.ts": THIN,
    "app/(app)/upload/actions.ts": `"use server";\nimport { putFile } from "@/lib/files";\nexport async function upload() { return putFile; }\n`,
    "lib/ai/tools/add.ts": `import { defaultDueDate } from "@/lib/books";\nimport type { Kind } from "@/lib/books";\n`,
  };
  const problems = (extra: Record<string, string>) =>
    coverageProblems({ ...base, ...extra }, lists);

  it("a clean tree", () => {
    expect(problems({})).toEqual([]);
  });

  it("1. a use-server file outside app and lib", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cov-"));
    try {
      fs.mkdirSync(path.join(dir, "components"));
      const src = `"use server";\nimport { db } from "@/lib/db";\nexport async function z() { return db; }\n`;
      fs.writeFileSync(path.join(dir, "components", "z.ts"), src);
      expect(actionFiles(dir)).toEqual(["components/z.ts"]);
      expect(problems({ "components/z.ts": src })).toEqual([
        "components/z.ts: value import of @/lib/db",
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("2. a function with its own use-server directive", () => {
    const src = `export function Form() {\n  async function save() {\n    "use server";\n  }\n  return save;\n}\n`;
    expect(problems({ "components/form.tsx": src })).toEqual([
      'components/form.tsx: inline "use server" (move it into a capability)',
    ]);
  });

  it("3. a dynamic import inside a thin action", () => {
    const src = THIN.replace(
      "return runAction",
      'const { enqueue } = await import("@/lib/jobs");\n  void enqueue;\n  return runAction',
    );
    expect(problems({ "app/(app)/new/actions.ts": src })).toEqual([
      "app/(app)/new/actions.ts: dynamic import of @/lib/jobs",
    ]);
  });

  it("4. a write route nobody listed", () => {
    const src = `import { db } from "@/lib/db";\nexport async function DELETE() { return db; }\n`;
    expect(problems({ "app/api/fresh/route.ts": src })).toEqual([
      "app/api/fresh/route.ts: value import of @/lib/db",
    ]);
  });

  it("5. an exempt writer that takes the shared db", () => {
    const src = `"use server";\nimport { db } from "@/lib/db";\nexport async function upload() { return db; }\n`;
    expect(problems({ "app/(app)/upload/actions.ts": src })).toEqual([
      "app/(app)/upload/actions.ts: imports the shared db",
    ]);
  });

  it("6. an assistant tool that reaches the database or writes the books", () => {
    expect(
      problems({
        "lib/ai/tools/add.ts": `import { db } from "@/lib/db";\nimport { createSale, defaultDueDate } from "@/lib/books";\n`,
        "lib/ai/tools/all.ts": `import * as books from "@/lib/books";\n`,
      }),
    ).toEqual([
      "lib/ai/tools/add.ts: imports the shared db",
      "lib/ai/tools/add.ts: imports createSale of @/lib/books",
      "lib/ai/tools/all.ts: imports * of @/lib/books",
    ]);
  });

  it("an exempt file that is gone", () => {
    const { "app/(app)/upload/actions.ts": _gone, ...rest } = base;
    expect(coverageProblems(rest, lists)).toEqual([
      "app/(app)/upload/actions.ts: listed but missing",
    ]);
  });
});
