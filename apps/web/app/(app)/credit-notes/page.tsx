import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { SaleListPage } from "@/app/(app)/invoices/sale-list-page";

export default async function CreditNotesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <SaleListPage
      kind="credit_note"
      session={session}
      params={await searchParams}
    />
  );
}
