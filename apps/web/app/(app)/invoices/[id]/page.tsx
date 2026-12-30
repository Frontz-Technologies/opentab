import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { SaleDetailPage } from "./sale-detail-page";

export default async function InvoiceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();
  if (!session) redirect("/login");
  return <SaleDetailPage id={id} session={session} />;
}
