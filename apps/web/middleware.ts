import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isSharePath, SHARE_HEADERS } from "@/lib/share-paths";
// Deep import on purpose: the `index.ts` would pull the logger (and its
// dynamic Sentry import) into the edge bundle.
import {
  prepareTrace,
  TRACE_RESPONSE_HEADER,
} from "@/lib/logging/trace-headers";

const publicPaths = [
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/api/auth",
  "/api/healthz",
  "/legal",
  "/api/mcp",
  "/.well-known",
];

/** The path itself or anything under it, never a longer name with that start. */
function isPublicPath(pathname: string): boolean {
  return publicPaths.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
}

const isUnder = (pathname: string, path: string) =>
  pathname === path || pathname.startsWith(`${path}/`);

/** The consent page and the approvals page must not be shown inside another site's frame. */
function frameBlocked(pathname: string, requestHeaders: Headers): NextResponse {
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  if (pathname === "/consent" || isUnder(pathname, "/approvals")) {
    res.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    res.headers.set("X-Frame-Options", "DENY");
  }
  return res;
}

export function middleware(request: NextRequest) {
  const { requestHeaders, traceId } = prepareTrace(request.headers);
  const response = route(request, requestHeaders);
  response.headers.set(TRACE_RESPONSE_HEADER, traceId);
  return response;
}

/** Picks the response for the request; `middleware` then sets `x-trace-id` on it. */
function route(request: NextRequest, requestHeaders: Headers): NextResponse {
  const { pathname } = request.nextUrl;
  const next = () =>
    NextResponse.next({ request: { headers: requestHeaders } });

  // The accountant share link is public by design and protected by its own
  // token, password and cookie. It is matched exactly, before any prefix
  // list, and always carries the no-referrer, no-store and CSP headers.
  if (isSharePath(pathname)) {
    const response = next();
    for (const [name, value] of Object.entries(SHARE_HEADERS)) {
      response.headers.set(name, value);
    }
    return response;
  }

  if (isPublicPath(pathname)) {
    return next();
  }

  // A dot normally means a static file and skips the session check. Nothing
  // under /share is a file, so a dotted path there is not exempt.
  const underShare = pathname === "/share" || pathname.startsWith("/share/");
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    (pathname.includes(".") && !underShare)
  ) {
    return next();
  }

  const sessionCookie =
    request.cookies.get("better-auth.session_token") ||
    request.cookies.get("__Secure-better-auth.session_token");

  if (!sessionCookie) {
    const loginUrl = new URL("/login", request.url);
    return NextResponse.redirect(loginUrl);
  }

  // The page streams, so its own notFound() would still answer 200.
  if (
    process.env.FEATURE_MCP !== "on" &&
    (pathname.startsWith("/settings/integrations/connected-apps") ||
      isUnder(pathname, "/approvals"))
  ) {
    return new NextResponse("Not found", { status: 404 });
  }

  return frameBlocked(pathname, requestHeaders);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
