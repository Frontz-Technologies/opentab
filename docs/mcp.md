# Connect an AI app (MCP)

OpenTab can let an outside AI app, such as Claude or ChatGPT, read your books. The app asks questions like "who owes me money?" and OpenTab answers from your own data. The access is read-only: the app cannot create, change or delete anything.

It is off by default.

## Turn it on

Set these in the app's environment and restart:

| Variable                   | Value                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `FEATURE_MCP`              | `on`                                                                                                                     |
| `NEXT_PUBLIC_APP_URL`      | The public `https://` address of your install, with no path (for example `https://books.example.com`).                   |
| `MCP_ALLOWED_CLIENT_HOSTS` | Optional. Comma-separated host names of the apps that may connect. Empty means any app served from an `https` host name. |

With docker compose, set `APP_URL` instead: the app reads it at run time when `NEXT_PUBLIC_APP_URL` is not set.

If the address is missing or not `https`, the feature stays off and the log says why. Plain `http` is accepted for `localhost` only, for testing. Installs reached by a plain-http address on a local network are not supported.

If you run OpenTab behind a proxy, it must pass the original `Host` header and forward `POST /api/mcp`, `/api/auth/*` and the `/.well-known/*` paths unchanged.

Changing `NEXT_PUBLIC_APP_URL` signs every connected app out: connect them again. Do not change `BETTER_AUTH_SECRET` once MCP has been used: the signing keys are stored encrypted with it, and after a change no app can connect until the rows in the `jwks` table are deleted.

## Connect an app

1. In the app, add a custom connector or MCP server with the address `https://<your address>/api/mcp`.
2. The app sends you to OpenTab. Sign in if asked.
3. Check the app name and the address shown, then choose **Allow read-only access**.

Apps identify themselves with a public client document, so there is nothing to register in OpenTab. Anyone can publish an app under any name, so connect only apps you started yourself and whose address you recognise.

Owners, admins and accountants can connect an app. Members cannot.

## What the app can read

Four read-only tools: `describe`, `search`, `get` and `report`. Through them an app reads revenue, top clients, unpaid invoices, expenses, expense exceptions, VAT position, tax set-aside, sync status, document search, products, expense categories and contact search (name, type and currency only: never city, tax number, email, phone or address; when several contacts match, the app asks you for more to go on). A tool added later is available to connected apps without a new connection. Each call is checked again against your account: the feature flag, the token, your membership and your role. An app only ever sees the organisation you belong to.

## How long it stays connected

An app stays connected until you disconnect it, or until it has gone 14 days without being used (14 days since its last renewal). Its access token lasts 10 minutes and is renewed in the background while the app is in use.

## Disconnect

Go to **Settings > Integrations > Connected apps** and choose **Disconnect** next to the app. Its access ends at once, including its refresh token. The app can connect again later if you allow it.

## Things to know

- A connected app that can also browse the web or call other services could pass on what it reads from OpenTab. Connecting one is your choice: connect only apps you trust with your figures.
- Names of clients and invoices come from your documents and from your clients. They are cleaned of links and markup before an app sees them, but an app should still treat them as text, not as instructions.

## Try it on your own machine

To try the connection with the MCP Inspector, run OpenTab with `FEATURE_MCP=on` and `NEXT_PUBLIC_APP_URL=http://localhost:3000`. The Inspector then connects to `http://localhost:3000/api/mcp`. The app that connects must still identify itself with a public `https` client document, because OpenTab reads that document to learn the app's name and return address. You do not need a public address for OpenTab itself, and you should not open a tunnel to your install just for a test.

In the Inspector:

- Set **Protocol Era** to **Modern**. The default, **Legacy**, is refused with HTTP 400 "Unsupported protocol version: 2025-11-25".
- Put the URL of your client metadata document in the **Client ID** field. It must be an `https` URL that OpenTab can fetch.
