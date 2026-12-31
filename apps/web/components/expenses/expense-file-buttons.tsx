"use client";

import { useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Paperclip, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRefusal } from "@/components/forms/use-refusal";
import { purchaseErrorKey } from "@/lib/invoicing/client";
import { MAX_RECEIPT_BYTES } from "@/lib/receipt-limits";
import {
  addDocumentFile,
  removeDocumentFile,
} from "@/app/(app)/expenses/bill-actions";
import { uploadFile } from "@/app/(app)/expenses/upload-actions";

/** Picks a file and attaches it to the expense. Used on the detail page and the to-do rows. */
export function AddFileButton({
  documentId,
  variant = "outline",
}: {
  documentId: string;
  variant?: "default" | "outline";
}) {
  const t = useTranslations("expenses");
  const tErrors = useTranslations("saleErrors");
  const refusal = useRefusal(purchaseErrorKey);
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  function upload(file: File) {
    // Refuse here too: sending a file the server will not take wastes the upload.
    if (file.size > MAX_RECEIPT_BYTES) {
      toast.error(tErrors("fileTooLarge"));
      return;
    }
    const formData = new FormData();
    formData.set("file", file);
    startTransition(async () => {
      try {
        const stored = await uploadFile(formData);
        const result = stored.ok
          ? await addDocumentFile({ documentId, fileId: stored.data.fileId })
          : stored;
        if (result.ok) toast.success(t("fileAdded"));
        else {
          const { text, documentId: otherId } = refusal(result.error);
          toast.error(
            text,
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
        toast.error(tErrors("uploadFailed"));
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
  documentId,
  fileId,
  isLast,
}: {
  documentId: string;
  fileId: string;
  /** The last file: the expense will show up in To do again. */
  isLast: boolean;
}) {
  const t = useTranslations("expenses");
  const tErrors = useTranslations("saleErrors");
  const refusal = useRefusal(purchaseErrorKey);
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function remove() {
    const message = isLast
      ? t("removeLastFileConfirm")
      : t("removeFileConfirm");
    if (!confirm(message)) return;
    startTransition(async () => {
      try {
        const result = await removeDocumentFile({ documentId, fileId });
        if (!result.ok) toast.error(refusal(result.error).text);
      } catch {
        toast.error(tErrors("generic"));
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
