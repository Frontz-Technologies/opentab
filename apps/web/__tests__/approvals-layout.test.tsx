import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ openApprovals: vi.fn(), isDemo: false }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("@/lib/db", () => ({
  db: { select: () => ({ from: () => ({ where: async () => [] }) }) },
}));
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    user: { id: "u" },
    org: { id: "o", name: "Org", isDemo: m.isDemo },
    role: "owner",
  }),
}));
vi.mock("@/lib/ai", () => ({
  getAiSetupState: async () => "off",
  isFeatureEnabled: () => false,
}));
vi.mock("../app/(app)/approvals/count", () => ({
  openApprovals: m.openApprovals,
}));

import AppLayout from "../app/(app)/layout";
import { AppSidebar } from "../components/layout/app-sidebar";
import { MobileNav } from "../components/layout/mobile-nav";

/** Every element of the returned tree, depth first. */
function elements(node: unknown, out: { type: unknown; props: any }[] = []) {
  if (Array.isArray(node)) node.forEach((n) => elements(n, out));
  else if (node && typeof node === "object" && "props" in node) {
    const el = node as { type: unknown; props: { children?: unknown } };
    out.push(el as never);
    elements(el.props.children, out);
  }
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.isDemo = false;
});

describe("the app layout", () => {
  it("passes the count to the sidebar and the mobile menu", async () => {
    m.openApprovals.mockResolvedValue(3);
    const tree = elements(await AppLayout({ children: null }));
    expect(tree.find((e) => e.type === AppSidebar)?.props.approvals).toBe(3);
    expect(tree.find((e) => e.type === MobileNav)?.props.approvals).toBe(3);
  });

  it("does not ask for the demo account, which may not read suggestions", async () => {
    m.isDemo = true;
    const tree = elements(await AppLayout({ children: null }));
    expect(tree.find((e) => e.type === AppSidebar)?.props.approvals).toBe(0);
    expect(m.openApprovals).not.toHaveBeenCalled();
  });

  it("still renders, with no entry, when the count fails", async () => {
    m.openApprovals.mockRejectedValue(new Error("down"));
    const tree = elements(await AppLayout({ children: null }));
    expect(tree.find((e) => e.type === AppSidebar)?.props.approvals).toBe(0);
  });
});
