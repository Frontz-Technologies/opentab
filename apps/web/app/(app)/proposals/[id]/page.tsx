import { notFound, redirect } from "next/navigation";
import { ProposalCard } from "@/components/ai/proposal-card";
import { runAction } from "@/lib/capabilities";
import { getSession } from "@/lib/session";
import { toUserDateFormat } from "@/lib/user-format";
import { loadCard } from "../card-data";

/** One proposal of the signed-in user, as the card. */
export default async function ProposalPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await getSession())) redirect("/login");
  const { id } = await params;
  const [loaded, prefs] = await Promise.all([
    loadCard(id),
    runAction("get_user_preferences", {}),
  ]);
  if (!loaded.ok && loaded.error.code === "not_found") notFound();
  return (
    <div className="mx-auto max-w-2xl px-4 py-6 sm:px-6">
      <ProposalCard
        proposalId={id}
        initial={loaded.ok ? loaded.card : undefined}
        dateFormat={toUserDateFormat(prefs.ok ? prefs.data?.dateFormat : null)}
      />
    </div>
  );
}
