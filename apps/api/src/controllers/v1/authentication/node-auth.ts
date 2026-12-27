import {
  createPublicKey,
  verify,
  randomUUID,
  sign,
  type KeyObject,
} from "node:crypto";
import { raw, type RequestHandler } from "express";

export function nodeAuth(
  verificationKey: string,
  broker?: { identity: KeyObject; ready: boolean },
) {
  const key = createPublicKey({
    key: Buffer.from(verificationKey, "base64"),
    format: "der",
    type: "spki",
  });
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("Invalid node verification key");
  }
  if (
    broker &&
    (broker.identity.type !== "private" ||
      broker.identity.asymmetricKeyType !== "ed25519" ||
      key.equals(createPublicKey(broker.identity)))
  ) {
    throw new Error("Invalid source broker identity");
  }

  // A grant is usable on one listener, once. No wall clock agreement
  // between the console and the remote machine is necessary.
  const challenges = new Map<string, number>();

  function accept(header: string, method: string, path: string, body: Buffer) {
    const match = /^NMT ([a-f0-9-]{36})\.([A-Za-z0-9_-]{86})$/.exec(header);
    if (!match || path.includes("?")) return false;
    const id = match[1]!;
    const expires = challenges.get(id);
    if (!expires || expires <= performance.now()) return false;
    const prefix = Buffer.from(`nmt-v1\n${id}\n${method}\n${path}\n`);
    if (
      !verify(
        null,
        Buffer.concat([prefix, body]),
        key,
        Buffer.from(match[2]!, "base64url"),
      )
    )
      return false;
    return challenges.delete(id);
  }

  const authenticate: RequestHandler = (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method === "HEAD") {
      const now = performance.now();
      for (const [id, expires] of challenges) {
        if (expires > now) break;
        challenges.delete(id);
      }
      if (challenges.size >= 8192) {
        res.sendStatus(503);
        return;
      }
      const id = randomUUID();
      if (broker) {
        const nonce = req.get("NMT-Nonce");
        if (
          !nonce ||
          !/^[a-f0-9]{64}$/.test(nonce) ||
          req.originalUrl !== "/releases/context"
        ) {
          res.status(400).end();
          return;
        }
        // A reachable standby must never appear able to accept a build.
        const state = broker.ready ? "ready" : "waiting";
        const proof = ["nmt-source-v1", nonce, id, req.originalUrl, state].join(
          "\n",
        );
        res.set("NMT-Source-State", state);
        res.set(
          "NMT-Peer",
          sign(null, Buffer.from(proof), broker.identity).toString("base64url"),
        );
      }
      challenges.set(id, now + 15_000);
      res.set("NMT-Challenge", id).status(204).end();
      return;
    }
    const body = req.body ?? Buffer.alloc(0);
    if (
      !Buffer.isBuffer(body) ||
      !accept(
        req.headers.authorization ?? "",
        req.method,
        req.originalUrl,
        body,
      )
    ) {
      res.status(401).json({
        status: "error",
        statusCode: 401,
        message: "Unauthorized",
        data: null,
        errors: "Unauthorized",
      });
      return;
    }
    try {
      req.body = body.length ? JSON.parse(body.toString("utf8")) : undefined;
    } catch {
      res.status(400).json({
        status: "error",
        statusCode: 400,
        message: "Validation Errors",
        data: null,
        errors: {
          formErrors: ["Invalid input: expected object, received invalid"],
          fieldErrors: {},
        },
      });
      return;
    }
    next();
  };

  return [
    raw({ type: () => true, inflate: false, limit: "100kb" }),
    authenticate,
  ];
}
