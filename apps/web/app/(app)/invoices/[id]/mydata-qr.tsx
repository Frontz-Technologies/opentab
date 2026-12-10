import { getTranslations } from "next-intl/server";
import { generateMyDataQR } from "@/lib/country";

/**
 * Scannable myDATA QR for a confirmed submission, drawn from the stored
 * link with the same generator the invoice PDF uses. Renders nothing when
 * there is no link.
 */
export async function MydataQr({ qrUrl }: { qrUrl: string | null }) {
  if (!qrUrl) return null;
  const t = await getTranslations("invoices");
  const dataUrl = await generateMyDataQR(qrUrl);
  return (
    <div className="flex items-center gap-3">
      <div className="rounded-lg bg-white p-2">
        {/* eslint-disable-next-line @next/next/no-img-element -- server-generated data URL */}
        <img
          src={dataUrl}
          alt={t("mydataQrAlt")}
          width={128}
          height={128}
          className="h-32 w-32"
        />
      </div>
      <span className="text-sm text-on-surface/60">{t("mydataQrCaption")}</span>
    </div>
  );
}
