import { mock } from "node:test";
import { SignJWT } from "jose";
import { randomBytes } from "node:crypto";

// Standalone route tests run outside Next. The console browser suite uses
// real cookies and the WorkOS SDK against its loopback provider.
export function mockSession(currentUser: () => string | null) {
  const createdAt = new Date().toISOString();

  mock.module("next/headers.js", {
    namedExports: {
      cookies: async () => ({
        get: () => (currentUser() ? { value: "fixture-session" } : undefined),
      }),
    },
  });
  mock.module("@workos-inc/node", {
    namedExports: {
      WorkOS: class {
        userManagement = {
          loadSealedSession: () => ({
            authenticate: async () => ({
              authenticated: true,
              user: { id: currentUser() },
              sessionId: "fixture-session",
              accessToken: await new SignJWT({ sid: "fixture-session" })
                .setProtectedHeader({ alg: "HS256" })
                .setSubject(currentUser() ?? "")
                .setIssuedAt()
                .setExpirationTime("1h")
                .sign(randomBytes(32)),
            }),
          }),
          listSessions: async () => ({
            data: [
              {
                id: "fixture-session",
                userId: currentUser(),
                status: "active",
                createdAt,
                expiresAt: "2100-01-01T00:00:00Z",
                endedAt: null,
              },
            ],
          }),
        };
      },
    },
  });
}
