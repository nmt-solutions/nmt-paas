import { authkitProxy } from "@workos-inc/authkit-nextjs";
import { NextResponse, type NextMiddleware } from "next/server";
import activation from "./config/activation.json";
import { appRoutes } from "./routes";

const unauthenticatedPaths = appRoutes
  .filter((route) => !route.isProtected)
  .map((route) => route.path.toString())
  .concat([
    "/",
    "/api/auth/callback",
    "/api/auth/login",
    "/api/trpc/:path*",
    // Explicitly exclude these API endpoints from middleware/auth enforcement:
    "/api/webhooks/:path*",
    // Exclude all CRON JOB Paths
    "/api/v1/crons/:path*",
  ]);

const authenticate = authkitProxy({
  middlewareAuth: {
    enabled: true,
    unauthenticatedPaths,
  },
  redirectUri: process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI ?? undefined,
});

const proxy: NextMiddleware = (request, event) => {
  const { pathname } = request.nextUrl;
  const isRead = request.method === "GET" || request.method === "HEAD";
  if (isRead && pathname === "/favicon.ico") {
    return NextResponse.rewrite(new URL("/assets/nmt-logo.svg", request.url));
  }

  if (isRead && pathname === "/assets/nmt-logo.svg") {
    return NextResponse.next();
  }

  // P15 (#34) also gates automatic AuthKit redirects and session refreshes.
  if (activation.workos) {
    return authenticate(request, event);
  }

  if (isRead && pathname === "/") {
    return NextResponse.next();
  }

  return new NextResponse("Sign-in is unavailable.", {
    status: 503,
    headers: { "Cache-Control": "no-store" },
  });
};

export default proxy;

export const config = {
  matcher: [
    // Apply middleware to all frontend routes except Next internals and image assets
    "/((?!_next/static|_next/image|.*\\.png$).*)",

    // Match all API routes simply; specific excluded API routes are listed above in unauthenticatedPaths
    "/api/:path*",
  ],
};
