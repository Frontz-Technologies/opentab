import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { registerTestUser, TEST_USER } from "./helpers";

// The whole MCP flow with a test client: authorize with PKCE, sign in, agree
// on the consent page, get a token, list and call a tool, then Disconnect and
// see the same token and the refresh token stop working. A real client needs
// a public https client document, so this spec stores the client row itself
// (the rows the server stores for a client that read such a document). Nothing
// leaves the machine: the redirect goes to a loopback address that is
// answered inside the browser. Tokens are never printed.

// A trace would keep the tokens.
test.use({ trace: "off" });

const CLIENT_ID = "https://e2e-client.example.test/client.json";
// A port Chrome allows: it blocks some low ones before the request is routed.
const REDIRECT_URI = "http://127.0.0.1:47123/callback";
const CLIENT_NAME = "E2E Test Assistant";

function loadPostgres() {
  const rootDir = path.resolve(__dirname, "..");
  const mod = createRequire(path.join(rootDir, "packages/db/package.json"))(
    "postgres",
  );
  return mod.default ?? mod;
}

/** Stores the public PKCE client, and removes what an earlier run left. */
async function storeClient(resource: string): Promise<void> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("no database URL for the MCP e2e spec");
  const target = new URL(url);
  const localHost = ["localhost", "127.0.0.1"].includes(target.hostname);
  if (
    !localHost ||
    !["opentab_e2e", "opentab_dev"].includes(target.pathname.slice(1))
  ) {
    throw new Error(
      "refusing to seed a database that is not the local e2e one",
    );
  }
  const sql = loadPostgres()(url, { max: 1, onnotice: () => {} });
  try {
    await sql`DELETE FROM oauth_client WHERE client_id = ${CLIENT_ID}`;
    await sql`
      INSERT INTO oauth_client (
        id, client_id, name, redirect_uris, token_endpoint_auth_method,
        grant_types, response_types, require_pkce, scopes, disabled,
        created_at, updated_at
      ) VALUES (
        ${randomBytes(12).toString("hex")}, ${CLIENT_ID}, ${CLIENT_NAME},
        ${[REDIRECT_URI]}, 'none',
        ${["authorization_code", "refresh_token"]},
        ${["code"]}, true,
        ${["mcp:read", "offline_access"]}, false, now(), now()
      )`;
    // The server only accepts a client that is linked to the resource.
    await sql`
      INSERT INTO oauth_resource (id, identifier, name)
      VALUES (${randomBytes(12).toString("hex")}, ${resource}, 'OpenTab')
      ON CONFLICT (identifier) DO NOTHING`;
    await sql`
      INSERT INTO oauth_client_resource (id, client_id, resource_id, created_at)
      VALUES (${randomBytes(12).toString("hex")}, ${CLIENT_ID}, ${resource}, now())`;
  } finally {
    await sql.end();
  }
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function rpc(
  request: APIRequestContext,
  token: string,
  method: string,
  params?: object,
) {
  // The 2026-07-28 envelope: the endpoint refuses older protocol revisions.
  const name = (params as { name?: string } | undefined)?.name;
  return request.post("/api/mcp", {
    data: {
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    },
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
    },
  });
}

async function result(res: Awaited<ReturnType<typeof rpc>>) {
  const text = await res.text();
  const data = text.startsWith("{")
    ? text
    : (text.split("\n").find((l) => l.startsWith("data:")) ?? "data: {}").slice(
        5,
      );
  return JSON.parse(data).result;
}

test("connect an app, use its tools, then disconnect it", async ({
  page,
  request,
  baseURL,
}) => {
  await storeClient(`${baseURL}/api/mcp`);
  await registerTestUser(page);
  // The app starts with no session: the sign-in happens inside the flow.
  await page.context().clearCookies();
  await page.route("http://127.0.0.1:47123/**", (route) =>
    route.fulfill({ status: 200, body: "done" }),
  );

  const { verifier, challenge } = pkce();
  const authorize = new URL("/api/auth/oauth2/authorize", baseURL);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: "mcp:read offline_access",
    state: "e2e-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${baseURL}/api/mcp`,
  }).toString();

  // The sign-in limit allows 3 sign-ins, then counts again after 10 s.
  await page.waitForTimeout(11_000);
  await page.goto(authorize.toString());
  await expect(page).toHaveURL(/\/login/);
  await page.getByRole("textbox", { name: "Email" }).fill(TEST_USER.email);
  await page.getByLabel("Password", { exact: true }).fill(TEST_USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/consent/);
  await expect(page.getByText(CLIENT_NAME)).toBeVisible();
  await expect(
    page.getByText(/Settings > Integrations > Connected apps/),
  ).toBeVisible();
  // Read the address from the request: the page itself may abort while the
  // browser leaves for the loopback address.
  const callback = page.waitForRequest((r) => r.url().startsWith(REDIRECT_URI));
  await page.getByRole("button", { name: "Allow read-only access" }).click();
  const back = new URL((await callback).url());
  expect(back.searchParams.get("state")).toBe("e2e-state");
  const code = back.searchParams.get("code")!;

  const tokenRes = await request.post("/api/auth/oauth2/token", {
    form: {
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier,
      resource: `${baseURL}/api/mcp`,
    },
  });
  expect(tokenRes.status()).toBe(200);
  const tokens = await tokenRes.json();
  const accessToken = tokens.access_token as string;
  const refreshToken = tokens.refresh_token as string;

  const list = await result(await rpc(request, accessToken, "tools/list"));
  const names = list.tools.map((t: { name: string }) => t.name);
  expect(names).toContain("get_revenue_summary");
  for (const t of list.tools) expect(t.annotations.readOnlyHint).toBe(true);

  const call = await result(
    await rpc(request, accessToken, "tools/call", {
      name: "get_revenue_summary",
      arguments: { period: "this_year" },
    }),
  );
  expect(call.isError).not.toBe(true);
  expect(call.structuredContent.total).toBeDefined();

  // Control: the refresh token works while the app is connected.
  const control = await request.post("/api/auth/oauth2/token", {
    form: {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
      resource: `${baseURL}/api/mcp`,
    },
  });
  expect(control.status()).toBe(200);
  const rotated = (await control.json()).refresh_token as string | undefined;

  await page.goto("/settings/integrations/connected-apps");
  const row = page.getByRole("listitem").filter({ hasText: CLIENT_NAME });
  await expect(row).toContainText("e2e-client.example.test");
  await row.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText(CLIENT_NAME)).toHaveCount(0);

  const after = await rpc(request, accessToken, "tools/list");
  expect(after.status()).toBe(401);
  const refreshed = await request.post("/api/auth/oauth2/token", {
    form: {
      grant_type: "refresh_token",
      refresh_token: rotated ?? refreshToken,
      client_id: CLIENT_ID,
      resource: `${baseURL}/api/mcp`,
    },
  });
  expect(refreshed.status()).toBe(400);
});
