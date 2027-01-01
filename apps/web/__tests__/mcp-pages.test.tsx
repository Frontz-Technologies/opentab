import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const m = vi.hoisted(() => ({
  session: {
    user: { id: "u1", isDemo: false, name: "N", email: "e" },
    role: "owner",
    org: { id: "o1" },
  } as {
    user: { id: string; isDemo: boolean; name: string; email: string };
    role: string;
    org: { id: string };
  },
  connections: [] as {
    clientId: string;
    name: string;
    host: string;
    grantedAt: Date;
    canSuggest: boolean;
  }[],
  offered: ["mcp:read", "offline_access"] as string[],
  describe: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
  getLocale: async () => "en",
}));
vi.mock("@/lib/session", () => ({ getSession: async () => m.session }));
vi.mock("@/lib/tenancy", () => ({
  inOrg: async (_scope: unknown, fn: (db: object) => unknown) => fn({}),
  inUser: async () => [
    { name: "App", redirectUris: ["https://a.example/cb"], disabled: false },
  ],
}));
vi.mock("@/lib/web-context", () => ({
  contextForWeb: async () => ({ org: { timeZone: "UTC" } }),
}));
vi.mock("@/lib/mcp", () => ({
  isMcpEnabled: () => true,
  MCP_WRITE_SCOPE: "mcp:write",
  get OFFERED_SCOPES() {
    return m.offered;
  },
  listConnections: async () => m.connections,
  describeConsent: m.describe,
}));
vi.mock("@/components/layout/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/components/settings/connected-apps-list", () => ({
  ConnectedAppsList: () => null,
}));
vi.mock("@/app/(app)/settings/integrations/connected-apps/actions", () => ({
  disconnectApp: vi.fn(),
}));
vi.mock("@/app/(auth)/consent/consent-client", () => ({
  ConsentClient: () => null,
}));

import ConnectedAppsPage from "../app/(app)/settings/integrations/connected-apps/page";
import ConsentPage from "../app/(auth)/consent/page";

/** First element in the tree whose props satisfy `has`. */
function find(
  node: unknown,
  has: (p: Record<string, any>) => boolean,
): Record<string, any> | null {
  if (!node || typeof node !== "object") return null;
  const el = node as ReactElement<Record<string, any>>;
  const props = el.props ?? {};
  if (has(props)) return props;
  for (const child of [].concat((props.children ?? []) as never)) {
    const hit = find(child, has);
    if (hit) return hit;
  }
  return null;
}

const app = (id: string, canSuggest: boolean) => ({
  clientId: id,
  name: id,
  host: `${id}.example`,
  grantedAt: new Date("2026-12-01T00:00:00Z"),
  canSuggest,
});

describe("connected apps page", () => {
  beforeEach(() => {
    m.connections = [app("a", false), app("b", true)];
    m.offered = ["mcp:read", "offline_access"];
  });

  it("labels each app read only or able to suggest", async () => {
    const list = find(await ConnectedAppsPage(), (p) => Array.isArray(p.apps));
    expect(list!.apps.map((a: { permission: string }) => a.permission)).toEqual(
      ["readOnly", "maySuggest"],
    );
  });

  it("shows the reconnect hint only once write is offered", async () => {
    let list = find(await ConnectedAppsPage(), (p) => Array.isArray(p.apps));
    expect(list!.labels.changeHint).toBeUndefined();
    m.offered = ["mcp:read", "mcp:write", "offline_access"];
    list = find(await ConnectedAppsPage(), (p) => Array.isArray(p.apps));
    expect(list!.labels.changeHint).toBe("changeHint");
  });
});

describe("consent page", () => {
  beforeEach(() => {
    m.describe.mockReset();
    m.describe.mockReturnValue({
      kind: "ok",
      clientName: "App",
      clientHost: "a.example",
      redirectHost: null,
      scopes: ["mcp:read", "mcp:write", "offline_access"],
      canSuggest: true,
    });
  });
  const open = () =>
    ConsentPage({
      searchParams: Promise.resolve({ client_id: "https://a.example/c.json" }),
    });

  it("tells describeConsent whether the person is the demo account", async () => {
    m.session.user.isDemo = true;
    await open();
    expect(m.describe.mock.calls[0][3]).toBe(true);
    m.session.user.isDemo = false;
    await open();
    expect(m.describe.mock.calls[1][3]).toBe(false);
  });

  it("hands the client the read scopes and the write scope apart", async () => {
    const props = find(await open(), (p) => "writeScope" in p);
    expect(props!.scopes).toEqual(["mcp:read", "offline_access"]);
    expect(props!.writeScope).toBe("mcp:write");
  });
});
