import { can } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import { inOrg } from "@/lib/tenancy";
import { readSeries } from "@/lib/books";
import { execute } from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { PageHeader } from "@/components/layout/page-header";
import { NumberingForm } from "./numbering-form";

export default async function NumberingSettingsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  // The form reveals the configured pattern; non-admins need not see it.
  if (!can(session.role, "settings.manage")) {
    redirect("/dashboard");
  }

  const t = await getTranslations("settingsNumbering");
  const tNav = await getTranslations("settingsNav");

  const seq = await inOrg(
    { orgId: session.org.id, userId: session.user.id },
    (db) => readSeries(db, session.org.id, "invoice"),
    { readOnly: true },
  );

  // The form shows this first answer until a typed format gets its own.
  const first = await execute(
    "preview_invoice_numbering",
    {},
    await contextForWeb(),
  );
  if (!first.ok) throw new Error(first.error.message);
  const initial = {
    prefix: seq?.prefix ?? "INV-",
    digitCount: seq?.digitCount ?? 4,
    includeYear: seq?.includeYear ?? false,
    pattern: seq?.pattern ?? null,
    number: first.data.number,
    counter: first.data.counter,
  };

  return (
    <>
      <PageHeader
        headingPrefix={tNav("sectionOrganisation")}
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main className="px-8 py-8 max-w-3xl mx-auto">
        <p className="text-sm text-on-surface-variant mb-6">
          {t("description")}
        </p>
        <NumberingForm initial={initial} />
      </main>
    </>
  );
}
