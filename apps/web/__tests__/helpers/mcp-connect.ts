import {
  authorizeUrl,
  call,
  pkce,
  CLIENT_ID,
  REDIRECT_URI,
  type McpAuthHarness,
} from "./mcp-auth";

export interface Connection {
  accessToken: string;
  refreshToken: string;
}

/** Runs authorize, consent (accept) and the code exchange for a signed-in user. */
export async function connect(
  h: McpAuthHarness,
  user: { cookie: string },
): Promise<Connection> {
  const { verifier, challenge } = pkce();
  const authorize = await call(h, authorizeUrl(h, { challenge }), {
    cookie: user.cookie,
  });
  const consentLoc = new URL(
    authorize.headers.get("location")!,
    h.config.origin,
  );
  const accept = await call(h, `${h.config.origin}/api/auth/oauth2/consent`, {
    method: "POST",
    cookie: user.cookie,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      accept: true,
      oauth_query: consentLoc.search.slice(1),
    }),
  });
  const { url } = (await accept.json()) as { url: string };
  const code = new URL(url).searchParams.get("code")!;
  const token = await call(h, `${h.config.origin}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier,
      resource: h.config.resource,
    }),
  });
  const body = (await token.json()) as {
    access_token: string;
    refresh_token: string;
  };
  return { accessToken: body.access_token, refreshToken: body.refresh_token };
}

export function refresh(
  h: McpAuthHarness,
  refreshToken: string,
): Promise<Response> {
  return call(h, `${h.config.origin}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
      resource: h.config.resource,
    }),
  });
}

/** A correctly signed access token with the given claims (tests only). */
export async function signAccessToken(
  h: McpAuthHarness,
  claims: Record<string, unknown>,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const api = h.auth.api as unknown as {
    signJWT: (a: {
      body: { payload: Record<string, unknown> };
    }) => Promise<{ token: string }>;
  };
  const { token } = await api.signJWT({
    body: {
      payload: {
        iss: `${h.config.origin}/api/auth`,
        aud: h.config.resource,
        azp: CLIENT_ID,
        scope: "mcp:read",
        iat: now,
        exp: now + 600,
        ...claims,
      },
    },
  });
  return token;
}

/** One MCP request (2026-07-28 envelope) as the endpoint receives it. */
export function mcpRequest(
  h: McpAuthHarness,
  body: unknown,
  opts: {
    token?: string;
    headers?: Record<string, string>;
    rawBody?: string;
  } = {},
): Request {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    host: h.config.host,
    ...opts.headers,
  });
  const msg = body as { method?: string; params?: { name?: string } } | null;
  if (msg?.method) headers.set("mcp-method", msg.method);
  if (msg?.params?.name) headers.set("mcp-name", msg.params.name);
  if (opts.token) headers.set("authorization", `Bearer ${opts.token}`);
  return new Request(h.config.resource, {
    method: "POST",
    headers,
    body: opts.rawBody ?? JSON.stringify(body),
  });
}

export function rpc(method: string, params: Record<string, unknown> = {}) {
  return {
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
  };
}
