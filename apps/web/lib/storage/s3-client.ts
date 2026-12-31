import { S3Client } from "@aws-sdk/client-s3";

/**
 * Without limits a hung store is waited for for ever. `requestTimeout` runs
 * until the answer's headers, so it holds a whole upload: it is a ceiling for a
 * slow line. `socketTimeout` is the longest pause with no byte either way.
 */
export const S3_LIMITS = {
  connectionTimeout: 5_000,
  requestTimeout: 10 * 60_000,
  socketTimeout: 60_000,
};

/** A client whose request rejects with a `TimeoutError` past a limit; 0 is none. */
export function createS3Client(limits: typeof S3_LIMITS): S3Client {
  return new S3Client({
    region: process.env.S3_REGION || "eu-west-1",
    endpoint: process.env.S3_ENDPOINT,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID || "",
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || "",
    },
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
    requestHandler: { ...limits, throwOnRequestTimeout: true },
  });
}

export const s3Client = createS3Client(S3_LIMITS);

/** For an object a browser reads at its own pace: it may pause for any time. */
export const s3BrowserClient = createS3Client({
  ...S3_LIMITS,
  socketTimeout: 0,
});

export const BUCKET = process.env.S3_BUCKET || "opentab-uploads";

export const S3_PUBLIC_ENDPOINT =
  process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT;
