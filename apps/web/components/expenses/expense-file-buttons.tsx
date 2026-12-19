"use client";

import { useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Paperclip, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MAX_RECEIPT_BYTES } from "@/lib/receipt-limits";
import {
  addExpenseFile,
  removeExpenseFile,
  type ExpenseFileError,
} from "@/app/(app)/expenses/edit-actions";

/** The one place that turns an action error code into translated text. */
function useFileErrorText() {
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  return (code: ExpenseFileError) =>
    code === "forbidden" ? tCommon("noPermission") : t(`fileError.${code}`);
}

/** Picks a file and attaches it to the expense. Used on the detail page and the to-do rows. */
export function AddFileButton({
  expenseId,
  variant = "outline",
}: {
  expenseId: string;
  variant?: "default" | "outline";
}) {
  const t = useTranslations("expenses");
  const errorText = useFileErrorText();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  function upload(file: File) {
    // Refuse here too: sending a file the server will not take wastes the upload.
    if (file.size > MAX_RECEIPT_BYTES) {
      toast.error(errorText("tooLarge"));
      return;
    }
    const formData = new FormData();
    formData.set("file", file);
    startTransition(async () => {
      try {
        const result = await addExpenseFile(expenseId, formData);
        if (result.success) toast.success(t("fileAdded"));
        else {
          const otherId = result.expenseId;
          toast.error(
            errorText(result.error),
            otherId
              ? {
                  action: {
                    label: t("duplicateReceiptOpen"),
                    onClick: () => router.push(`/expenses/${otherId}`),
                  },
                }
              : undefined,
          );
        }
      } catch {
        toast.error(errorText("failed"));
      }
      router.refresh();
    });
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept="application/pdf,image/jpeg,image/png,image/webp"
        className="hidden"
        aria-label={t("addFile")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) upload(file);
        }}
      />
      <Button
        size="sm"
        variant={variant}
        disabled={pending}
        onClick={() => input.current?.click()}
      >
        <Paperclip className="h-4 w-4 mr-1" />
        {pending ? t("uploading") : t("addFile")}
      </Button>
    </>
  );
}

/** Removes one file after a confirmation. */
export function RemoveFileButton({
  expenseId,
  attachmentId,
  isLast,
}: {
  expenseId: string;
  attachmentId: string;
  /** The last file: the expense will show up in To do again. */
  isLast: boolean;
}) {
  const t = useTranslations("expenses");
  const errorText = useFileErrorText();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function remove() {
    const message = isLast
      ? t("removeLastFileConfirm")
      : t("removeFileConfirm");
    if (!confirm(message)) return;
    startTransition(async () => {
      try {
        const result = await removeExpenseFile(expenseId, attachmentId);
        if (!result.success) toast.error(errorText(result.error));
      } catch {
        toast.error(errorText("failed"));
      }
      router.refresh();
    });
  }

  return (
    <button
      type="button"
      onClick={remove}
      disabled={pending}
      className="inline-flex items-center gap-1 p-2.5 rounded-md text-on-surface-variant hover:bg-surface-container-high disabled:opacity-60"
      aria-label={t("removeFile")}
      title={t("removeFile")}
    >
      <Trash2 className="h-4 w-4" />
    </button>
  );
}
