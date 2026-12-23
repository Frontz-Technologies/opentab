import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import type { Job } from "bullmq";
import { createLogger } from "@/lib/logging";
import { backupConnection } from "@/lib/tenancy/backup";

const log = createLogger("backup");

/**
 * A run that is alive but stuck (a stopped process, an S3 server that takes data and never
 * answers) would hold the job and, in combined mode, the snapshot open for ever. Past this
 * limit both processes are killed, `onLimit` ends what else is waiting (the S3 upload), and the
 * job fails like any other failed run, with no file.
 */
const DUMP_TIME_LIMIT_MS = 4 * 60 * 60 * 1000;

function stopAfterTimeLimit(
  onLimit: () => void,
  ...processes: ReturnType<typeof spawn>[]
): { clear: () => void; expired: () => boolean } {
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    log.error("backup stopped: time limit reached", {
      hours: DUMP_TIME_LIMIT_MS / 3_600_000,
    });
    // SIGKILL: a stopped process does not act on SIGTERM.
    for (const proc of processes) proc.kill("SIGKILL");
    onLimit();
  }, DUMP_TIME_LIMIT_MS);
  return { clear: () => clearTimeout(timer), expired: () => expired };
}

/** What the job reports when the limit ended it, instead of the error that the kill caused. */
const limitError = () =>
  new Error(
    `The backup was stopped after ${DUMP_TIME_LIMIT_MS / 3_600_000} hours`,
  );

/** pg_dump arguments: the role (when there is one) and the connection without its password. */
function dumpArgs(
  role: string | undefined,
  dsn: string,
  snapshot?: string,
): string[] {
  return [
    "-Fc",
    ...(snapshot ? ["--snapshot", snapshot] : []),
    ...(role ? [`--role=${role}`] : []),
    dsn,
  ];
}

/**
 * Exit 0 from `age -r <key> -o /dev/null` means the recipient is well-formed;
 * ENOENT (missing binary) rejects too.
 */
function validateAgePublicKey(key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn("age", ["-r", key, "-o", "/dev/null"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    proc.on("error", (err) => {
      reject(
        new Error(
          `failed to spawn age for key validation: ${(err as Error).message}`,
        ),
      );
    });
    proc.on("close", (code: number | null) => {
      if (code === 0) resolve();
      else reject(new Error(`invalid age recipient (exit ${code ?? "?"})`));
    });
    // empty stdin → age has nothing to encrypt, just validates the recipient
    proc.stdin.end();
  });
}

function waitForExit(
  proc: ReturnType<typeof spawn>,
  name: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let errored = false;
    proc.on("error", (err) => {
      errored = true;
      reject(new Error(`failed to spawn ${name}: ${(err as Error).message}`));
    });
    proc.on("close", (code: number | null) => {
      if (errored) return;
      if (code === 0) resolve();
      else reject(new Error(`${name} exited with ${code ?? "?"}`));
    });
  });
}

/**
 * The encrypted dump, as an upload body that ends only when pg_dump and age
 * both exited 0. A failure throws from the body: the stream is destroyed with
 * that error, the upload aborts (also a single PUT, which is sent only at the
 * end of the body) and no object is created. Either process is killed when the
 * body is abandoned. `failure()` returns the process error that ended the body,
 * which an upload error (for example a refused abort) must not hide.
 */
function encryptedDumpBody(
  dump: ReturnType<typeof spawn>,
  age: ReturnType<typeof spawn>,
  exits: Promise<unknown>,
): { body: Readable; failure: () => unknown } {
  let failure: unknown;
  async function* chunks() {
    try {
      for await (const chunk of age.stdout!) yield chunk;
      try {
        await exits;
      } catch (err) {
        failure = err;
        throw err;
      }
    } finally {
      dump.kill();
      age.kill();
    }
  }
  return {
    body: Readable.from(chunks(), { objectMode: false }),
    failure: () => failure,
  };
}

function timestampSlug(): string {
  // YYYY-MM-DD-HH-mm-ss in UTC, slugified from ISO 8601
  const iso = new Date().toISOString();
  // 2026-04-26T15:34:09.123Z → 2026-04-26-15-34-09
  return iso.slice(0, 19).replace("T", "-").replace(/:/g, "-");
}

