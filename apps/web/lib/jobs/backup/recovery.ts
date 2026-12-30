import { randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import {
  parseBackupManifest,
  verifyAttachment,
  type BackupManifest,
} from "./manifest";
import { findRecoveryPoint } from "./repository";
import {
  backupSet,
  postgresToolConnection,
  requiredBackupEnv,
  runBackupTool,
  s3Uploads,
  withBackupScratch,
} from "./tools";

function recoveryTarget(drill: boolean) {
  const url = new URL(
    requiredBackupEnv(
      "BACKUP_RESTORE_DATABASE_URL",
      process.env.BACKUP_RESTORE_DATABASE_URL,
    ),
  );
  if (!["postgresql:", "postgres:"].includes(url.protocol) || !url.hostname) {
    throw new Error("Recovery requires an explicit PostgreSQL server URL");
  }
  // libpq supports query parameters that override the host or dbname in a URL.
  for (const key of url.searchParams.keys()) {
    if (!["sslmode", "sslrootcert"].includes(key)) {
      throw new Error("Unsupported recovery database URL option");
    }
  }
  const name = drill
    ? `opentab_drill_${randomUUID().replaceAll("-", "")}`
    : url.pathname.slice(1);
  if (
    !/^[a-z][a-z0-9_]{0,62}$/.test(name) ||
    ["postgres", "template0", "template1"].includes(name)
  ) {
    throw new Error("Recovery requires a new, non-system database name");
  }
  url.pathname = `/${name}`;
  const { dsn: target, env } = postgresToolConnection(url);
  url.pathname = "/postgres";
  return { name, target, admin: postgresToolConnection(url).dsn, env };
}

async function prepareUploadsTarget() {
  const directory = process.env.BACKUP_RESTORE_UPLOADS_DIR;
  const bucket = process.env.BACKUP_RESTORE_S3_BUCKET;
  if (Boolean(directory) === Boolean(bucket)) {
    throw new Error(
      "Set exactly one recovery uploads target: directory or S3 bucket",
    );
  }
  if (directory) {
    const root = await realpath(directory);
    if ((await readdir(root)).length)
      throw new Error("Recovery uploads directory is not empty");
    return { directory: root };
  }
  const remote = s3Uploads(bucket);
  const list = await runBackupTool(
    "Checking empty recovery bucket",
    "rclone",
    ["lsf", remote.root],
    { env: remote.env },
  );
  if (list.trim()) throw new Error("Recovery uploads bucket is not empty");
  return { remote };
}

async function restoreUploads(
  target: Awaited<ReturnType<typeof prepareUploadsTarget>>,
  directory: string,
  manifest: BackupManifest,
) {
  if (target.directory) {
    for (const { path } of manifest.files) {
      const file = join(target.directory, path);
      await mkdir(dirname(file), { recursive: true });
      await copyFile(
        join(directory, "uploads", path),
        file,
        constants.COPYFILE_EXCL,
      );
    }
  } else if (target.remote && manifest.files.length) {
    const keys = join(directory, "restore-keys.txt");
    await writeFile(
      keys,
      manifest.files.map(({ path }) => path).join("\n") + "\n",
    );
    await runBackupTool(
      "Restoring uploads to S3",
      "rclone",
      [
        "copy",
        join(directory, "uploads"),
        target.remote.root,
        "--files-from-raw",
        keys,
        "--immutable",
      ],
      { env: target.remote.env },
    );
  }
}

/** The query that picks the newest invoice row, unioning public.document once new invoices land there. */
export function restoredInvoiceQuery(hasDocumentTable: boolean): string {
  return hasDocumentTable
    ? "select id, issue_date, total from (select id, issue_date, total, created_at from public.invoice union all select id, issue_date, payable_total, created_at from public.document where kind = 'invoice') s order by created_at desc, id desc limit 1"
    : "select id, issue_date, total from public.invoice order by created_at desc, id desc limit 1";
}

/** Reads the newest invoice row, unioning public.document once new invoices land there. */
async function readRestoredInvoice(
  args: string[],
  options: { env: NodeJS.ProcessEnv },
) {
  const hasDocumentTable = await runBackupTool(
    "Checking restored document table",
    "psql",
    [...args, "-c", "select to_regclass('public.document') is not null"],
    options,
  );
  const query = restoredInvoiceQuery(hasDocumentTable.trim() === "t");
  return runBackupTool(
    "Reading restored invoice data",
    "psql",
    [...args, "-c", query],
    options,
  );
}

async function verifyDatabase(
  database: ReturnType<typeof recoveryTarget>,
  manifest: BackupManifest,
  drill: boolean,
  directory: string,
) {
  const args = ["--dbname", database.target, "-XqAt", "-v", "ON_ERROR_STOP=1"];
  const options = { env: database.env };
  const invoice = await readRestoredInvoice(args, options);
  if (drill && !invoice.trim())
    throw new Error("Restore drill found no invoices");

  // Snapshots taken before source files existed lack inbound_document file
  // columns, and nothing migrates a restored dump. Read sources only when the
  // restored schema has them.
  const sourceColumns = await runBackupTool(
    "Checking restored source file columns",
    "psql",
    [
      ...args,
      "-c",
      `select count(*) = 3 from information_schema.columns
      where table_schema = 'public' and table_name = 'inbound_document'
      and column_name in ('file_path', 'file_size', 'content_sha256')`,
    ],
    options,
  );
  // Mirrors the manifest query in combined.ts: attachments plus source
  // documents, one row per file key, attachment row first.
  const attachmentRefs = `select file_path as path, file_size as size, nullif(file_hash, '') as sha256, 0 as priority
        from public.expense_attachment`;
  const sourceRefs = `select file_path, coalesce(file_size, 0), nullif(content_sha256, ''), 1
        from public.inbound_document
        where file_path is not null`;
  const references =
    sourceColumns.trim() === "t"
      ? `${attachmentRefs} union all ${sourceRefs}`
      : attachmentRefs;

  const rows = join(directory, "restored-attachments.jsonl");
  await runBackupTool(
    "Reading restored attachment references",
    "psql",
    [
      ...args,
      "--output",
      rows,
      "-c",
      `select row_to_json(files) from (
      select distinct on (path) path, size, sha256 from (
        ${references}
      ) refs
      order by path, priority
    ) files`,
    ],
    options,
  );
  const expected = new Map(manifest.files.map((file) => [file.path, file]));
  const input = createReadStream(rows);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let readError: Error | undefined;
  lines.on("error", (error) => {
    readError = error;
  });
  try {
    for await (const line of lines) {
      const file: BackupManifest["files"][number] = JSON.parse(line);
      const match = expected.get(file.path);
      if (!match || match.size !== file.size || match.sha256 !== file.sha256) {
        throw new Error(
          "Restored attachments do not match the backup manifest",
        );
      }
      expected.delete(file.path);
    }
  } finally {
    input.destroy();
  }
  if (readError) throw readError;
  if (expected.size) {
    throw new Error("Restored attachments do not match the backup manifest");
  }
}

export async function recoverBackup({
  drill,
  snapshot,
}: {
  drill: boolean;
  snapshot?: string;
}) {
  const set = backupSet();
  const identity = requiredBackupEnv(
    "BACKUP_AGE_IDENTITY_FILE",
    process.env.BACKUP_AGE_IDENTITY_FILE,
  );
  const database = recoveryTarget(drill);
  const selected = await findRecoveryPoint(set, snapshot);

  return withBackupScratch(async (directory) => {
    await runBackupTool("Restoring recovery point", "restic", [
      "restore",
      selected,
      "--target",
      directory,
      "--verify",
    ]);
    const manifest = parseBackupManifest(
      JSON.parse(await readFile(join(directory, "manifest.json"), "utf8")),
    );
    const uploads = join(directory, "uploads");
    for (const file of manifest.files) await verifyAttachment(uploads, file);
    const dump = join(directory, "database.dump");
    await runBackupTool("Decrypting the database dump", "age", [
      "--decrypt",
      "-i",
      identity,
      "-o",
      dump,
      join(directory, "database.dump.age"),
    ]);
    await runBackupTool("Checking the database archive", "pg_restore", [
      "--list",
      dump,
    ]);

    const uploadsTarget = drill ? undefined : await prepareUploadsTarget();
    const maintenance = ["--maintenance-db", database.admin, database.name];
    const options = { env: database.env };
    // Never use --clean or reuse a named database. createdb fails if the
    // name already exists, including if another recovery just claimed it.
    await runBackupTool(
      "Creating a fresh recovery database",
      "createdb",
      maintenance,
      options,
    );
    try {
      await runBackupTool(
        "Restoring the database",
        "pg_restore",
        [
          "--no-owner",
          "--no-acl",
          "--exit-on-error",
          "--single-transaction",
          "--dbname",
          database.target,
          dump,
        ],
        options,
      );
      await verifyDatabase(database, manifest, drill, directory);
      if (uploadsTarget)
        await restoreUploads(uploadsTarget, directory, manifest);
    } finally {
      if (drill)
        await runBackupTool(
          "Removing the drill database",
          "dropdb",
          maintenance,
          options,
        );
    }
    return { snapshot: selected, files: manifest.files.length };
  });
}
