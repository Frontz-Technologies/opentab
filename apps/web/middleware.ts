import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isSharePath, SHARE_HEADERS } from "@/lib/share-paths";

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

/** The consent page must not be shown inside another site's frame. */
function frameBlocked(pathname: string): NextResponse {
  const res = NextResponse.next();
  if (pathname === "/consent") {
    res.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    res.headers.set("X-Frame-Options", "DENY");
  }
  return res;
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // The accountant share link is public by design and protected by its own
  // token, password and cookie. It is matched exactly, before any prefix
  // list, and always carries the no-referrer, no-store and CSP headers.
  if (isSharePath(pathname)) {
    const response = NextResponse.next();
    for (const [name, value] of Object.entries(SHARE_HEADERS)) {
      response.headers.set(name, value);
    }
    return response;
  }

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  // A dot normally means a static file and skips the session check. Nothing
  // under /share is a file, so a dotted path there is not exempt.
  const underShare = pathname === "/share" || pathname.startsWith("/share/");
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    (pathname.includes(".") && !underShare)
  ) {
    return NextResponse.next();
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
    pathname.startsWith("/settings/integrations/connected-apps")
  ) {
    return new NextResponse("Not found", { status: 404 });
  }

  return frameBlocked(pathname);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
