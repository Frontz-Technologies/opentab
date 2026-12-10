import fs from "node:fs";
import path from "node:path";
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
  files.push(...folderGuides(""));
  return files;
}

// Folder guides: every nested AGENTS.md, so the paths they name can't rot.
// The root one is already listed; worktrees and dependencies are skipped.
function folderGuides(rel: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(root, rel), {
    withFileTypes: true,
  })) {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (/^(node_modules|\.git|\.turbo|\.research|\.next.*)$/.test(e.name))
        continue;
      if (child === ".claude/worktrees") continue;
      out.push(...folderGuides(child));
    } else if (rel && e.name === "AGENTS.md") {
      out.push(child);
    }
  }
  return out;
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

function scripts(file: string): Record<string, string> {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, file), "utf-8"));
  return pkg.scripts ?? {};
}

describe("docs and skills references", () => {
  it("point at paths that exist", () => {
    const missing: string[] = [];
    for (const rel of mdFiles()) {
      const text = fs.readFileSync(path.join(root, rel), "utf-8");
      const dir = path.dirname(path.join(root, rel));
      const nested = rel.endsWith("/AGENTS.md");
      const prose = text.replace(/```[\s\S]*?```/g, "");
      const raws = [
        ...[...prose.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]),
        ...[...prose.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]),
      ];
      for (const raw of raws) {
        // Folder guides also name files bare ("meta.ts") or from apps/web.
        if (
          nested &&
          !IGNORED.has(raw) &&
          /^[\w@./()-]+\.(ts|tsx|mjs|md|json)$/.test(raw) &&
          ![dir, path.join(root, "apps/web"), root].some((b) => exists(b, raw))
        ) {
          missing.push(`${rel}: ${raw}`);
        }
        const c = cleanCandidate(raw);
        if (!c || IGNORED.has(c)) continue;
        if (!exists(root, c) && !exists(dir, c)) {
          missing.push(`${rel}: ${c}`);
        }
      }
    }
    expect([...new Set(missing)]).toEqual([]);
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
