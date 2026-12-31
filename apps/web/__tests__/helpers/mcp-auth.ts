import { createHash, randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
import * as schema from "@opentab/db/schema";
import {
  createTestDb,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { buildMcpAuthOptions } from "@/lib/mcp/auth-plugins";
import { getMcpConfig, type McpConfig } from "@/lib/mcp/config";

const APP_ORIGIN = "http://localhost:3000";
export const CLIENT_ID = "https://client.example.com/client.json";
export const REDIRECT_URI = "https://client.example.com/callback";

/** What the fake client-document transport serves; tests replace entries. */
export const clientDocuments = new Map<string, () => Response>();

export function validClientDocument(
  overrides: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({
      client_id: CLIENT_ID,
      client_name: "Example Assistant",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...overrides,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const fakeTransport = async (input: RequestInfo | URL): Promise<Response> => {
  const url = typeof input === "string" ? input : input.toString();
  const serve = clientDocuments.get(url);
  if (!serve) return new Response("not found", { status: 404 });
  return serve();
};

export interface McpAuthHarness {
  db: TestDatabase;
  config: McpConfig;
  auth: ReturnType<typeof makeAuth>;
  teardown: () => Promise<void>;
}

function makeAuth(
  db: TestDatabase,
  config: McpConfig,
  scopes?: readonly string[],
) {
  return betterAuth({
    secret: "test-secret-test-secret-test-secret-0123",
    database: drizzleAdapter(db, { provider: "pg", schema }),
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: false },
    user: {
      additionalFields: {
        isDemo: { type: "boolean", required: false, input: false },
      },
    },
    ...buildMcpAuthOptions(
      config,
      async (userId) => {
        const [row] = await db
          .select({ role: schema.orgMemberships.role })
          .from(schema.orgMemberships)
          .where(eq(schema.orgMemberships.userId, userId))
          .limit(1);
        return row?.role ?? null;
      },
      fakeTransport as Parameters<typeof buildMcpAuthOptions>[2],
      scopes,
    ),
  });
}

export async function setupMcpAuth(
  env: Record<string, string | undefined> = {},
  scopes?: readonly string[],
): Promise<McpAuthHarness> {
  const { db, teardown } = await createTestDb();
  const config = getMcpConfig({ NEXT_PUBLIC_APP_URL: APP_ORIGIN, ...env });
  clientDocuments.clear();
  clientDocuments.set(CLIENT_ID, () => validClientDocument());
  return { db, config, auth: makeAuth(db, config, scopes), teardown };
}

/** Register a user and return the session cookie header. */
export async function signUp(
  h: McpAuthHarness,
  email: string,
  role: "owner" | "admin" | "accountant" | "member" = "owner",
): Promise<{ cookie: string; userId: string }> {
  const res = await h.auth.api.signUpEmail({
    body: {
      email,
      password: "correct-horse-battery",
      name: "Test User",
      ...{ country: "GR", currency: "EUR" },
    },
    asResponse: true,
  });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const body = (await res.json()) as { user: { id: string } };
  const [org] = await h.db
    .insert(schema.organisations)
    .values(testOrg({ name: `Org of ${email}`, slug: `org-${body.user.id}` }))
    .returning();
  await h.db
    .insert(schema.orgMemberships)
    .values({ userId: body.user.id, orgId: org.id, role });
  return { cookie, userId: body.user.id };
}

/** Payload of a JWT, without checking the signature (tests only). */
export function decodeClaims(jwt: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function authorizeUrl(
  h: McpAuthHarness,
  opts: { challenge: string; scope?: string; resource?: string },
): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: opts.scope ?? "mcp:read offline_access",
    state: "state-1",
    code_challenge: opts.challenge,
    code_challenge_method: "S256",
    resource: opts.resource ?? h.config.resource,
  });
  return `${h.config.origin}/api/auth/oauth2/authorize?${q}`;
}

export function call(
  h: McpAuthHarness,
  url: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const { cookie, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (cookie) headers.set("cookie", cookie);
  headers.set("origin", h.config.origin);
  return h.auth.handler(
    new Request(url, { ...rest, headers, redirect: "manual" }),
  );
}
