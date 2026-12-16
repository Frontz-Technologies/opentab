import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import type { DocumentBadge } from "@/lib/documents";

/** The "found in" badges of one document. */
export async function DocumentBadges({ badges }: { badges: DocumentBadge[] }) {
  const t = await getTranslations("documents.badge");
  if (badges.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {badges.map((b) => (
        <Badge key={b} variant="secondary">
          {t(b)}
        </Badge>
      ))}
    </div>
  );
}
