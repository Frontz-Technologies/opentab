import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cookies, headers } from "next/headers";
import {
  getShareView,
  hashShareToken,
  isWellFormedToken,
  SHARE_COOKIE_NAME,
  getShareTranslator,
  pickShareLocale,
  verifyShareCookie,
} from "@/lib/accountant-package";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Always rendered per request, never cached, never indexed. Metadata is
// static on purpose: it needs no stream, and the page runs without scripts.
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  robots: { index: false, follow: false, noarchive: true },
  referrer: "no-referrer",
};

function formatSize(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Plain form controls on purpose: the page runs without scripts, so it
// uses a native form post rather than the client-side UI components.
const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 text-base text-on-surface focus-visible:outline-2 focus-visible:outline-primary";

export default async function SharePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  if (!isWellFormedToken(token)) notFound();

  const query = await searchParams;
  // The language comes from the browser, never from a session or a cookie
  // of the app, so every visitor (and a signed-in owner) sees the same page.
  const locale = pickShareLocale((await headers()).get("accept-language"));
  const t = await getShareTranslator(locale);

  const tokenHash = hashShareToken(token);
  const cookie = (await cookies()).get(SHARE_COOKIE_NAME)?.value;
  const unlocked = verifyShareCookie(cookie, tokenHash);
  const view = unlocked ? await getShareView(tokenHash) : null;

  const base = `/share/package/${token}`;

  return (
    <div
      lang={locale}
      className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 px-4 py-10"
    >
      <main className="flex flex-col gap-5 rounded-xl bg-surface-container-low p-6">
        {view ? (
          <>
            <h1 className="font-headline text-2xl font-bold text-on-surface">
              {view.companyName}
            </h1>
            <dl className="flex flex-col gap-2 text-sm text-on-surface-variant">
              <div className="flex justify-between gap-4">
                <dt>{t("month")}</dt>
                <dd className="text-on-surface">{view.period}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>{t("documents")}</dt>
                <dd className="text-on-surface">{view.entryCount ?? ""}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>{t("size")}</dt>
                <dd className="text-on-surface">{formatSize(view.fileSize)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>{t("validUntil")}</dt>
                <dd className="text-on-surface">
                  {view.expiresAt.toISOString().slice(0, 10)}
                </dd>
              </div>
            </dl>
            {/* A plain link: no prefetch, so a scanner cannot use a download. */}
            <a
              href={`${base}/download`}
              data-testid="share-download"
              className={cn(
                buttonVariants({ size: "lg" }),
                "h-12 w-full text-base",
              )}
            >
              {t("download")}
            </a>
          </>
        ) : unlocked || query.gone === "1" ? (
          <>
            <h1 className="font-headline text-2xl font-bold text-on-surface">
              {t("goneTitle")}
            </h1>
            <p data-testid="share-gone" className="text-on-surface-variant">
              {t("gone")}
            </p>
          </>
        ) : (
          <>
            <h1 className="font-headline text-2xl font-bold text-on-surface">
              {t("title")}
            </h1>
            <p className="text-sm text-on-surface-variant">{t("intro")}</p>
            {query.error === "1" && (
              <p
                role="alert"
                data-testid="share-error"
                className="rounded-lg bg-error/10 px-3 py-2 text-sm text-error"
              >
                {t("wrong")}
              </p>
            )}
            <form
              method="post"
              action={`${base}/unlock`}
              className="flex flex-col gap-4"
            >
              <label className="flex flex-col gap-1.5 text-sm font-medium text-on-surface">
                {t("passwordLabel")}
                <input
                  type="password"
                  name="password"
                  required
                  maxLength={64}
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  data-testid="share-password"
                  className={INPUT_CLASS}
                />
              </label>
              <button
                type="submit"
                data-testid="share-submit"
                className={cn(
                  buttonVariants({ size: "lg" }),
                  "h-12 w-full text-base",
                )}
              >
                {t("submit")}
              </button>
            </form>
          </>
        )}
      </main>
    </div>
  );
}
