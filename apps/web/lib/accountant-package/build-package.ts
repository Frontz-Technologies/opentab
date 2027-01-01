import { PassThrough, pipeline, type Readable } from "stream";
import { ZipArchive } from "archiver";
import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  accountantPackages,
  userPreferences,
  ACCOUNTANT_PACKAGE_STATUS,
} from "@opentab/db/schema";
import { isMissingFileError } from "@/lib/expenses";
import { renderCreditNotePdf, renderInvoicePdf } from "@/lib/invoicing";
import { createLogger } from "@/lib/logging";
import { deleteStoredFile, getFileStream, putFileStream } from "@/lib/storage";
import { inOrg } from "@/lib/tenancy";
import {
  collectPackageDocuments,
  type PackageEntry,
} from "./collect-documents";
import { buildEntryName, extensionFor, uniqueNames } from "./file-names";
import { loadMissingTranslator, renderMissingText } from "./missing-text";
import { packageStorageKey } from "./storage-key";

const log = createLogger("accountant-package");

/** How long a built ZIP stays downloadable. */
const PACKAGE_RETENTION_DAYS = 30;
const LOG_EVERY_ENTRIES = 25;
/** How long a failed build waits for its upload to wind down. */
const ABORT_WAIT_MS = 10_000;

export type BuildResult = {
  entryCount: number;
  missingCount: number;
  fileSize: number;
};

function entryExtension(entry: PackageEntry): string {
  return entry.source.kind === "stored"
    ? extensionFor(entry.source.mimeType, entry.source.fileName)
    : "pdf";
}

function rssMb(): number {
  return Math.round(process.memoryUsage().rss / 1024 / 1024);
}

/**
 * Appends an entry and waits for the archive to take it, so the next document
 * is not read before this one is written. Rejects on error or warning.
 */
async function appendAndWait(
  archive: ZipArchive,
  failure: Promise<never>,
  source: Buffer | NodeJS.ReadableStream | string,
  name: string,
): Promise<void> {
  const taken = new Promise<void>((resolve) => {
    archive.once("entry", () => resolve());
  });
  // A source stream that breaks half-way does not always reach the archive's
  // error event; without this the entry never completes and the build hangs.
  const stream = Buffer.isBuffer(source) ? null : (source as Readable);
  const sourceFailure = new Promise<never>((_, reject) => {
    stream?.once("error", reject);
  });
  sourceFailure.catch(() => undefined);
  archive.append(source as Buffer, { name });
  try {
    await Promise.race([taken, failure, sourceFailure]);
  } catch (err) {
    stream?.destroy();
    throw err;
  }
}

/** Reads one document's bytes, or null when it no longer exists. */
async function openSource(
  orgId: string,
  entry: PackageEntry,
): Promise<Buffer | NodeJS.ReadableStream | null> {
  const { source } = entry;
  if (source.kind === "invoice-render") {
    return (await renderInvoicePdf(orgId, source.id))?.pdf ?? null;
  }
  if (source.kind === "credit-note-render") {
    return (await renderCreditNotePdf(orgId, source.id))?.pdf ?? null;
  }
  if (source.kind === "stored") {
    try {
      return await getFileStream(source.key);
    } catch (err) {
      if (isMissingFileError(err)) return null;
      throw err;
    }
  }
  return null;
}

async function creatorLocale(
  db: Db,
  orgId: string,
  packageId: string,
): Promise<unknown> {
  const [row] = await db
    .select({ locale: userPreferences.locale })
    .from(accountantPackages)
    .leftJoin(
      userPreferences,
      eq(userPreferences.userId, accountantPackages.createdBy),
    )
    .where(
      and(
        eq(accountantPackages.id, packageId),
        eq(accountantPackages.orgId, orgId),
      ),
    );
  return row?.locale;
}

/**
 * Everything the build reads, in one short scope; rendering, storage and zip run
 * outside it. Null when the package is no longer building.
 */
async function readBuildInput(orgId: string, packageId: string) {
  return inOrg(
    { orgId },
    async (db) => {
      const [pkg] = await db
        .select()
        .from(accountantPackages)
        .where(
          and(
            eq(accountantPackages.id, packageId),
            eq(accountantPackages.orgId, orgId),
          ),
        );
      if (!pkg) throw new Error("Accountant package not found");

      // A row that was given up (failed) or is already done is never revived.
      if (pkg.status !== ACCOUNTANT_PACKAGE_STATUS.BUILDING) {
        log.warn("package is no longer building, skipping", {
          packageId,
          status: pkg.status,
        });
        return null;
      }
      return {
        entries: await collectPackageDocuments(orgId, pkg.period, db),
        locale: await creatorLocale(db, orgId, packageId),
      };
    },
    { readOnly: true },
  );
}

/**
 * Builds the ZIP for a package row and marks it ready. Documents stream one at
 * a time to keep memory flat for large months. Render failure throws for retry;
 * a vanished file goes to MISSING.txt.
 */
