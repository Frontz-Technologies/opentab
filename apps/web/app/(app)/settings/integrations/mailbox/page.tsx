import { inOrg } from "@/lib/tenancy";
import { can } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { countOpenMailFiles, listNotInvoiceSources } from "@/lib/inbox";
import {
  getMailboxAccountView,
  MAILBOX_PRESETS,
  MAX_FILE_BYTES,
  MAX_FILES_PER_DAY,
  MAX_FILES_PER_RUN,
  MAX_PARTS_PER_MESSAGE,
} from "@/lib/mailbox";
import { getSession } from "@/lib/session";
import { contextForWeb } from "@/lib/web-context";
import { getMailboxAiState } from "./ai-state";
import { MailboxControls } from "./mailbox-controls";
import { MailboxForm, type PresetOption } from "./mailbox-form";
import { NotInvoiceList } from "./not-invoice-list";
import { PrivacyNotice } from "./privacy-notice";
import { StatusCard } from "./status-card";

export default async function MailboxSettingsPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  // Only an owner or admin can change what is read from the mailbox.
  if (!can(session.role, "settings.manage")) {
    redirect("/settings/integrations");
  }

  const t = await getTranslations("settings.mailbox");
  const tInt = await getTranslations("settingsIntegrations");
  const orgId = session.org.id;
  const { view, reads, notInvoice } = await inOrg(
    { orgId, userId: session.user.id },
    async (db) => {
      const view = await getMailboxAccountView(orgId, db);
      return {
        view,
        reads: view
          ? await countOpenMailFiles(orgId, db)
          : { waiting: 0, needsAttention: 0 },
        notInvoice: view ? await listNotInvoiceSources(db, orgId, 20) : [],
      };
    },
    { readOnly: true },
  );
  const [ai, toolContext] = await Promise.all([
    getMailboxAiState(orgId),
    // The user's own time zone, like the dashboard and the reports use.
    contextForWeb(),
  ]);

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
        <PrivacyNotice
          folder={view?.folder ?? null}
          maxAgeDays={view?.maxAgeDays ?? 60}
          ai={ai}
          maxFileMb={MAX_FILE_BYTES / (1024 * 1024)}
          maxPerMail={MAX_PARTS_PER_MESSAGE}
        />
        <MailboxForm
          key={view?.id ?? "new"}
          account={account}
          presets={presets}
        />
        {view && (
          <StatusCard
            account={view}
            sync={view.sync}
            reads={reads}
            limits={{ perRun: MAX_FILES_PER_RUN, perDay: MAX_FILES_PER_DAY }}
            timeZone={toolContext.org.timeZone}
          />
        )}
        {view && <MailboxControls enabled={view.enabled} />}
        {view && <NotInvoiceList files={notInvoice} />}
      </main>
    </>
  );
}
