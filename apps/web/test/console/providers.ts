import express from "express";
import { nodeAuth } from "../../../api/src/controllers/v1/authentication/node-auth";
import { nodeRouter } from "../../../api/src/router/v1/node.router";
import { retirementRouter } from "../../../api/src/router/v1/apps.router";
import { releaseBrokerRouter } from "../../../api/src/router/v1/release-broker.router";
import { retirementDockerFixture } from "../../../api/test/fixtures/retirement-docker";
import {
  fixtureChallenge,
  verificationKey,
} from "../../../../tests/node-credentials.mjs";
import { createServer, type ServerResponse } from "node:http";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { json as readJson } from "node:stream/consumers";
import { SignJWT } from "jose";
import { testNode } from "../../../../tests/preflight-fixture";
import { releaseFixture } from "./release-fixture";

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
  const queue = {
    mode: "available" as "available" | "offline" | "refused",
    deployments: new Set<number>(),
    publicationStatus: 201,
  };
  const containers = new Set([runtimeId, siblingId]);
  const runtime = await retirementDockerFixture();
  runtime.info.Labels.push(`nmt.test-runtime.${targetId}=${runtimeId}`);
  runtime.seed(1, 11, runtimeId);
  const node = express();
  const workload = testNode();
  let postgres:
    | Awaited<ReturnType<typeof import("./postgres-fixture").postgresFixture>>
    | undefined;
  const loseReply = new Set<string>();
  const releases = releaseFixture(workload);
  node.use(
    releaseBrokerRouter(releases.verificationKey, (input) =>
      releases.context(input),
    ),
  );
  const rogue = testNode();
  const tunnel = {
    misdirected: false,
    partitioned: false,
    unreachable: new Set<string>(),
  };
  function attachManager(
    node: ReturnType<typeof express>,
    workload: ReturnType<typeof testNode>,
    managerKey: string,
    databaseForNode: () => typeof postgres,
  ) {
    node.use((req, res, next) => {
      if (req.method === "HEAD" && req.headers["nmt-nonce"]) {
        const set = res.setHeader.bind(res);
        res.setHeader = (name, value) => {
          if (name.toLowerCase() === "nmt-challenge")
            (tunnel.misdirected ? rogue : workload).authenticate(
              req,
              res,
              String(value),
            );
          return set(name, value);
        };
      }
      next();
    });
    node.use(
      "/node/preflight",
      nodeAuth(managerKey),
      (req: express.Request, res: express.Response) => {
        const target = tunnel.misdirected ? rogue : workload;
        res.json(target.sign(req.body));
      },
    );
    node.use(
      "/node/tasks",
      nodeAuth(managerKey),
      async (req: express.Request, res: express.Response) => {
        try {
          const data = await releases.taskChannel(req.body, workload);
          if (data) res.status(200).send(data);
          else res.status(204).end();
        } catch {
          res.status(403).end();
        }
      },
    );
    node.use(
      "/node/executions",
      nodeAuth(managerKey),
      async (req: express.Request, res: express.Response) => {
        if (
          tunnel.partitioned ||
          tunnel.unreachable.has(req.body.executionId)
        ) {
          res.destroy();
          return;
        }
        const reply = req.body.postgres
          ? await databaseForNode()
              ?.execute(req.body)
              .catch(() => null)
          : req.body.release
            ? await releases.execute(req.body, workload)
            : workload.execute(req.body);
        if (req.body.action === "start") {
          // The synthetic VM has its own watchdog. A partition blocks every
          // management command, including the coordinator's deadline stop.
          const guest = workload.vms.get(req.body.executionId);
          if (guest) {
            const end = Math.min(guest.expiresAt, guest.leaseExpiresAt);
            setTimeout(
              () => {
                if (workload.vms.get(guest.executionId) === guest) {
                  workload.vms.delete(guest.executionId);
                }
              },
              // A disposable database clock can advance into the next grant.
              // Never give the guest longer than its actual issued interval.
              Math.max(0, end - Math.max(Date.now(), guest.issuedAt)),
            ).unref();
          }
        }
        const lost = workload.failure === "lost-" + req.body.action;
        workload.failure = null;
        if (
          lost ||
          (req.body.action === "stop" && loseReply.delete(req.body.executionId))
        ) {
          res.destroy();
          return;
        }
        res.json(reply);
      },
    );
  }
  attachManager(node, workload, verificationKey, () => postgres);
  const spare = testNode();
  spare.evidence.bundleDigest = "6".repeat(64);
  const peer = express();
  const spareKeys = generateKeyPairSync("ed25519");
  attachManager(
    peer,
    spare,
    spareKeys.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    () => undefined,
  );
  node.use("/node", nodeAuth(verificationKey), nodeRouter(runtime.docker));
  node.use(
    "/apps",
    nodeAuth(verificationKey),
    retirementRouter(runtime.docker),
  );
  const volumes = new Set(["finance-db"]);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const permissions = new Set<string>();
  const identity = {
    id: "user_owner",
    duplicateLoginCode: false,
    mfa: true,
    unavailable: false,
    hasAuthenticator: true,
    tokenAgeSeconds: 0,
    tokenLifetimeSeconds: 3600,
    accessExpires: 0,
    changeSessionOnRefresh: false,
    refreshes: 0,
  };
  const sessions = new Map<
    string,
    {
      id: string;
      user_id: string;
      status: string;
      created_at: string;
      expires_at: string;
      ended_at: string | null;
    }
  >();
  const refreshTokens = new Map<string, string>();
  const createSession = (userId: string) => {
    const sid = randomUUID();
    sessions.set(sid, {
      id: sid,
      user_id: userId,
      status: "active",
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      ended_at: null,
    });
    return sid;
  };
  const issueTokens = async (userId: string, sid: string) => {
    const refreshToken = "console-refresh-" + randomUUID();
    refreshTokens.set(refreshToken, sid);
    identity.accessExpires =
      Math.floor(Date.now() / 1000) + identity.tokenLifetimeSeconds;
    const accessToken = await new SignJWT({
      sid,
      permissions: [...permissions],
      amr: identity.mfa ? ["pwd", "mfa"] : ["pwd"],
    })
      .setProtectedHeader({ alg: "RS256", kid: "console" })
      .setSubject(userId)
      .setIssuedAt(Math.floor(Date.now() / 1000) - identity.tokenAgeSeconds)
      .setExpirationTime(identity.accessExpires)
      .sign(privateKey);
    return {
      user: {
        object: "user",
        id: userId,
        email:
          userId === "user_other"
            ? "other@example.invalid"
            : "owner@example.invalid",
        email_verified: true,
        first_name: "Console",
        last_name: "Owner",
      },
      access_token: accessToken,
      refresh_token: refreshToken,
    };
  };

  const apiKey = randomBytes(32).toString("hex");
  const codes = new Map<string, { userId: string; challenge: string }>();
  const challenges = new Map<string, string>();
  const subscriptions = new Set<ServerResponse>();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    const json = (value: unknown) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    };

    if (url.pathname === "/hosted") {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end('<form method="post"><button>Submit</button></form>');
      return;
    }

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
      const challenge = url.searchParams.get("code_challenge");
      if (
        callback.hostname !== "localhost" ||
        callback.pathname !== "/api/auth/callback" ||
        url.searchParams.get("code_challenge_method") !== "S256" ||
        !challenge ||
        !state
      ) {
        response.writeHead(400).end();
        return;
      }
      const code = randomBytes(16).toString("hex");
      codes.set(code, { userId: identity.id, challenge });
      callback.searchParams.set("state", state);
      callback.searchParams.set("code", code);
      if (identity.duplicateLoginCode) {
        callback.searchParams.append("code", "another-code");
      }
      response.writeHead(302, { Location: callback.href }).end();
      return;
    }

    if (
      url.pathname === "/user_management/authenticate" &&
      request.method === "POST"
    ) {
      const body = await readJson(request).catch(() => undefined);
      if (
        body &&
        typeof body === "object" &&
        "grant_type" in body &&
        body.grant_type === "refresh_token" &&
        "refresh_token" in body &&
        typeof body.refresh_token === "string"
      ) {
        if (identity.unavailable) {
          response.statusCode = 503;
          json({ message: "private-provider-diagnostic" });
          return;
        }
        const sid = refreshTokens.get(body.refresh_token);
        const session = sid && sessions.get(sid);
        if (
          !session ||
          session.status !== "active" ||
          Date.parse(session.expires_at) <= Date.now()
        ) {
          response.statusCode = 400;
          json({ error: "invalid_grant" });
          return;
        }
        refreshTokens.delete(body.refresh_token);
        identity.refreshes++;
        const refreshedId = identity.changeSessionOnRefresh
          ? createSession(session.user_id)
          : session.id;
        json(await issueTokens(session.user_id, refreshedId));
        return;
      }
      if (
        !body ||
        typeof body !== "object" ||
        !("code" in body) ||
        typeof body.code !== "string" ||
        !("code_verifier" in body) ||
        typeof body.code_verifier !== "string"
      ) {
        response.writeHead(400).end();
        return;
      }

      const login = codes.get(body.code);
      const challenge = createHash("sha256")
        .update(body.code_verifier)
        .digest("base64url");
      if (!login || login.challenge !== challenge) {
        response.writeHead(400).end();
        return;
      }
      codes.delete(body.code);
      const { userId } = login;
      json(await issueTokens(userId, createSession(userId)));
      return;
    }

    if (url.pathname === "/sso/jwks/client_console") {
      json({
        keys: [{ ...publicKey.export({ format: "jwk" }), kid: "console" }],
      });
      return;
    }

    const factors = /^\/user_management\/users\/([^/]+)\/auth_factors$/.exec(
      url.pathname,
    );
    if (factors && request.headers.authorization === "Bearer sk_fixture") {
      json({
        object: "list",
        data: identity.hasAuthenticator
          ? [
              {
                id: "fixture-factor",
                type: "totp",
                user_id: factors[1],
                totp: { issuer: "Fixture", user: factors[1] },
              },
            ]
          : [],
        list_metadata: { before: null, after: null },
      });
      return;
    }
    if (
      request.method === "POST" &&
      request.headers.authorization === "Bearer sk_fixture"
    ) {
      if (url.pathname === "/auth/factors/fixture-factor/challenge") {
        const id = randomUUID();
        challenges.set(id, "fixture-factor");
        json({ id, authentication_factor_id: "fixture-factor" });
        return;
      }
      const verify = /^\/auth\/challenges\/([^/]+)\/verify$/.exec(url.pathname);
      const id = verify?.[1];
      if (id && challenges.delete(id)) {
        const body = (await readJson(request)) as { code: string };
        json({
          valid: body.code === "235711",
          challenge: { id, authentication_factor_id: "fixture-factor" },
        });
        return;
      }
    }

    if (
      url.pathname === "/user_management/users/user_capacity" &&
      request.headers.authorization === "Bearer sk_fixture"
    ) {
      json({
        object: "user",
        id: "user_capacity",
        email: "verified@example.invalid",
        email_verified: true,
      });
      return;
    }
    const userSessions = /^\/user_management\/users\/([^/]+)\/sessions$/.exec(
      url.pathname,
    );
    if (
      url.pathname === "/user_management/sessions/revoke" &&
      request.method === "POST" &&
      request.headers.authorization === "Bearer sk_fixture"
    ) {
      const body = (await readJson(request)) as { session_id: string };
      const session = sessions.get(body.session_id);
      if (!session) {
        response.writeHead(404).end();
        return;
      }
      session.status = "revoked";
      response.writeHead(204).end();
      return;
    }
    if (userSessions && request.headers.authorization === "Bearer sk_fixture") {
      if (identity.unavailable) {
        response.statusCode = 503;
        json({ message: "private-provider-diagnostic" });
        return;
      }
      json({
        object: "list",
        data: [...sessions.values()].filter(
          (s) => s.user_id === userSessions[1],
        ),
        list_metadata: { before: null, after: null },
      });
      return;
    }

    if (url.pathname === "/result") {
      const marker =
        request.method === "POST" ? await readJson(request) : undefined;
      const body = await releases.result(
        url.searchParams.get("service"),
        url.searchParams.has("data"),
        marker,
      );
      response.writeHead(body ? 200 : 503).end(body);
      return;
    }
    if (/^\/apps\/\d+\/retire$/.test(url.pathname)) {
      node(request, response);
      return;
    }
    if (
      url.pathname.startsWith("/node/") ||
      url.pathname === "/releases/context"
    ) {
      if (request.method === "POST" && loseReply.delete(runtimeId)) {
        response.end = () => {
          response.destroy();
          return response;
        };
      }
      node(request, response);
      return;
    }
    if (fixtureChallenge(request, response)) return;
    if (
      url.pathname === "/deployments/publication" &&
      request.method === "POST" &&
      request.headers.authorization?.startsWith("NMT ")
    ) {
      await readJson(request);
      json({
        status: "success",
        statusCode: queue.publicationStatus,
        data: true,
      });
      return;
    }
    if (
      url.pathname === "/deployments/queue" &&
      request.method === "POST" &&
      request.headers.authorization?.startsWith("NMT ")
    ) {
      const input = (await readJson(request)) as { deploymentId: number };
      if (queue.mode !== "available") {
        response.statusCode = queue.mode === "offline" ? 503 : 409;
        json({ status: "error", statusCode: response.statusCode, data: null });
        return;
      }
      queue.deployments.add(input.deploymentId);
      json({ status: "success", statusCode: 200, data: true });
      return;
    }

    if (
      url.pathname === "/logs/stream/1/11" &&
      request.headers.authorization?.startsWith("NMT ")
    ) {
      subscriptions.add(response);
      response.once("close", () => subscriptions.delete(response));
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write('event: runtime\ndata: {"deploymentId":11}\n\n');
      response.write('data: "Listening on port 8080"\n\n');
      return;
    }

    if (
      request.headers.authorization?.startsWith("NMT ") &&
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
    get postgres() {
      return postgres;
    },
    async setupPostgres(
      dir: string,
      env: Record<string, string>,
      backups: boolean,
      archiveIntervalSeconds: number,
      upgrade: boolean,
    ) {
      const { postgresFixture } = await import("./postgres-fixture");
      postgres = await postgresFixture(
        workload,
        dir,
        env,
        backups,
        archiveIntervalSeconds,
        upgrade,
      );
      return postgres.close;
    },
    workload,
    spare,
    spareListener: createServer(peer),
    spareSigningKey: spareKeys.privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64"),
    releases,
    tunnel,
    runtime,
    queue,
    identity,
    sessions,
    apiKey,
    subscriptions,
    permissions,
    containers,
    volumes,
    loseReply,
  };
}
