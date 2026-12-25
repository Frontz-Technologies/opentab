import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { runAction } from "@/lib/capabilities";
import { isMcpEnabled } from "@/lib/mcp";
import { getSession } from "@/lib/session";
import { toUserDateFormat } from "@/lib/user-format";
import { z } from "zod";
import { loadCard } from "../proposals/card-data";
import { disconnectApp } from "../settings/integrations/connected-apps/actions";
import { ApprovalsList } from "./approvals-list";
import { groupByApp } from "./groups";

/** What connected apps suggested, to approve, edit or reject. Not linked from the menu while nothing is open. */
export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string | string[] }>;
}) {
  if (!isMcpEnabled()) notFound();
  const session = await getSession();
  if (!session) redirect("/login");
  const { id } = await searchParams;
  const focus = z.uuid().safeParse(id).success ? (id as string) : null;

  const [listed, prefs, t] = await Promise.all([
    runAction("list_proposals", {}),
    runAction("get_user_preferences", {}),
    getTranslations("approvals"),
  ]);
  if (!listed.ok) notFound();
  const { items } = listed.data;

  const wanted = items.map((i) => i.id);
  // A suggestion that is decided, expired or not open any more still shows its state.
  const extra = focus && !wanted.includes(focus) ? focus : null;
  const loaded = await Promise.all(
    [...wanted, ...(extra ? [extra] : [])].map(
      async (cardId) => [cardId, await loadCard(cardId)] as const,
    ),
  );
  const cards = new Map(
    loaded.flatMap(([cardId, r]) => (r.ok ? [[cardId, r.card] as const] : [])),
  );

  return (
    <>
      <PageHeader
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main className="px-6 py-6">
        <div className="max-w-2xl space-y-4">
          <p className="text-sm text-on-surface/60">{t("description")}</p>
          <ApprovalsList
            key={focus ?? ""}
            groups={groupByApp(items, cards, focus)}
            requested={extra ? (cards.get(extra) ?? null) : undefined}
            dateFormat={toUserDateFormat(
              prefs.ok ? prefs.data?.dateFormat : null,
            )}
            onDisconnect={disconnectApp}
          />
        </div>
      </main>
    </>
  );
}
