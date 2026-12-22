import { createServer, type ServerResponse } from "node:http";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { json as readJson } from "node:stream/consumers";
import { SignJWT } from "jose";

export async function providers() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwt = await new SignJWT({ sid: "session_console" })
    .setProtectedHeader({ alg: "RS256", kid: "console" })
    .setSubject("user_owner")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

  const apiKey = randomBytes(32).toString("hex");
  const codes = new Set<string>();
  const subscriptions = new Set<ServerResponse>();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    const json = (value: unknown) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    };

    if (url.pathname === "/user_management/authorize") {
      if (request.headers["sec-fetch-dest"] !== "document") {
        response.writeHead(204).end();
        return;
      }
      const callback = new URL(
        url.searchParams.get("redirect_uri") ?? "/",
        url,
      );
      const state = url.searchParams.get("state");
      if (
        callback.hostname !== "localhost" ||
        callback.pathname !== "/api/auth/callback" ||
        !state
      ) {
        response.writeHead(400).end();
        return;
      }
      const code = randomBytes(16).toString("hex");
      codes.add(code);
      callback.searchParams.set("state", state);
      callback.searchParams.set("code", code);
      response.writeHead(302, { Location: callback.href }).end();
      return;
    }

    if (
      url.pathname === "/user_management/authenticate" &&
      request.method === "POST"
    ) {
      const body = await readJson(request).catch(() => undefined);
      if (
        !body ||
        typeof body !== "object" ||
        !("code" in body) ||
        typeof body.code !== "string" ||
        !codes.delete(body.code)
      ) {
        response.writeHead(400).end();
        return;
      }

      json({
        user: {
          object: "user",
          id: "user_owner",
          email: "owner@example.invalid",
          email_verified: true,
          first_name: "Console",
          last_name: "Owner",
        },
        access_token: jwt,
        refresh_token: "console-refresh",
      });
      return;
    }

    if (url.pathname === "/sso/jwks/client_console") {
      json({
        keys: [{ ...publicKey.export({ format: "jwk" }), kid: "console" }],
      });
      return;
    }

    if (
      url.pathname === "/logs/stream/11" &&
      request.headers.authorization === `Bearer ${apiKey}`
    ) {
      subscriptions.add(response);
      response.once("close", () => subscriptions.delete(response));
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write('event: runtime\ndata: {"deploymentId":11}\n\n');
      response.write('data: "Listening on port 8080"\n\n');
      return;
    }

    response.writeHead(404).end();
  });
  return { server, apiKey, subscriptions };
}
