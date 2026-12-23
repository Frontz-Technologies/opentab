import { beforeEach, describe, expect, it, vi } from "vitest";
import { isForbidden } from "@/components/forms/is-forbidden";
import { registry } from "@/lib/capabilities";
import { PERMISSIONS, type Permission, type Role } from "@/lib/permissions";
import { ACTIONS, WRITE_ROUTES } from "./helpers/action-permissions";
import { actionFiles } from "./helpers/server-actions";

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

// A moved action builds its context from the session; the real builder reads
// the user's time zone from the shared db, which this test forbids.
vi.mock("@/lib/capabilities/core/context", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/capabilities/core/context")>();
  return {
    ...actual,
    contextForWeb: async () =>
      actual.buildContext({
        principal: { orgId: "o1", userId: "u1", role: state.role as Role },
        countryCode: "GR",
        baseCurrency: "EUR",
        locale: "en",
        db: {} as never,
      }),
  };
});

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

function load(file: string): Promise<Record<string, unknown>> {
  return import(/* @vite-ignore */ `@/${file}`);
}

const ROLES: Role[] = ["owner", "admin", "member", "accountant"];

function refusedRoles(permission: Permission | "public"): Role[] {
  if (permission === "public") return [];
  const allowed = PERMISSIONS[permission] as readonly string[];
  return ROLES.filter((r) => !allowed.includes(r));
}

function isRefusal(value: unknown): boolean {
  const refusedByCapability =
    !!value &&
    typeof value === "object" &&
    (value as { ok?: unknown }).ok === false &&
    (value as { error?: { code?: unknown } }).error?.code === "forbidden";
  return refusedByCapability || isForbidden(value);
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

describe("moved actions take their permission from the registry", () => {
  const moved = Object.entries(ACTIONS).filter(([, e]) => e.capability);

  it.each(moved)("%s", (_key, entry) => {
    const def = registry.get(entry.capability!);
    expect(def?.permission).toBe(entry.permission);
    expect(def?.effect).toBe(entry.kind);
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

      // A refused action returns the forbidden result; a throw would reach
      // the screen as an error boundary.
      // A moved action takes form data; the refusal comes before it is read.
      const args = ACTIONS[key]?.capability
        ? [new FormData(), new FormData()]
        : [];
      expect(isRefusal(await fn(...args))).toBe(true);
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
