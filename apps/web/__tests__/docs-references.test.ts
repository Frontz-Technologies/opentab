import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Docs and agent skills must not point at files or pnpm scripts that don't
// exist. Agents follow these references literally, so a renamed or deleted
// path is caught here instead of in an agent's failed run.
const root = path.resolve(__dirname, "../../..");

// Exact references to skip. Every entry needs a reason.
const IGNORED = new Set<string>([
  // Created locally by copying docker/.env.dev.sample; gitignored.
  "docker/.env",
  // Created locally from apps/web/.env.example; gitignored.
  "apps/web/.env.local",
  // Generic name for any skill file, used in prose in .claude/skills/AGENTS.md.
  "SKILL.md",
]);

const PREFIXES = [
  "apps/",
  "packages/",
  "docs/",
  "docker/",
  "e2e/",
  ".github/",
  ".claude/",
  ".research/",
];
const EXACT = new Set([
  "AGENTS.md",
  "CONTRIBUTING.md",
  "README.md",
  "Makefile",
  "turbo.json",
  "package.json",
  "playwright.config.ts",
  "knip.json",
]);
// pnpm subcommands and tools run through pnpm, not package scripts.
const BUILTINS = new Set([
  "add",
  "dlx",
  "exec",
  "install",
  "i",
  "why",
  "outdated",
  "update",
  "approve-builds",
  "store",
  "env",
  "vitest",
  "tsc",
  "eslint",
  "playwright",
  "drizzle-kit",
  "prettier",
  "next",
  "tsx",
  "knip",
  "turbo",
]);

function mdFiles(): string[] {
  const files = ["AGENTS.md", "CONTRIBUTING.md"];
  for (const e of fs.readdirSync(path.join(root, "docs"))) {
    if (e.endsWith(".md")) files.push(`docs/${e}`);
  }
  const skillsDir = path.join(root, ".claude", "skills");
  for (const e of fs.readdirSync(skillsDir)) {
    if (fs.existsSync(path.join(skillsDir, e, "SKILL.md"))) {
      files.push(`.claude/skills/${e}/SKILL.md`);
    }
  }
  files.push(...folderGuides());
  return files;
}

// Folder guides: every nested AGENTS.md tracked by git, so the paths they name
// can't rot. The root one is already listed; worktrees are skipped.
function folderGuides(): string[] {
  return execFileSync("git", ["ls-files", "*AGENTS.md"], {
    cwd: root,
    encoding: "utf-8",
  })
    .split("\n")
    .map((l) => l.trim())
    .filter((p) => p && path.posix.basename(p) === "AGENTS.md")
    .filter((p) => p.includes("/") && !p.startsWith(".claude/worktrees/"));
}

function cleanCandidate(raw: string): string | null {
  let c = raw
    .trim()
    .replace(/#.*$/, "")
    .replace(/[),.:;]+$/, "")
    .replace(/\/$/, "");
  if (!c || /[<>*{}$\s]/.test(c) || c.includes("...")) return null;
  if (c.startsWith("@/")) c = "apps/web/" + c.slice(2);
  if (!PREFIXES.some((p) => c.startsWith(p)) && !EXACT.has(c)) return null;
  return c;
}

// Import specifiers like `@/lib/session` omit the extension.
function exists(base: string, c: string): boolean {
  return ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].some((ext) =>
    fs.existsSync(path.join(base, c + ext)),
  );
}

