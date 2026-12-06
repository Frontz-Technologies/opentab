import { getTranslations } from "next-intl/server";
import { Download, Paperclip } from "lucide-react";
import type { ExpenseAttachment } from "@opentab/db/schema";
import {
  AddFileButton,
  RemoveFileButton,
} from "@/components/expenses/expense-file-buttons";

/** The files of an expense, with add and remove for roles that may change it. */
export async function ExpenseAttachments({
  expenseId,
  attachments,
  canEdit,
}: {
  expenseId: string;
  attachments: ExpenseAttachment[];
  canEdit: boolean;
}) {
  const t = await getTranslations("expenses");
  if (attachments.length === 0 && !canEdit) return null;

  return (
    <div className="bg-surface-container rounded-xl p-6">
      <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
        <h3 className="font-headline text-lg font-semibold text-on-surface">
          {t("attachments")}
        </h3>
        {canEdit ? <AddFileButton expenseId={expenseId} /> : null}
      </div>
      <div className="space-y-2">
        {attachments.map((att) => (
          <div
            key={att.id}
            className="flex items-center justify-between p-3 rounded-lg bg-surface-container-low"
          >
            <div className="flex items-center gap-3 min-w-0">
              <Paperclip className="h-6 w-6 shrink-0 text-on-surface/60" />
              <div className="min-w-0">
                <p className="text-on-surface text-sm font-medium truncate">
                  {att.fileName}
                </p>
                <p className="text-on-surface/50 text-xs">
                  {(att.fileSize / 1024).toFixed(1)} KB
                </p>
              </div>
            </div>
            <div className="flex items-center shrink-0">
              <a
                href={`/api/files/${att.filePath}`}
                download={att.fileName}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-on-surface-variant hover:bg-surface-container-high"
                aria-label={t("attachmentDownload")}
                title={t("attachmentDownload")}
              >
                <Download className="h-4 w-4" />
              </a>
              {canEdit ? (
                <RemoveFileButton
                  expenseId={expenseId}
                  attachmentId={att.id}
                  isLast={attachments.length === 1}
                />
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
