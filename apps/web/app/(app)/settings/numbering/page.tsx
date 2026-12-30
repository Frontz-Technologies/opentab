import { can } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { and, eq } from "drizzle-orm";
import { getSession } from "@/lib/session";
import { db } from "@/lib/db";
import { invoiceSequences } from "@/lib/entities";
import { nextNumber, readSeries } from "@/lib/books";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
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

  const viaBooks = DOCUMENT_READ_KINDS.includes("invoice");
  const seq = viaBooks
    ? await readSeries(db, session.org.id, "invoice")
    : (
        await db
          .select()
          .from(invoiceSequences)
          .where(
            and(
              eq(invoiceSequences.orgId, session.org.id),
              eq(invoiceSequences.type, "invoice"),
            ),
          )
      )[0];

  // No sequence row yet for a fresh org. Defaults mirror schema so the preview
  // matches generated numbers. nextNumber is the counter the next issue gets
  // for the stored format, moved past imported numbers. While a different
  // prefix, year or pattern is typed, the form shows storedCounter instead:
  // saving a new format starts its counter at the series next_number.
  const today = todayFor(await contextForWeb());
  const initial = {
    prefix: seq?.prefix ?? "INV-",
    digitCount: seq?.digitCount ?? 4,
    includeYear: seq?.includeYear ?? false,
    pattern: seq?.pattern ?? null,
    nextNumber: viaBooks
      ? await nextNumber(db, session.org.id, "invoice", today)
      : (seq?.nextNumber ?? 1),
    storedCounter: seq?.nextNumber ?? 1,
    year: Number(today.slice(0, 4)),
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
