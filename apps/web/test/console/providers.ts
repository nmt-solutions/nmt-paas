import { createServer, type ServerResponse } from "node:http";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { json as readJson } from "node:stream/consumers";
import { SignJWT } from "jose";

export const targetId = "977aec51-b5bb-4189-8efa-65e26f128c41";
export const recoveryId = "2a109f2a-7a9d-43b9-9023-ac21dad8ea35";
export const recoveryRuntime = "c".repeat(64);
export const fenceId = "788b5e7f-afaa-4719-8941-d9d8ea31ace4";
export const fenceRuntime = "f".repeat(64);
export const scopeId = "76b981b3-d919-4417-95fb-0eee9fb7c19b";
export const scopeRuntime = "d".repeat(64);
export const runtimeId = "a".repeat(64);
export const siblingId = "b".repeat(64);

export async function providers() {
  const containers = new Set([runtimeId, siblingId]);
  const volumes = new Set(["finance-db"]);
  const loseReply = new Set<string>();
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const permissions = new Set<string>();
  const identity = { id: "user_owner" };
  const issueToken = (userId: string) =>
    new SignJWT({ sid: "session_console", permissions: [...permissions] })
      .setProtectedHeader({ alg: "RS256", kid: "console" })
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);

  const apiKey = randomBytes(32).toString("hex");
  const codes = new Map<string, string>();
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
      codes.set(code, identity.id);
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
        typeof body.code !== "string"
      ) {
        response.writeHead(400).end();
        return;
      }

      const userId = codes.get(body.code);
      if (!userId) {
        response.writeHead(400).end();
        return;
      }
      codes.delete(body.code);
      json({
        user: {
          object: "user",
          id: userId,
          email: "owner@example.invalid",
          email_verified: true,
          first_name: "Console",
          last_name: "Owner",
        },
        access_token: await issueToken(userId),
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
      url.pathname === "/deployments/queue" &&
      request.method === "POST" &&
      request.headers.authorization === `Bearer ${apiKey}`
    ) {
      json({ status: "success", statusCode: 200, data: true });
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

    if (
      request.headers.authorization === `Bearer ${apiKey}` &&
      request.method === "POST" &&
      ["/initialization/inspect", "/initialization/remove"].includes(
        url.pathname,
      )
    ) {
      const input = (await readJson(request)) as {
        targetId: string;
        hostId: string;
        artifacts: { id: string }[];
      };
      const approved = new Map([
        [targetId, runtimeId],
        [recoveryId, recoveryRuntime],
        [fenceId, fenceRuntime],
        [scopeId, scopeRuntime],
      ]).get(input.targetId);
      if (
        input.hostId !== "test-host" ||
        !approved ||
        input.artifacts.length !== 1 ||
        input.artifacts[0]?.id !== approved
      ) {
        response.writeHead(409).end();
        return;
      }
      if (url.pathname === "/initialization/remove") {
        for (const artifact of input.artifacts) {
          containers.delete(artifact.id);
        }
        if (loseReply.delete(input.targetId)) {
          response.destroy();
          return;
        }
      }
      json({
        hostId: input.hostId,
        targetId: input.targetId,
        remaining: [...containers].filter((id) => id === approved),
        retainedContainers: [...containers].filter((id) => id !== approved)
          .length,
        retainedVolumes: volumes.size,
      });
      return;
    }
    response.writeHead(404).end();
  });
  return {
    server,
    identity,
    apiKey,
    subscriptions,
    permissions,
    containers,
    volumes,
    loseReply,
  };
}
