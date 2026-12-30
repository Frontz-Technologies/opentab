import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { SaleListPage } from "./sale-list-page";

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  return <SaleListPage session={session} params={await searchParams} />;
}
