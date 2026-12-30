import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { Readable } from "stream";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages } from "@opentab/db/schema";
import { readZip } from "./helpers/read-zip";
import {
  seedInvoice,
  seedOrgWithUser,
} from "./helpers/accountant-package-fixture";

const { dbHolder, renderInvoiceMock, s3 } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  renderInvoiceMock: vi.fn(),
  s3: {
    // Stub S3 client: the real `Upload` class runs against it.
    send: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/invoicing", () => ({
  renderInvoicePdf: renderInvoiceMock,
  renderCreditNotePdf: vi.fn(),
}));
vi.mock("@/lib/storage/s3-client", async () => {
  const { S3Client } = await import("@aws-sdk/client-s3");
  const client = new S3Client({
    region: "eu-central-1",
    endpoint: "http://s3.invalid",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  });
  // Only the network call is stubbed; `Upload` itself is the real class.
  client.send = s3.send as unknown as typeof client.send;
  return { s3Client: client, BUCKET: "test-bucket" };
});

import { buildPackage } from "@/lib/accountant-package";

/** Reads a request body (Buffer, string or stream) into one Buffer. */
async function bodyBytes(body: unknown): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === "string") return Buffer.from(body);
  const chunks: Buffer[] = [];
  for await (const chunk of body as Readable) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe("accountant package build on S3 storage", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;
  const previousS3 = process.env.S3_ENDPOINT;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    process.env.S3_ENDPOINT = "http://s3.invalid";
    org = await seedOrgWithUser(db, "pkg-s3");
    await seedInvoice(db, org, { invoiceNumber: "INV-S3" });
    renderInvoiceMock.mockResolvedValue({ pdf: Buffer.from("%PDF-s3") });
  });

  afterAll(async () => {
    if (previousS3 === undefined) delete process.env.S3_ENDPOINT;
    else process.env.S3_ENDPOINT = previousS3;
    await teardown();
  });

  async function newPackage() {
    const [row] = await db
      .insert(accountantPackages)
      .values({
        orgId: org.orgId,
        createdBy: org.userId,
        period: "2026-03",
        status: "building",
      })
      .returning();
    return row;
  }

  it("uploads the archive through the real Upload class", async () => {
    let uploaded: Buffer | null = null;
    s3.send.mockImplementation(
      async (command: { input?: { Body?: unknown } }) => {
        if (command.input?.Body !== undefined) {
          uploaded = await bodyBytes(command.input.Body);
        }
        return {};
      },
    );
    const pkg = await newPackage();

    const result = await buildPackage(org.orgId, pkg.id);

    expect(result.entryCount).toBe(1);
    const entries = readZip(uploaded as unknown as Buffer);
    expect([...entries.keys()].some((n) => n.startsWith("issued/"))).toBe(true);
    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.status).toBe("ready");
  });

  it("fails the build, without hanging, when the upload fails", async () => {
    s3.send.mockRejectedValue(new Error("storage down"));
    const pkg = await newPackage();

    await expect(buildPackage(org.orgId, pkg.id)).rejects.toThrow(
      "storage down",
    );

    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.status).not.toBe("ready");
  });
});
