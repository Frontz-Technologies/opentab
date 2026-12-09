import { getTranslations } from "next-intl/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { Scorecard } from "@/lib/documents";

export async function ScorecardSection({
  scorecard,
}: {
  scorecard: Scorecard;
}) {
  const t = await getTranslations("accountant.scorecard");
  const { months, openFlagsWithoutMonth, streak } = scorecard;
  const hasDocuments = months.some((m) => m.total > 0 || m.open > 0);

  return (
    <Card className="min-w-0" data-testid="accountant-scorecard">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!hasDocuments && openFlagsWithoutMonth === 0 ? (
          <p className="text-sm text-on-surface-variant">{t("empty")}</p>
        ) : (
          <>
            <div className="w-0 min-w-full overflow-x-auto">
              <table className="w-full text-sm text-on-surface">
                <thead>
                  <tr className="text-left text-on-surface-variant">
                    <th className="py-1 pr-4 font-medium">{t("month")}</th>
                    <th className="py-1 pr-4 font-medium">{t("arrived")}</th>
                    <th className="py-1 pr-4 font-medium">{t("entered")}</th>
                    <th className="py-1 pr-4 font-medium">{t("share")}</th>
                    <th className="py-1 font-medium">{t("open")}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...months].reverse().map((m) => (
                    <tr key={m.month} data-testid={`scorecard-${m.month}`}>
                      <td className="py-1 pr-4">
                        {m.month}
                        {m.inProgress && " *"}
                      </td>
                      <td className="py-1 pr-4">
                        {t("arrivedOf", { arrived: m.arrived, total: m.total })}
                      </td>
                      <td className="py-1 pr-4">{m.total - m.arrived}</td>
                      <td className="py-1 pr-4">
                        {m.share === null
                          ? "-"
                          : `${Math.round(m.share * 100)}%`}
                      </td>
                      <td className="py-1">{m.open}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p
              className="text-sm text-on-surface"
              data-testid="scorecard-streak"
            >
              {t("streak", { count: streak })}
            </p>
            {openFlagsWithoutMonth > 0 && (
              <p className="text-sm text-on-surface">
                {t("openFlags", { count: openFlagsWithoutMonth })}
              </p>
            )}
            <ul className="flex flex-col gap-1 text-xs text-on-surface-variant">
              <li>{t("arrivedHelp")}</li>
              <li>{t("enteredHelp")}</li>
              <li>{t("shareHelp")}</li>
              <li>{t("openHelp")}</li>
              <li>{t("inProgressHelp")}</li>
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
