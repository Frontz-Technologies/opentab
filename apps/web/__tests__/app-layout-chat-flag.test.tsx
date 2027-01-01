import { describe, it, expect, afterEach, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";

const { sessionRole, sessionDemo, setupState } = vi.hoisted(() => ({
  sessionRole: { current: "owner" },
  sessionDemo: { current: false },
  setupState: { current: "no_key" },
}));

vi.mock("@/lib/ai/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/settings")>()),
  getAiSetupState: vi.fn(async () => setupState.current),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    user: { id: "u1", numberFormat: "us", dateFormat: "MM/DD/YYYY" },
    role: sessionRole.current,
    org: { id: "o1", name: "Org", isDemo: sessionDemo.current },
  })),
}));
vi.mock("@/components/ui/sidebar", () => ({
  SidebarProvider: () => null,
  SidebarInset: () => null,
}));
vi.mock("@/components/ui/tooltip", () => ({ TooltipProvider: () => null }));
vi.mock("@/components/ui/sonner", () => ({ Toaster: () => null }));
vi.mock("@/components/layout/app-sidebar", () => ({ AppSidebar: () => null }));
vi.mock("@/components/layout/mobile-nav", () => ({ MobileNav: () => null }));
vi.mock("@/components/ai/ai-chat-button", () => ({ AiChatButton: () => null }));
vi.mock("@/components/ai/ai-chat-panel", () => ({ AiChatPanel: () => null }));
vi.mock("@/components/demo/demo-banner", () => ({ DemoBanner: () => null }));
vi.mock("@/components/providers/number-format-provider", () => ({
  NumberFormatProvider: () => null,
}));

import AppLayout from "@/app/(app)/layout";
import { AiChatButton } from "@/components/ai/ai-chat-button";
import { AiChatPanel } from "@/components/ai/ai-chat-panel";
import { NumberFormatProvider } from "@/components/providers/number-format-provider";

function elements(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) elements(child, out);
    return out;
  }
  const el = node as ReactElement<{ children?: ReactNode }>;
  out.push(el);
  elements(el.props?.children, out);
  return out;
}

async function layoutHasChatButton(): Promise<boolean> {
  const tree = await AppLayout({ children: null });
  return elements(tree).some((el) => el.type === AiChatButton);
}

async function panelProps() {
  const tree = await AppLayout({ children: null });
  return elements(tree).find((el) => el.type === AiChatPanel)?.props as
    { setup: string; canManage: boolean; demo: boolean } | undefined;
}

describe("app layout assistant setup", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    sessionRole.current = "owner";
    sessionDemo.current = false;
  });

  it("tells the panel when the account is the shared demo", async () => {
    vi.stubEnv("FEATURE_AI_CHAT", "on");
    sessionDemo.current = true;
    expect(await panelProps()).toMatchObject({ demo: true });
  });

  it("hands the panel the setup state and whether the user may open the settings", async () => {
    vi.stubEnv("FEATURE_AI_CHAT", "on");
    expect(await panelProps()).toEqual({
      setup: "no_key",
      canManage: true,
      demo: false,
    });
    sessionRole.current = "accountant";
    expect(await panelProps()).toEqual({
      setup: "no_key",
      canManage: false,
      demo: false,
    });
  });

  it("reports off without asking when the chat feature is off", async () => {
    vi.stubEnv("FEATURE_AI_CHAT", "off");
    expect(await panelProps()).toEqual({
      setup: "off",
      canManage: true,
      demo: false,
    });
  });
});

describe("app layout formats", () => {
  it("takes the user's saved formats from the session", async () => {
    const tree = elements(await AppLayout({ children: null }));
    expect(
      tree.find((el) => el.type === NumberFormatProvider)?.props,
    ).toMatchObject({ value: "us", dateFormat: "MM/DD/YYYY" });
  });
});

describe("app layout chat flag", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders the chat button when FEATURE_AI_CHAT=on", async () => {
    vi.stubEnv("FEATURE_AI_CHAT", "on");
    expect(await layoutHasChatButton()).toBe(true);
  });

  it("leaves it out when FEATURE_AI_CHAT=off", async () => {
    vi.stubEnv("FEATURE_AI_CHAT", "off");
    expect(await layoutHasChatButton()).toBe(false);
  });

  it("leaves it out when unset", async () => {
    vi.stubEnv("FEATURE_AI_CHAT", "");
    expect(await layoutHasChatButton()).toBe(false);
  });

  it("ignores the old NEXT_PUBLIC_ name", async () => {
    vi.stubEnv("FEATURE_AI_CHAT", "");
    vi.stubEnv("NEXT_PUBLIC_FEATURE_AI_CHAT", "on");
    expect(await layoutHasChatButton()).toBe(false);
  });
});
