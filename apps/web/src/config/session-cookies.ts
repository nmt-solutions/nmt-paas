import type { NextResponse } from "next/server";

export const sessionCookie = "__Host-nmt-session";
// A scheduling hint only. The sealed credential and WorkOS determine access.
export const renewalCookie = "__Host-nmt-renew";
export const cookieOptions = {
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
} as const;

export function setSessionCookies(
  response: NextResponse,
  session: { sealedSession: string | null; renewAt: number; maxAge: number },
) {
  const options = { ...cookieOptions, maxAge: session.maxAge };
  if (session.sealedSession) {
    response.cookies.set(sessionCookie, session.sealedSession, options);
  }
  response.cookies.set(renewalCookie, String(session.renewAt), options);
}
