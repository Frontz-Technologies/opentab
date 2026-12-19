import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS, type Permission, type Role } from "@/lib/permissions";
import { ACTIONS, WRITE_ROUTES } from "./helpers/action-permissions";

const state = vi.hoisted(() => ({
  role: "owner" as string,
  touched: [] as string[],
  enqueued: [] as string[],
}));

vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    user: { id: "u1", name: "U", email: "u@example.test", locale: "en" },
    org: { id: "o1", name: "Org", countryCode: "GR", isDemo: false },
    role: state.role,
  }),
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

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: vi.fn(), get: vi.fn() }),
}));

vi.mock("@/lib/auth-server", () => ({
  auth: {
    api: new Proxy(
      {},
      {
        get(_t, prop) {
          state.touched.push(`auth.${String(prop)}`);
          throw new Error("auth touched");
        },
      },
    ),
  },
}));

vi.mock("@/lib/jobs", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  const record = (name: string) => async () => {
    state.enqueued.push(name);
  };
  return {
    ...original,
    enqueue: record("enqueue"),
    enqueueMydataSync: record("enqueueMydataSync"),
  };
});

const WEB_ROOT = path.resolve(__dirname, "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      out.push(...walk(full));
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const USE_SERVER =
  /^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)*["']use server["']/;

function actionFiles(): string[] {
  return [
    ...walk(path.join(WEB_ROOT, "app")),
    ...walk(path.join(WEB_ROOT, "lib")),
  ]
    .filter((f) => USE_SERVER.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(WEB_ROOT, f).split(path.sep).join("/"))
    .sort();
}

const loaders = import.meta.glob<Record<string, unknown>>(
  ["../app/**/*.{ts,tsx}", "../lib/**/*.{ts,tsx}"],
  { eager: false },
);

function load(file: string): Promise<Record<string, unknown>> {
  const loader = loaders[`../${file}`];
  if (!loader) throw new Error(`cannot load ${file}`);
  return loader();
}

const ROLES: Role[] = ["owner", "admin", "member", "accountant"];

function refusedRoles(permission: Permission | "public"): Role[] {
  if (permission === "public") return [];
  const allowed = PERMISSIONS[permission] as readonly string[];
  return ROLES.filter((r) => !allowed.includes(r));
}

function isRefusal(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  const error = v.error;
  const inError =
    error === "forbidden" ||
    (typeof error === "object" &&
      error !== null &&
      JSON.stringify(error).includes("forbidden"));
  return (
    inError || v.code === "forbidden" || v.success === false || v.ok === false
  );
}

function isForbiddenThrow(err: unknown): boolean {
  return (
    err instanceof Error &&
    ((err as { code?: string }).code === "forbidden" ||
      /Forbidden/.test(err.message))
  );
}

beforeEach(() => {
  state.touched.length = 0;
  state.enqueued.length = 0;
  state.role = "owner";
});

describe("server action permission table", () => {
  const files = actionFiles();

  it("finds the server action files", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(files)(
    "%s: every export has a table entry",
    async (file) => {
      const mod = await load(file);
      const exported = Object.keys(mod).sort();
      const listed = Object.keys(ACTIONS)
        .filter((k) => k.startsWith(`${file}#`))
        .map((k) => k.slice(file.length + 1))
        .sort();
      expect(listed).toEqual(exported);
    },
    60_000,
  );

  it("has no entry for a file that is not a server action file", () => {
    const known = new Set(files);
    const stray = Object.keys(ACTIONS).filter(
      (k) => !known.has(k.slice(0, k.indexOf("#"))),
    );
    expect(stray).toEqual([]);
  });
});

describe("a role without the permission is refused before anything is written", () => {
  const cases = Object.entries(ACTIONS).flatMap(([key, entry]) =>
    entry.kind === "write"
      ? refusedRoles(entry.permission).map(
          (role) => [key, role] as [string, Role],
        )
      : [],
  );

  it("covers a refused role for most writes", () => {
    expect(cases.length).toBeGreaterThan(100);
  });

  it.each(cases)(
    "%s as %s",
    async (key, role) => {
      const [file, name] = key.split("#") as [string, string];
      const fn = (await load(file))[name] as (...args: unknown[]) => unknown;
      state.role = role;

      let outcome: { threw: unknown } | { value: unknown };
      try {
        outcome = { value: await fn() };
      } catch (err) {
        outcome = { threw: err };
      }

      if ("threw" in outcome) {
        expect(isForbiddenThrow(outcome.threw)).toBe(true);
      } else {
        expect(isRefusal(outcome.value)).toBe(true);
      }
      expect(state.touched).toEqual([]);
      expect(state.enqueued).toEqual([]);
    },
    60_000,
  );
});

describe("write routes", () => {
  const cases = WRITE_ROUTES.flatMap((r) =>
    refusedRoles(r.permission).map((role) => [r.file, role] as [string, Role]),
  );

  it.each(cases)(
    "%s as %s",
    async (file, role) => {
      vi.stubEnv("ENABLE_QUEUE_DASHBOARD", "true");
      state.role = role;
      const mod = await load(file);
      const post = mod.POST as (req: Request) => Promise<Response>;
      const res = await post(
        new Request("http://localhost/x", {
          method: "POST",
          body: JSON.stringify({ importId: "x" }),
        }),
      );
      expect([403, 404]).toContain(res.status);
      expect(state.touched).toEqual([]);
      vi.unstubAllEnvs();
    },
    60_000,
  );
});
