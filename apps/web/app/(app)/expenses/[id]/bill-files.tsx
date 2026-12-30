import { getTranslations } from "next-intl/server";
import { Download, Paperclip } from "lucide-react";
import { CARD } from "@/components/documents/sale-detail-parts";
import {
  AddFileButton,
  RemoveFileButton,
} from "@/components/expenses/expense-file-buttons";
import type { listDocumentFiles } from "@/lib/expenses/document-files";

/** The files of an expense, with add and remove for roles that may change it. */
export async function BillFiles({
  documentId,
  files,
  canEdit,
}: {
  documentId: string;
  files: Awaited<ReturnType<typeof listDocumentFiles>>;
  canEdit: boolean;
}) {
  const t = await getTranslations("expenses");
  if (files.length === 0 && !canEdit) return null;

  return (
    <div className={CARD}>
      <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
        <h3 className="font-headline text-lg font-semibold text-on-surface">
          {t("attachments")}
        </h3>
        {canEdit ? <AddFileButton documentId={documentId} /> : null}
      </div>
      <div className="space-y-2">
        {files.map((file) => (
          <div
            key={file.fileId}
            className="flex items-center justify-between p-3 rounded-lg bg-surface-container-low"
          >
            <div className="flex items-center gap-3 min-w-0">
              <Paperclip className="h-6 w-6 shrink-0 text-on-surface/60" />
              <div className="min-w-0">
                <p className="text-on-surface text-sm font-medium truncate">
                  {file.name}
                </p>
                <p className="text-on-surface/50 text-xs">
                  {(file.size / 1024).toFixed(1)} KB
                </p>
              </div>
            </div>
            <div className="flex items-center shrink-0">
              <a
                href={`/api/files/${file.storageKey}`}
                download={file.name}
                className="inline-flex items-center gap-1 p-2.5 rounded-md text-on-surface-variant hover:bg-surface-container-high"
                aria-label={t("attachmentDownload")}
                title={t("attachmentDownload")}
              >
                <Download className="h-4 w-4" />
              </a>
              {canEdit ? (
                <RemoveFileButton
                  documentId={documentId}
                  fileId={file.fileId}
                  isLast={files.length === 1}
                />
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
