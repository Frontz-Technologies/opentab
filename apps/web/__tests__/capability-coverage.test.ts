import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registry } from "@/lib/capabilities";
import {
  ACTIONS,
  WRITE_ROUTES,
  resolveEntry,
} from "./helpers/action-permissions";
import { WEB_ROOT, actionFiles } from "./helpers/server-actions";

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
  "app/(app)/credit-notes/actions.ts",
  "app/(app)/quotes/actions.ts",
  "app/(app)/expenses/actions.ts",
  "app/(app)/expenses/edit-actions.ts",
  "app/(app)/expenses/[id]/pdf-fetch-actions.ts",
  "app/(app)/documents/actions.ts",
  "app/(app)/import/[entity]/actions.ts",
  "app/(app)/settings/integrations/mydata/sync-actions.ts",
];

/** Other areas, each PR of the capability layer takes some out. */
const NOT_YET_MOVED = [
  "app/(app)/accountant/actions.ts",
  "app/(app)/accountant/share-actions.ts",
  "app/(app)/dashboard/actions.ts",
  "app/(app)/expenses/categories/actions.ts",
  "app/(app)/reports/actions.ts",
  "app/(app)/settings/account/actions.ts",
  "app/(app)/settings/appearance/actions.ts",
  "app/(app)/settings/general/actions.ts",
  "app/(app)/settings/integrations/[slug]/actions.ts",
  "app/(app)/settings/integrations/connected-apps/actions.ts",
  "app/(app)/settings/integrations/mailbox/actions.ts",
  "app/(app)/settings/integrations/mailbox/control-actions.ts",
  "app/(app)/settings/integrations/mydata/actions.ts",
  "app/(app)/settings/numbering/actions.ts",
  "app/(app)/settings/organisation/actions.ts",
  "lib/actions/ai-settings.ts",
  "lib/actions/ai-threads.ts",
  "lib/actions/user-preferences.ts",
  // A write route reaches the database like an action does.
  ...WRITE_ROUTES.map((r) => r.file),
];

/** Never capabilities, with the reason. */
const EXEMPT: Record<string, string> = {
  "app/(auth)/login/actions.ts": "public demo login, no principal",
};

const LISTED = new Set([
  ...PENDING_DOCUMENT_KIND,
  ...NOT_YET_MOVED,
  ...Object.keys(EXEMPT),
]);

const entriesOf = (file: string) =>
  Object.entries(ACTIONS).filter(([k]) => k.startsWith(`${file}#`));

const files = [...actionFiles(), ...WRITE_ROUTES.map((r) => r.file)];
const moved = files.filter((f) => !LISTED.has(f));

/** Value imports of a source file; type-only imports are free. */
function valueImports(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(path.join(WEB_ROOT, file), "utf8"),
    ts.ScriptTarget.Latest,
  );
  const out: string[] = [];
  for (const node of source.statements) {
    // A re-export is never allowed, also from an allowed module: it could
    // hide code behind the thin action.
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (!node.isTypeOnly) {
        out.push(
          `export from ${(node.moduleSpecifier as ts.StringLiteral).text}`,
        );
      }
      continue;
    }
    if (!ts.isImportDeclaration(node)) continue;
    const clause = node.importClause;
    if (clause?.isTypeOnly) continue;
    const named = clause?.namedBindings;
    const onlyTypes =
      !clause?.name &&
      named &&
      ts.isNamedImports(named) &&
      named.elements.every((e) => e.isTypeOnly);
    if (!onlyTypes) out.push((node.moduleSpecifier as ts.StringLiteral).text);
  }
  return out;
}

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

  it.each(moved)(
    "%s: imports values only from the capability layer",
    (file) => {
      const allowed = ["@/lib/capabilities", "next/navigation"];
      expect(valueImports(file).filter((m) => !allowed.includes(m))).toEqual(
        [],
      );
    },
  );
});
