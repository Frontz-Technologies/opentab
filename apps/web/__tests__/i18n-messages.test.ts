import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Keeps the next-intl locale files in sync and enforces copy rules.
// See the adding-i18n-strings skill.
const messagesDir = path.resolve(__dirname, "../messages");

type Tree = Record<string, unknown>;

function flatten(obj: Tree, prefix = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [k, v] of flatten(value as Tree, full)) out.set(k, v);
    } else {
      out.set(full, value);
    }
  }
  return out;
}

function placeholders(value: string): string {
  const names = new Set<string>();
  for (const m of value.matchAll(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*[,}]/g)) {
    names.add(m[1]);
  }
  return [...names].sort().join(",");
}

const locales = new Map<string, Map<string, unknown>>();
for (const file of fs.readdirSync(messagesDir)) {
  if (!file.endsWith(".json")) continue;
  const tree = JSON.parse(
    fs.readFileSync(path.join(messagesDir, file), "utf-8"),
  ) as Tree;
  locales.set(file.replace(/\.json$/, ""), flatten(tree));
}

describe("i18n messages", () => {
  const en = locales.get("en");

  it("has an en reference locale", () => {
    expect(en).toBeDefined();
  });

  it("every locale has the same keys", () => {
    for (const [locale, keys] of locales) {
      if (locale === "en") continue;
      const missing = [...en!.keys()].filter((k) => !keys.has(k));
      const extra = [...keys.keys()].filter((k) => !en!.has(k));
      expect({ locale, missing, extra }).toEqual({
        locale,
        missing: [],
        extra: [],
      });
    }
  });

  it("no em-dashes in user-facing copy", () => {
    const offenders: string[] = [];
    for (const [locale, keys] of locales) {
      for (const [key, value] of keys) {
        if (typeof value === "string" && value.includes("—")) {
          offenders.push(`${locale}:${key}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("ICU placeholders match across locales", () => {
    const mismatches: string[] = [];
    for (const [key, enValue] of en!) {
      if (typeof enValue !== "string") continue;
      for (const [locale, keys] of locales) {
        if (locale === "en") continue;
        const value = keys.get(key);
        if (
          typeof value === "string" &&
          placeholders(value) !== placeholders(enValue)
        ) {
          mismatches.push(`${locale}:${key}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});
