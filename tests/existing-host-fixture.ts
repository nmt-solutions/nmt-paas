import { generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { testNode } from "./preflight-fixture";

export async function existingHostFixture(hostId = "1".repeat(64)) {
  const node = testNode();
  const rogue = testNode();
  const management = generateKeyPairSync("ed25519");
  const provisioner = generateKeyPairSync("ed25519");
  const challenges = new Map<string, number>();
  const approval = {
    nodeId: randomUUID(),
    hostId,
    ownerId: "user_operator",
    poolId: randomUUID(),
    bundleDigest: node.evidence.bundleDigest,
    template: "existing-linux-v1" as const,
  };
  const server = createServer(async (req, res) => {
    if (req.method === "HEAD") {
      const id = randomUUID();
      challenges.set(id, Date.now() + 15_000);
      (host.misdirected ? rogue : node).authenticate(req, res, id);
      res.writeHead(204, { "NMT-Challenge": id }).end();
      return;
    }

    const bootstrap = req.url === "/api/v1/node/bootstrap";
    const key = bootstrap ? provisioner : management;
    const body = await text(req);
    const [nonce, signature] =
      req.headers.authorization?.slice(4).split(".") ?? [];
    const expires = nonce && challenges.get(nonce);
    if (nonce) challenges.delete(nonce);
    const message = ["nmt-v1", nonce, "POST", req.url, body].join("\n");
    if (
      !expires ||
      Date.now() >= expires ||
      !signature ||
      !verify(
        null,
        Buffer.from(message),
        key.publicKey,
        Buffer.from(signature, "base64url"),
      )
    ) {
      res.writeHead(401).end();
      return;
    }

    const scope = JSON.parse(body);
    if (
      req.url === "/api/v1/node/executions" &&
      host.operation &&
      !host.cleaned &&
      scope.operatorId === approval.ownerId &&
      scope.nodeId === approval.nodeId &&
      scope.hostId === hostId &&
      !scope.postgres &&
      !scope.release
    ) {
      const reply = node.execute(scope);
      if (node.failure === "lost-stop" && scope.action === "stop") {
        node.failure = null;
        res.destroy();
        return;
      }
      res.end(JSON.stringify(reply));
      return;
    }
    if (
      scope.nodeId !== approval.nodeId ||
      scope.hostId !== approval.hostId ||
      scope.ownerId !== approval.ownerId
    ) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    if (!bootstrap) {
      if (
        req.url !== "/api/v1/node/preflight" ||
        !host.operation ||
        host.cleaned
      ) {
        res.writeHead(403).end();
        return;
      }
      res.end(JSON.stringify(node.sign(scope)));
      return;
    }
    if (
      scope.poolId !== approval.poolId ||
      scope.bundleDigest !== approval.bundleDigest ||
      scope.template !== approval.template ||
      (host.operation && host.operation !== scope.operationId)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (scope.action === "prepare" && !host.cleaned) {
      if (host.operation) host.duplicate = true;
      host.operation = scope.operationId;
      await host.pause;
      if (host.losePrepare) {
        res.destroy();
        return;
      }
    }
    if (scope.action === "cleanup") {
      host.operation = scope.operationId;
      host.cleaned = true;
      if (host.loseCleanup) {
        res.destroy();
        return;
      }
    }
    const state = host.cleaned
      ? "cleaned"
      : host.operation
        ? "prepared"
        : "absent";
    if (host.staleReply) scope.challenge = randomUUID();
    res.end(JSON.stringify(node.bootstrap(scope, state)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture address");
  const host = {
    node,
    approval,
    misdirected: false,
    staleReply: false,
    duplicate: false,
    cleaned: false,
    losePrepare: false,
    loseCleanup: false,
    pause: undefined as Promise<void> | undefined,
    operation: undefined as string | undefined,
    route: {
      baseUrl: "http://127.0.0.1:" + address.port + "/api/v1",
      publicKey: node.publicKey,
      signingKey: management.privateKey
        .export({ format: "der", type: "pkcs8" })
        .toString("base64"),
      provisionerKey: provisioner.privateKey
        .export({ format: "der", type: "pkcs8" })
        .toString("base64"),
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
  return host;
}