function codeSpans(text: string): string[] {
  const fenced = [...text.matchAll(/```[\s\S]*?```/g)].map((m) => m[0]);
  const rest = text.replace(/```[\s\S]*?```/g, "");
  const inline = [...rest.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  return [...inline, ...fenced];
}

// Pure: takes a repo-relative path and its text, resolves against the real
// tree, returns the missing references. Links resolve against the file's own
// folder only. In folder guides, inline file names (`name.ext`) resolve against
// the guide's folder (bare names), or the guide's folder, apps/web and the root.
// `@/` maps to apps/web/.
function checkGuideRefs(relPath: string, text: string): string[] {
  const dir = path.dirname(path.join(root, relPath));
  const nested = relPath.endsWith("/AGENTS.md");
  const prose = text.replace(/```[\s\S]*?```/g, "");
  const missing: string[] = [];

  const linkProse = prose.replace(/`[^`\n]*`/g, "");
  const linkTargets = [
    ...[
      ...linkProse.matchAll(
        /\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/g,
      ),
    ].map((m) => m[1]),
    ...[...linkProse.matchAll(/^\[[^\]]+\]:\s*(\S+)/gm)].map((m) => m[1]),
  ];
  for (const raw of linkTargets) {
    const target = raw.replace(/[?#].*$/, "");
    if (!target || /^(https?:|mailto:)/.test(target)) continue;
    if (/[<>*{}$]/.test(target)) continue;
    const abs = target.startsWith("/")
      ? path.join(root, target)
      : path.resolve(dir, target);
    if (!fs.existsSync(abs)) {
      missing.push(`${relPath}: ${raw}`);
    }
  }

  for (const m of prose.matchAll(/`([^`\n]+)`/g)) {
    const raw = m[1];
    if (
      nested &&
      !IGNORED.has(raw) &&
      /^[\w@./()-]+\.(ts|tsx|mjs|js|md|json|sh|yml|yaml|sql)$/.test(raw)
    ) {
      let ok: boolean;
      if (raw.startsWith("@/")) {
        ok = exists(root, "apps/web/" + raw.slice(2));
      } else if (!raw.includes("/")) {
        ok = exists(dir, raw);
      } else {
        const bases = [dir];
        if (relPath.startsWith("apps/web/")) {
          bases.push(path.join(root, "apps/web"));
        }
        bases.push(root);
        ok = bases.some((base) => exists(base, raw));
      }
      if (!ok) missing.push(`${relPath}: ${raw}`);
      continue;
    }
    const c = cleanCandidate(raw);
    if (!c || IGNORED.has(c)) continue;
    if (!exists(root, c) && !exists(dir, c)) missing.push(`${relPath}: ${c}`);
  }
  return missing;
}

function scripts(file: string): Record<string, string> {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, file), "utf-8"));
  return pkg.scripts ?? {};
}

