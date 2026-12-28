import {
  NextResponse,
  type NextMiddleware,
  type NextRequest,
} from "next/server";
import {
  renewalCookie,
  sessionCookie,
  setSessionCookies,
} from "./config/session-cookies";
import { productionSites } from "./config/production-sites";
import activation from "./config/activation.json";

function acceptsRequest(request: NextRequest) {
  // The registered callback is the only authority for the console origin.
  // Never derive it from a browser-supplied or forwarded host.
  const callback = process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI;
  const hosted = process.env.BASE_DOMAIN?.toLowerCase().replace(/\.$/, "");
  if (!callback || !URL.canParse(callback) || !hosted) return false;
  const consoleUrl = new URL(callback);
  const hostname = consoleUrl.hostname.replace(/\.$/, "");
  if (
    consoleUrl.pathname !== "/api/auth/callback" ||
    (consoleUrl.protocol !== "https:" && consoleUrl.hostname !== "localhost") ||
    hostname === hosted ||
    (hostname.endsWith(`.${hosted}`) && !productionSites(callback, hosted)) ||
    request.headers.get("host") !== consoleUrl.host ||
    // Next fills these fields even for direct requests. They can only
    // corroborate the registered origin, never override it.
    request.headers.has("forwarded") ||
    request.headers.get("x-forwarded-host") !== consoleUrl.host ||
    request.headers.get("x-forwarded-proto") !==
      consoleUrl.protocol.slice(0, -1) ||
    request.headers.get("x-forwarded-port") !==
      (consoleUrl.port || (consoleUrl.protocol === "https:" ? "443" : "80")) ||
    request.nextUrl.protocol !== consoleUrl.protocol
  ) {
    return false;
  }

  const reading = request.method === "GET" || request.method === "HEAD";
  const origin = request.headers.get("origin");
  if (
    request.method === "OPTIONS" ||
    (origin !== null && origin !== consoleUrl.origin)
  ) {
    return false;
  }
  // Allow document navigation and the provider's PKCE callback. All writes
  // require an explicit matching Origin, even if fetch metadata is absent.
  const path = request.nextUrl.pathname;
  if (reading && (!path.startsWith("/api/") || path === consoleUrl.pathname)) {
    return true;
  }
  if (!reading && path !== "/api/auth/logout") {
    const type = request.headers.get("content-type")?.split(";", 1)[0];
    const upload =
      request.method === "PUT" &&
      /^\/api\/projects\/\d+\/services\/[0-9a-f-]{36}\/artifacts$/.test(path);
    if (
      type?.trim().toLowerCase() !==
      (upload ? "application/octet-stream" : "application/json")
    )
      return false;
  }
  const site = request.headers.get("sec-fetch-site");
  // Only authenticated server callers may omit Origin on these routes.
  // Keep the console host and JSON checks and never accept a user session.
  if (path === "/api/jobs/trigger" && request.method === "POST") {
    return !site && origin === null && !request.headers.has("cookie");
  }
  if (
    (path === "/api/github/push" ||
      path === "/api/payments/webhook" ||
      path === "/api/email/webhook") &&
    request.method === "POST"
  ) {
    return !site && origin === null && !request.headers.has("cookie");
  }
  return (
    (reading || origin === consoleUrl.origin) &&
    (!site || site === "same-origin")
  );
}

async function renewBrowserSession(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === "/api/auth/login" || pathname === "/api/auth/callback") {
    return;
  }

  // The hint avoids loading database and identity clients on every page and
  // API call. Browsers with a pre-upgrade cookie can acquire it on navigation.
  const hint = request.cookies.get(renewalCookie);
  if (!hint && request.headers.get("sec-fetch-dest") !== "document") return;
  if (hint && Number(hint.value) > Date.now() / 1000) return;
  const data = request.cookies.get(sessionCookie);
  if (!data) return;

  const { renewConsoleSession } = await import("./services/console-session");
  const renewed = await renewConsoleSession(data.value);
  if (renewed === "unavailable") {
    if (pathname === "/api/auth/logout") return;
    return new NextResponse(
      "Couldn’t verify your session. Try again in a moment.",
      {
        status: 503,
        headers: { "Cache-Control": "private, no-store", "Retry-After": "2" },
      },
    );
  }
  if (!renewed) {
    // Refuse this request without clearing a newer session from another tab.
    request.cookies.delete(sessionCookie);
    return;
  }
  // Forward the new cookie on this request as well as saving it in the
  // browser. Otherwise the first request after expiry still sees a 401.
  if (renewed.sealedSession) {
    request.cookies.set(sessionCookie, renewed.sealedSession);
  }
  return (response: NextResponse) => setSessionCookies(response, renewed);
}

const proxy: NextMiddleware = async (request) => {
  const { pathname } = request.nextUrl;
  const isRead = request.method === "GET" || request.method === "HEAD";
  if (isRead && pathname === "/favicon.ico") {
    return NextResponse.rewrite(new URL("/assets/nmt-logo.svg", request.url));
  }

  if (isRead && pathname === "/assets/nmt-logo.svg") {
    return NextResponse.next();
  }

  if (activation.workos) {
    if (!acceptsRequest(request)) {
      return new NextResponse("Open the console and try again.", {
        status: 403,
        headers: { "Cache-Control": "no-store" },
      });
    }
    const renewal = await renewBrowserSession(request);
    if (renewal instanceof NextResponse) return renewal;
    const headers = new Headers(request.headers);
    const response = NextResponse.next({ request: { headers } });
    renewal?.(response);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "same-origin");
    response.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return response;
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
  matcher: ["/((?!_next/static|_next/image).*)"],
};
