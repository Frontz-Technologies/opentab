import { cookies } from "next/headers";
import type { ComponentProps } from "react";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { userPreferences } from "@opentab/db/schema";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { MobileNav } from "@/components/layout/mobile-nav";
import { AiChatButton } from "@/components/ai/ai-chat-button";
import { AiChatPanel } from "@/components/ai/ai-chat-panel";
import { DemoBanner } from "@/components/demo/demo-banner";
import { NumberFormatProvider } from "@/components/providers/number-format-provider";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { getAiSetupState, isFeatureEnabled } from "@/lib/ai";
import { can } from "@/lib/permissions";
import { openApprovals } from "./approvals/count";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const cookieStore = await cookies();
  const sidebarOpen = cookieStore.get("sidebar_state")?.value === "true";

  // A transient DB blip must not crash the app shell, so the formats fall back
  // to the defaults.
  let numberFormat: ComponentProps<typeof NumberFormatProvider>["value"] = "eu";
  let dateFormat: string | undefined;
  try {
    const [prefs] = await db
      .select({
        numberFormat: userPreferences.numberFormat,
        dateFormat: userPreferences.dateFormat,
      })
      .from(userPreferences)
      .where(eq(userPreferences.userId, session.user.id));
    numberFormat = (prefs?.numberFormat ?? "eu") as typeof numberFormat;
    dateFormat = prefs?.dateFormat ?? undefined;
  } catch (err) {
    console.warn("[AppLayout] format lookup failed, using defaults", err);
  }

  // The demo account may not read suggestions; asking would log a refusal per page.
  const approvals = session.org.isDemo
    ? 0
    : await openApprovals().catch(() => 0);
  const chatEnabled = isFeatureEnabled("chat");
  const aiSetup = chatEnabled ? await getAiSetupState(session.org.id) : "off";

  return (
    <NumberFormatProvider value={numberFormat} dateFormat={dateFormat}>
      <TooltipProvider>
        <SidebarProvider
          defaultOpen={sidebarOpen}
          style={
            {
              "--sidebar-width": "240px",
              "--sidebar-width-icon": "64px",
            } as React.CSSProperties
          }
        >
          <AppSidebar orgName={session.org.name} approvals={approvals} />
          <SidebarInset
            className={
              // Bottom padding clears the mobile nav, plus the AI button when
              // chat is enabled. Tokens live in globals.css.
              chatEnabled
                ? "min-h-screen min-w-0 pb-(--ai-fab-clearance) md:pb-0"
                : "min-h-screen min-w-0 pb-(--mobile-content-clearance) md:pb-0"
            }
          >
            {session.org.isDemo && <DemoBanner />}
            {children}
          </SidebarInset>
          {chatEnabled && <AiChatButton />}
          <AiChatPanel
            setup={aiSetup}
            canManage={can(session.role, "settings.manage")}
            demo={Boolean(session.org.isDemo)}
          />
          <MobileNav approvals={approvals} />
          <Toaster richColors position="top-right" />
        </SidebarProvider>
      </TooltipProvider>
    </NumberFormatProvider>
  );
}
