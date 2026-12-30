import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { SaleDetailPage } from "../../invoices/[id]/sale-detail-page";

export default async function CreditNoteDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();
  if (!session) redirect("/login");
  return <SaleDetailPage kind="credit_note" id={id} session={session} />;
}