describe("docs and skills references", () => {
  it("point at paths that exist", () => {
    const missing: string[] = [];
    for (const rel of mdFiles()) {
      missing.push(
        ...checkGuideRefs(rel, fs.readFileSync(path.join(root, rel), "utf-8")),
      );
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it("AC-2: a Markdown link resolves against its own folder only", () => {
    expect(
      checkGuideRefs("e2e/AGENTS.md", "[c](CONTRIBUTING.md)"),
    ).toHaveLength(1);
    expect(checkGuideRefs("e2e/AGENTS.md", "[c](../CONTRIBUTING.md)")).toEqual(
      [],
    );
    expect(
      checkGuideRefs("docs/ARCHITECTURE.md", "[c](CONTRIBUTING.md)"),
    ).toHaveLength(1);
    expect(
      checkGuideRefs(
        "e2e/AGENTS.md",
        "[a](#anchor) [b](https://example.com) [m](mailto:a@b.co)",
      ),
    ).toEqual([]);
  });

  it("AC-3: @/ aliases map to apps/web", () => {
    const rel = "apps/web/lib/tool-catalogue/AGENTS.md";
    expect(checkGuideRefs(rel, "`@/lib/reports/basis.ts`")).toEqual([]);
    expect(checkGuideRefs(rel, "`@/lib/reports/nope.ts`")).toHaveLength(1);
  });

  it("AC-4: a bare name resolves against the guide's own folder", () => {
    expect(
      checkGuideRefs("apps/web/lib/tool-catalogue/AGENTS.md", "`README.md`"),
    ).toHaveLength(1);
    expect(
      checkGuideRefs(
        "apps/web/__tests__/assistant-eval/AGENTS.md",
        "`README.md`",
      ),
    ).toEqual([]);
  });

  it("AC-7: guide-relative paths pass", () => {
    expect(
      checkGuideRefs(
        "apps/web/lib/tool-catalogue/AGENTS.md",
        "`tools/get-tax-set-aside.ts`",
      ),
    ).toEqual([]);
    expect(
      checkGuideRefs(
        "apps/web/__tests__/AGENTS.md",
        "`helpers/mailbox-sync.ts` and `assistant-eval/README.md`",
      ),
    ).toEqual([]);
  });

  it("AC-7 control: a missing guide-relative path fails", () => {
    const rel = "apps/web/lib/tool-catalogue/AGENTS.md";
    expect(checkGuideRefs(rel, "`tools/nope.ts`")).toHaveLength(1);
    expect(checkGuideRefs(rel, "`lib/nope/missing.ts`")).toHaveLength(1);
  });

  it("links with parentheses resolve", () => {
    const rel = "apps/web/lib/country/providers/AGENTS.md";
    expect(
      checkGuideRefs(
        rel,
        "[x](../../../app/(app)/settings/integrations/AGENTS.md)",
      ),
    ).toEqual([]);
    expect(
      checkGuideRefs(rel, "[x](../../../app/(app)/settings/nope/AGENTS.md)"),
    ).toHaveLength(1);
  });

  it("titled and reference links are checked", () => {
    expect(
      checkGuideRefs("e2e/AGENTS.md", '[x](nope.md "title")'),
    ).toHaveLength(1);
    expect(checkGuideRefs("e2e/AGENTS.md", '[x](AGENTS.md "title")')).toEqual(
      [],
    );
    expect(checkGuideRefs("e2e/AGENTS.md", "[x]: nope.md")).toHaveLength(1);
    expect(checkGuideRefs("e2e/AGENTS.md", "[x]: AGENTS.md")).toEqual([]);
  });

  it("more file extensions are checked in guides", () => {
    const rel = "apps/web/lib/tool-catalogue/AGENTS.md";
    expect(checkGuideRefs(rel, "`scripts/nope.sh`")).toHaveLength(1);
    expect(checkGuideRefs(rel, "`nope.yml`")).toHaveLength(1);
  });

  it("a link example in inline code is not checked", () => {
    expect(checkGuideRefs("e2e/AGENTS.md", "`[a](nope.md)`")).toEqual([]);
    expect(checkGuideRefs("e2e/AGENTS.md", "[a](nope.md)")).toHaveLength(1);
  });

  it("a query string on a link is ignored", () => {
    expect(checkGuideRefs("e2e/AGENTS.md", "[x](AGENTS.md?plain=1)")).toEqual(
      [],
    );
    expect(
      checkGuideRefs("e2e/AGENTS.md", "[x](nope.md?plain=1)"),
    ).toHaveLength(1);
  });

  it("a repo-absolute link resolves against the repo root", () => {
    expect(
      checkGuideRefs("e2e/AGENTS.md", "[x](/docs/CONVENTIONS.md)"),
    ).toEqual([]);
    expect(checkGuideRefs("e2e/AGENTS.md", "[x](/docs/nope.md)")).toHaveLength(
      1,
    );
  });

  it("AC-8: the root guide lists every folder guide", () => {
    const text = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
    const line = text
      .split(/\r?\n/)
      .find((l) => l.startsWith("Folders may carry their own `AGENTS.md`"));
    expect(line).toBeDefined();
    const listed = [...(line as string).matchAll(/`([^`]+)`/g)]
      .map((m) => m[1])
      .filter((span) => span.endsWith("/"));
    const expected = folderGuides()
      .map((g) => path.posix.dirname(g) + "/")
      .sort();
    expect(listed.sort()).toEqual(expected);
  });

  it("name pnpm scripts that exist", () => {
    const rootScripts = scripts("package.json");
    const web = scripts("apps/web/package.json");
    const db = scripts("packages/db/package.json");
    const missing: string[] = [];
    for (const rel of mdFiles()) {
      const text = fs.readFileSync(path.join(root, rel), "utf-8");
      for (const span of codeSpans(text)) {
        for (const m of span.matchAll(
          /\bpnpm\s+(?:run\s+)?(?:--filter\s+(\S+)\s+)?([a-z][\w:-]*)/g,
        )) {
          const [, filter, script] = m;
          if (BUILTINS.has(script)) continue;
          const pool = filter?.includes("web")
            ? web
            : filter?.includes("db")
              ? db
              : { ...rootScripts, ...web, ...db };
          if (!(script in pool)) missing.push(`${rel}: pnpm ${script}`);
        }
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });
});
