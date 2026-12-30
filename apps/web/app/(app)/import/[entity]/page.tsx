import { can } from "@/lib/permissions";
import { redirect, notFound } from "next/navigation";
import { getSession } from "@/lib/session";
import { IMPORTERS } from "@/lib/import/importers";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
import { ImportWizard } from "./import-wizard";
import { SALE_KINDS } from "./import-sales";

export default async function ImportPage({
  params,
}: {
  params: Promise<{ entity: string }>;
}) {
  const { entity } = await params;
  const session = await getSession();
  if (!session) redirect("/login");
  if (!can(session.role, "settings.manage")) {
    redirect(`/${entity}`);
  }
  const importer = IMPORTERS[entity];
  if (!importer) notFound();
  const kind = SALE_KINDS[entity];

  return (
    <div className="p-6">
      <ImportWizard
        entityKey={entity}
        salesImport={kind !== undefined && DOCUMENT_READ_KINDS.includes(kind)}
        fields={importer.fields.map((f) => ({
          name: f.name,
          required: f.required,
        }))}
      />
    </div>
  );
}