export async function buildPackage(
  orgId: string,
  packageId: string,
): Promise<BuildResult> {
  const read = await readBuildInput(orgId, packageId);
  if (!read) return { entryCount: 0, missingCount: 0, fileSize: 0 };

  const { entries } = read;
  // The folder of the unmatched records is named in the creator's language.
  const { t } = await loadMissingTranslator(read.locale);
  const folderOf = (e: PackageEntry) =>
    e.section === "unmatched" ? t("unmatchedFolder") : e.section;
  const withFile = entries.filter(
    (e) => e.source.kind !== "missing" && e.source.kind !== "unavailable",
  );
  const unavailable = entries.filter(
    (e) => e.source.kind === "unavailable",
  ).length;
  const names = uniqueNames(
    withFile.map(
      (e) =>
        `${folderOf(e)}/${buildEntryName({
          date: e.date,
          counterparty: e.counterparty,
          number: e.number,
          ext: entryExtension(e),
        })}`,
    ),
  );
  const nameOf = new Map(withFile.map((e, i) => [e, names[i]]));
  // Unmatched records without a file are listed as "to check", not counted here.
  const missing = new Set(
    entries.filter(
      (e) => e.source.kind === "missing" && e.section !== "unmatched",
    ),
  );

  const key = packageStorageKey(orgId, packageId);
  const archive = new ZipArchive({ zlib: { level: 6 } });
  // A warning must fail the build through the promise chain: throwing in
  // the listener would crash the worker process.
  const failure = new Promise<never>((_, reject) => {
    archive.on("error", reject);
    archive.on("warning", reject);
  });
  failure.catch(() => undefined);

  let added = 0;
  // AWS upload rejects readable-stream streams; a Node PassThrough carries it.
  // pipeline ends both sides on failure, cleaning up temp file or upload.
  const body = new PassThrough();
  pipeline(archive, body, () => undefined);
  const upload = putFileStream(key, body);
  const feed = (async () => {
    for (const entry of withFile) {
      const source = await openSource(orgId, entry);
      if (source === null) {
        // An unmatched record is listed as "to check" either way.
        if (entry.section !== "unmatched") missing.add(entry);
        continue;
      }
      await appendAndWait(archive, failure, source, nameOf.get(entry)!);
      added++;
      if (added % LOG_EVERY_ENTRIES === 0) {
        log.info("package progress", {
          packageId,
          entries: added,
          rssMb: rssMb(),
        });
      }
    }
    // Unmatched records are always listed: they need a look even with a file.
    const listed = entries.filter(
      (e) => missing.has(e) || e.section === "unmatched",
    );
    if (listed.length > 0 || unavailable > 0) {
      const text = renderMissingText(t, listed, unavailable);
      await appendAndWait(
        archive,
        failure,
        Buffer.from(text, "utf8"),
        "MISSING.txt",
      );
    }
    await archive.finalize();
  })();
  const finished = Promise.all([upload, feed]);
  finished.catch(() => undefined);

  try {
    await Promise.race([finished, failure]);
  } catch (err) {
    archive.abort();
    // Destroyed with the error, the upload fails too. A plain destroy can
    // end the upload as a success and store a cut-off ZIP under the final key.
    archive.destroy(err instanceof Error ? err : new Error(String(err)));
    // Stop waiting after a while so a stalled upload does not hold the worker.
    // Wait on the upload itself: only once it ends is there a file to remove.
    await Promise.race([
      upload.catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, ABORT_WAIT_MS).unref()),
    ]);
    // Object storage can keep a cut-off upload as a complete object.
    await removeUnreferencedZip(orgId, packageId, key);
    throw err;
  }

  try {
    return await markReady(orgId, packageId, key, {
      entryCount: added,
      missingCount: missing.size,
      fileSize: archive.pointer(),
    });
  } catch (err) {
    await removeUnreferencedZip(orgId, packageId, key);
    throw err;
  }
}

/**
 * Deletes the ZIP unless a ready row points at that key; two runs share it.
 * Keeps the file if the check fails; never throws, so the build error stays.
 */
async function removeUnreferencedZip(
  orgId: string,
  packageId: string,
  key: string,
): Promise<void> {
  try {
    const [current] = await inOrg({ orgId }, (db) =>
      db
        .select({
          status: accountantPackages.status,
          filePath: accountantPackages.filePath,
        })
        .from(accountantPackages)
        .where(
          and(
            eq(accountantPackages.id, packageId),
            eq(accountantPackages.orgId, orgId),
          ),
        ),
    );
    const ownedByReadyRun =
      current?.status === ACCOUNTANT_PACKAGE_STATUS.READY &&
      current.filePath === key;
    if (!ownedByReadyRun) await deleteStoredFile(key);
  } catch (err) {
    log.error("could not remove the ZIP of a failed build", {
      packageId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Sets the row ready only while it is still building. If the row was given up,
 * delete the ZIP just written and leave the row.
 */
async function markReady(
  orgId: string,
  packageId: string,
  key: string,
  result: BuildResult,
): Promise<BuildResult> {
  const expiresAt = new Date(Date.now() + PACKAGE_RETENTION_DAYS * 86_400_000);
  const updated = await inOrg({ orgId }, (db) =>
    db
      .update(accountantPackages)
      .set({
        status: ACCOUNTANT_PACKAGE_STATUS.READY,
        filePath: key,
        fileSize: result.fileSize,
        entryCount: result.entryCount,
        missingCount: result.missingCount,
        expiresAt,
      })
      .where(
        and(
          eq(accountantPackages.id, packageId),
          eq(accountantPackages.orgId, orgId),
          eq(accountantPackages.status, ACCOUNTANT_PACKAGE_STATUS.BUILDING),
        ),
      )
      .returning({ id: accountantPackages.id }),
  );
  if (updated.length === 0) {
    await removeUnreferencedZip(orgId, packageId, key);
    log.warn("package was given up during the build, ZIP removed", {
      packageId,
    });
    return { entryCount: 0, missingCount: 0, fileSize: 0 };
  }
  log.info("package built", { packageId, ...result, rssMb: rssMb() });
  return result;
}
