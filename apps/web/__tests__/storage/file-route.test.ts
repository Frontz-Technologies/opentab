import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { NextRequest } from "next/server";

// GET /api/files/[...path]: only keys of the caller's org are served. Next
// decodes each catch-all segment, so a segment can carry "../" or "%".

const ORG = "orgaaaa1";
const OTHER_ORG = "orgbbbb2";

const { getSessionMock, getSignedUrlMock, sendMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  getSignedUrlMock: vi.fn(),
  sendMock: vi.fn(),
}));

// Paths as Next hands them to the handler, after decoding each segment.
const REJECTED: [string, string[]][] = [
  ["decoded parent segments", [ORG, "../../outside.txt"]],
  ["separate parent segment", [ORG, "..", "top-level.txt"]],
  ["org id as a prefix of another folder", [`${ORG}suffix`, "x"]],
  ["another org", [OTHER_ORG, "expenses", "b.pdf"]],
  ["a backslash", [ORG, "expenses\\own.pdf"]],
  ["a percent sign", [ORG, "expenses", "%6fwn.pdf"]],
  ["an empty part", [ORG, "", "expenses", "own.pdf"]],
  ["a dot part", [ORG, ".", "expenses", "own.pdf"]],
];

let root: string;
let uploads: string;

async function loadRoute() {
  vi.resetModules();
  vi.doMock("@/lib/session", () => ({ getSession: getSessionMock }));
  vi.doMock("@/lib/storage/s3-client", () => ({
    s3Client: { send: sendMock },
    s3BrowserClient: { send: sendMock },
    BUCKET: "test-bucket",
    S3_PUBLIC_ENDPOINT: undefined,
  }));
  vi.doMock("@aws-sdk/s3-request-presigner", () => ({
    getSignedUrl: getSignedUrlMock,
  }));
  return (await import("@/app/api/files/[...path]/route")).GET;
}

function call(
  GET: Awaited<ReturnType<typeof loadRoute>>,
  path: string[],
  query = "",
): Promise<Response> {
  return GET(new NextRequest(`http://localhost/api/files/x${query}`), {
    params: Promise.resolve({ path }),
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "opentab-files-route-"));
  uploads = join(root, "uploads");
  await mkdir(join(uploads, ORG, "expenses"), { recursive: true });
  await mkdir(join(uploads, `${ORG}suffix`), { recursive: true });
  await mkdir(join(uploads, OTHER_ORG, "expenses"), { recursive: true });
  await writeFile(join(uploads, ORG, "expenses", "own.pdf"), "own-bytes");
  await writeFile(join(uploads, ORG, "expenses", "%6fwn.pdf"), "percent-name");
  await writeFile(join(uploads, OTHER_ORG, "expenses", "b.pdf"), "other-org");
  await writeFile(join(uploads, `${ORG}suffix`, "x"), "suffix-org");
  // Files that exist but must never be served to ORG.
  await writeFile(join(root, "outside.txt"), "outside-uploads");
  await writeFile(join(uploads, "top-level.txt"), "inside-uploads-no-org");

  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue({ org: { id: ORG } });
  getSignedUrlMock.mockReset();
  getSignedUrlMock.mockResolvedValue("https://s3.example.com/signed");
  sendMock.mockReset();
  vi.stubEnv("UPLOADS_DIR", uploads);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("GET /api/files/[...path] (local backend)", () => {
  beforeEach(() => {
    vi.stubEnv("S3_ENDPOINT", "");
  });

  it("serves a file of the caller's org with nosniff", async () => {
    const GET = await loadRoute();
    const res = await call(GET, [ORG, "expenses", "own.pdf"]);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("own-bytes");
  });

  it("returns 401 without a session", async () => {
    getSessionMock.mockResolvedValue(null);
    const GET = await loadRoute();
    const res = await call(GET, [ORG, "expenses", "own.pdf"]);
    expect(res.status).toBe(401);
  });

  it("returns 404 for a missing file of the caller's org", async () => {
    const GET = await loadRoute();
    const res = await call(GET, [ORG, "expenses", "missing.pdf"]);
    expect(res.status).toBe(404);
  });

  it.each(REJECTED)("answers 404 for %s", async (_name, path) => {
    const GET = await loadRoute();
    const res = await call(GET, path);
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).not.toContain("outside-uploads");
    expect(body).not.toContain("percent-name");
    expect(body).not.toContain("inside-uploads-no-org");
    expect(body).not.toContain("suffix-org");
    expect(body).not.toContain("other-org");
  });

  it("answers a bad key the same way as a missing file", async () => {
    const GET = await loadRoute();
    const missing = await call(GET, [ORG, "expenses", "missing.pdf"]);
    const bad = await call(GET, [ORG, "../../outside.txt"]);
    expect(bad.status).toBe(missing.status);
    expect(await bad.json()).toEqual(await missing.json());
  });
});

describe("GET /api/files/[...path] (S3 backend)", () => {
  beforeEach(() => {
    vi.stubEnv("S3_ENDPOINT", "http://minio:9000");
  });

  it("redirects to a signed URL for a key of the caller's org", async () => {
    const GET = await loadRoute();
    const res = await call(GET, [ORG, "expenses", "own.pdf"]);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://s3.example.com/signed");
    expect(getSignedUrlMock).toHaveBeenCalledTimes(1);
  });

  it("serves a preview from our own origin, as the type of its name", async () => {
    sendMock.mockResolvedValue({
      Body: (async function* () {
        yield new TextEncoder().encode("own-bytes");
      })(),
    });
    const GET = await loadRoute();
    const res = await call(GET, [ORG, "expenses", "own.pdf"], "?preview=1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(await res.text()).toBe("own-bytes");
    expect(getSignedUrlMock).not.toHaveBeenCalled();
  });

  it.each(["page.html", "drawing.svg", "noext"])(
    "previews no %s",
    async (file) => {
      const GET = await loadRoute();
      const res = await call(GET, [ORG, "expenses", file], "?preview=1");
      expect(res.status).toBe(404);
      expect(sendMock).not.toHaveBeenCalled();
    },
  );

  it.each(REJECTED)(
    "makes no S3 call for %s",
    async (_name: string, path: string[]) => {
      const GET = await loadRoute();
      const res = await call(GET, path);
      expect(res.status).toBe(404);
      expect(getSignedUrlMock).not.toHaveBeenCalled();
      expect(sendMock).not.toHaveBeenCalled();
    },
  );
});
