import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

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

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    pathname.includes(".")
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
