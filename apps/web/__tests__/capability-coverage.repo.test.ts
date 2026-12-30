import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registry } from "@/lib/capabilities";
import {
  ACTIONS,
  WRITE_ROUTES,
  resolveEntry,
} from "./helpers/action-permissions";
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

/** Document kinds: #817 moves them and deletes this list. */
const PENDING_DOCUMENT_KIND = [
  "app/(app)/invoices/actions.ts",
  "app/(app)/invoices/integration-actions.ts",
  "app/(app)/invoices/sale-actions.ts",
  "app/(app)/invoices/sale-form-actions.ts",
  "app/(app)/credit-notes/actions.ts",
  "app/(app)/quotes/actions.ts",
  "app/(app)/expenses/actions.ts",
  "app/(app)/expenses/edit-actions.ts",
  "app/(app)/expenses/[id]/pdf-fetch-actions.ts",
  "app/(app)/documents/actions.ts",
  "app/(app)/import/[entity]/actions.ts",
  "app/(app)/settings/integrations/mydata/sync-actions.ts",
  // A write route reaches the database like an action does.
  ...WRITE_ROUTES.map((r) => r.file),
  "app/(app)/settings/integrations/mailbox/import-actions.ts",
];

/** Files that are not capabilities yet and are not document kinds. Empty. */
const NOT_YET_MOVED: string[] = [];

/** Never capabilities, with the reason. */
const EXEMPT: Record<string, string> = {
  "app/(auth)/login/actions.ts": "public demo login, no principal",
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

const LISTED = new Set([
  ...PENDING_DOCUMENT_KIND,
  ...NOT_YET_MOVED,
  ...Object.keys(EXEMPT),
]);

const entriesOf = (file: string) =>
  Object.entries(ACTIONS).filter(([k]) => k.startsWith(`${file}#`));

const ALLOWED_IMPORTS = ["@/lib/capabilities", "next/navigation"];

const tree = readTree();
const writeRoutes = Object.entries(tree)
  .filter(([f]) => /(^|\/)route\.tsx?$/.test(f))
  .filter(([f, src]) => writeMethodsOf(factsOf(f, src)).length > 0)
  .map(([f]) => f);
const files = [...new Set([...actionFiles(), ...writeRoutes])].sort();
const moved = files.filter((f) => !LISTED.has(f));

/** Every export that is not a capability yet, as "path#export". */
const PENDING_EXPORTS = [
  ...Object.entries(ACTIONS)
    .filter(([, e]) => !("capability" in e))
    .map(([k]) => k),
  ...WRITE_ROUTES.map((r) => `${r.file}#${r.method}`),
];
const LISTS: CoverageLists = {
  pending: [...PENDING_DOCUMENT_KIND, ...NOT_YET_MOVED],
  exempt: EXEMPT,
  pendingExports: PENDING_EXPORTS,
  allowedImports: ALLOWED_IMPORTS,
};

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

  it("lists shrink only: every entry exists and none is already moved", () => {
    const stale = [...LISTED].filter(
      (f) =>
        !files.includes(f) ||
        (entriesOf(f).length > 0 &&
          entriesOf(f).every(([, e]) => "capability" in e)),
    );
    expect(stale).toEqual([]);
  });

  it("warns about what is left", () => {
    console.warn(
      `capabilities: ${PENDING_DOCUMENT_KIND.length} document-kind files wait for #817, ${NOT_YET_MOVED.length} files not moved yet`,
    );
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
    pending: ["app/(app)/old/actions.ts", "app/api/old/route.ts"],
    exempt: {},
    pendingExports: [
      "app/(app)/old/actions.ts#oldOne",
      "app/api/old/route.ts#POST",
    ],
    allowedImports: ALLOWED_IMPORTS,
  };
  const base = {
    "app/(app)/new/actions.ts": THIN,
    "app/(app)/old/actions.ts": `"use server";\nexport async function oldOne() {}\n`,
    "app/api/old/route.ts": "export async function POST() {}\n",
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
    // A write method added to a pending route is not on its list either.
    expect(
      problems({
        "app/api/old/route.ts":
          "export async function POST() {}\nexport async function PUT() {}\n",
      }),
    ).toEqual(["app/api/old/route.ts#PUT: not on the pending list"]);
  });

  it("5. a new export in a pending file", () => {
    const src = `"use server";\nexport async function oldOne() {}\nexport async function sneaky() {}\n`;
    expect(problems({ "app/(app)/old/actions.ts": src })).toEqual([
      "app/(app)/old/actions.ts#sneaky: not on the pending list",
    ]);
  });

  it("a listed file that is gone", () => {
    const { "app/api/old/route.ts": _gone, ...rest } = base;
    expect(coverageProblems(rest, lists)).toEqual([
      "app/api/old/route.ts: listed but missing",
    ]);
  });
});