export async function processBackup(_job: Job): Promise<{ key: string }> {
  const { url: dbUrl, role } = backupConnection();
  const agePub = process.env.BACKUP_AGE_PUBLIC_KEY;

  if (process.env.BACKUP_MODE === "combined") {
    if (!agePub) throw new Error("BACKUP_AGE_PUBLIC_KEY is not set");
    await validateAgePublicKey(agePub);
    const { processCombinedBackup } = await import("../backup/combined");
    const { postgresToolConnection } = await import("../backup/tools");
    const connection = postgresToolConnection(new URL(dbUrl));
    return processCombinedBackup(async (destination, snapshot) => {
      const dump = spawn("pg_dump", dumpArgs(role, connection.dsn, snapshot), {
        stdio: ["ignore", "pipe", "pipe"],
        env: connection.env,
      });
      const age = spawn("age", ["-r", agePub, "-o", destination], {
        stdio: ["pipe", "ignore", "ignore"],
      });
      // The error goes to the log, as in database mode; the thrown error stays generic.
      dump.stderr?.on("data", (c: Buffer) =>
        log.warn("pg_dump stderr", { stderr: c.toString() }),
      );
      const dumpDone = waitForExit(dump, "pg_dump");
      const ageDone = waitForExit(age, "age");
      const limit = stopAfterTimeLimit(() => {}, dump, age);
      try {
        await Promise.all([
          pipeline(dump.stdout, age.stdin),
          dumpDone,
          ageDone,
        ]);
      } catch {
        dump.kill();
        age.kill();
        await Promise.allSettled([dumpDone, ageDone]);
        throw limit.expired()
          ? limitError()
          : new Error("Could not produce the age-encrypted PostgreSQL dump");
      } finally {
        limit.clear();
      }
    });
  }

  const bucket = process.env.BACKUP_S3_BUCKET;
  const region = process.env.BACKUP_S3_REGION;
  const endpoint = process.env.BACKUP_S3_ENDPOINT;
  const accessKey = process.env.BACKUP_S3_ACCESS_KEY;
  const secretKey = process.env.BACKUP_S3_SECRET_KEY;
  if (!bucket) throw new Error("BACKUP_S3_BUCKET is not set");
  if (!region) throw new Error("BACKUP_S3_REGION is not set");
  if (!endpoint) throw new Error("BACKUP_S3_ENDPOINT is not set");
  if (!accessKey) throw new Error("BACKUP_S3_ACCESS_KEY is not set");
  if (!secretKey) throw new Error("BACKUP_S3_SECRET_KEY is not set");
  if (!agePub) throw new Error("BACKUP_AGE_PUBLIC_KEY is not set");

  // Fail fast if the recipient string is malformed — saves us spinning up
  // pg_dump on a doomed run.
  await validateAgePublicKey(agePub);

  const slug = timestampSlug();
  const key = `db/${slug}.dump.age`;

  log.info("starting backup", { slug, key });

  // pg_dump → age → S3 (streamed end-to-end, constant memory)
  // The password goes through the environment, not the command line.
  const { postgresToolConnection } = await import("../backup/tools");
  const connection = postgresToolConnection(new URL(dbUrl));
  const dump = spawn("pg_dump", dumpArgs(role, connection.dsn), {
    env: connection.env,
  });
  const age = spawn("age", ["-r", agePub]);

  dump.stderr.on("data", (c: Buffer) =>
    log.warn("pg_dump stderr", { stderr: c.toString() }),
  );
  age.stderr.on("data", (c: Buffer) =>
    log.warn("age stderr", { stderr: c.toString() }),
  );

  // Wire pg_dump → age. Watch for stdin write errors so a broken pipe
  // doesn't leave us hanging.
  dump.stdout.on("error", (err) =>
    log.warn("pg_dump stdout error", { msg: (err as Error).message }),
  );
  age.stdin.on("error", (err) =>
    log.warn("age stdin error", { msg: (err as Error).message }),
  );
  dump.stdout.pipe(age.stdin);

  const exits = Promise.all([
    waitForExit(dump, "pg_dump"),
    waitForExit(age, "age"),
  ]);
  exits.catch(() => {}); // reported when the body awaits it

  const s3 = new S3Client({
    region,
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
  });

  const { body, failure } = encryptedDumpBody(dump, age, exits);
  // One part at a time: with parallel parts, a refused part is only reported
  // once the other workers get more output, which hangs while pg_dump is
  // silent. Larger parts keep the round trips few; memory stays constant.
  const upload = new Upload({
    client: s3,
    queueSize: 1,
    partSize: 16 * 1024 * 1024,
    params: {
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: "application/octet-stream",
    },
  });

  // At the time limit the upload is aborted too: a silent S3 server would never fail it.
  const limit = stopAfterTimeLimit(() => void upload.abort(), dump, age);

  // The body only ends after both processes exited 0, so a failed run never
  // leaves an object that looks like a backup.
  try {
    await upload.done();
  } catch (err) {
    // Stop both processes now; a refused part must not wait for more output.
    dump.kill();
    age.kill();
    throw limit.expired() ? limitError() : (failure() ?? err);
  } finally {
    limit.clear();
    s3.destroy(); // closes a connection that an aborted upload left open
  }

  log.info("backup uploaded", { bucket, key });
  return { key };
}
