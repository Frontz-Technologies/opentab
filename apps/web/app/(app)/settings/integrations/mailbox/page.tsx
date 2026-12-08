import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { getMailboxAccountView, MAILBOX_PRESETS } from "@/lib/mailbox";
import { getSession } from "@/lib/session";
import { MailboxForm, type PresetOption } from "./mailbox-form";

export default async function MailboxSettingsPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  // Only an owner or admin can change what is read from the mailbox.
  if (session.role !== "owner" && session.role !== "admin") {
    redirect("/settings/integrations");
  }

  const t = await getTranslations("settings.mailbox");
  const tInt = await getTranslations("settingsIntegrations");
  const view = await getMailboxAccountView(session.org.id);

  // Only fields the form needs: no password, no counts.
  const account = view && {
    preset: view.preset,
    host: view.host,
    port: view.port,
    security: view.security,
    username: view.username,
    folder: view.folder,
    maxAgeDays: view.maxAgeDays,
    enabled: view.enabled,
  };
  const presets: PresetOption[] = MAILBOX_PRESETS.map((p) => ({
    id: p.id,
    host: p.host,
    port: p.port,
    security: p.security,
  }));

  return (
    <>
      <PageHeader
        headingPrefix={tInt("title")}
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main className="space-y-6">
        <p className="text-sm text-on-surface/60">{t("description")}</p>
        <MailboxForm
          key={view?.id ?? "new"}
          account={account}
          presets={presets}
        />
      </main>
    </>
  );
}
