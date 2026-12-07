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
];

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

  if (publicPaths.some((path) => pathname.startsWith(path))) {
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

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
