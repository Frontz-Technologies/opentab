import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { SaleCreditPage } from "./sale-credit-page";

export default async function NewCreditNotePage({
  searchParams,
}: {
  searchParams: Promise<{ invoiceId?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  return (
    <SaleCreditPage
      session={session}
      invoiceId={(await searchParams).invoiceId}
    />
  );
}
