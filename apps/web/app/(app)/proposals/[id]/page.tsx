import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { ProposalCard } from "@/components/ai/proposal-card";
import { toUserDateFormat } from "@/lib/user-format";
import { runAction } from "@/lib/capabilities";
import { getSession } from "@/lib/session";
import { loadCard } from "../card-data";

/** One proposal of the signed-in user, as the card. Also the place to open a link to it. */
export default async function ProposalPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const { id } = await params;
  const t = await getTranslations("ai.proposal");
  const [loaded, prefs] = await Promise.all([
    loadCard(id),
    runAction("get_user_preferences", {}),
  ]);
  if (!loaded.ok && loaded.error.code === "not_found") notFound();
  return (
    <>
      <PageHeader
        heading={t("pageTitle")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <div className="mx-auto max-w-2xl px-4 py-6 sm:px-6">
        <ProposalCard
          proposalId={id}
          initial={loaded.ok ? loaded.card : undefined}
          dateFormat={toUserDateFormat(
            prefs.ok ? prefs.data?.dateFormat : null,
          )}
        />
      </div>
    </>
  );
}
