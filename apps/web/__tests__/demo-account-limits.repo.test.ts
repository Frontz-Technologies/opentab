import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { API_ROUTES } from "./helpers/action-permissions";

const unnamed = (list: readonly string[]) => [...list].sort();

describe("every server action and route handler is on a list", () => {
  it("lists every route handler of the app", () => {
    const root = join(__dirname, "..", "app");
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name === "route.ts") {
          found.push(path.slice(root.length - 3).replaceAll("\\", "/"));
        }
      }
    };
    walk(root);
    expect(unnamed(Object.keys(API_ROUTES))).toEqual(unnamed(found));
  });
});
