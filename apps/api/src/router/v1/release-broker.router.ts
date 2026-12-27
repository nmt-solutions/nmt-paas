import { createServer } from "node:http";
import type { KeyObject } from "node:crypto";
import express, { Router } from "express";
import * as Effect from "effect/Effect";
import * as Data from "effect/Data";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import { hostRequests, runHostRequest } from "../../models/host-request.js";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { BuildContext } from "@repo/api-sdk/node-execution";
import { nodeAuth } from "../../controllers/v1/authentication/node-auth.js";

type Prepare = (
  request: typeof BuildContext.Type,
  signal: AbortSignal,
) => Promise<{ signature: string } | null>;
class BrokerUnavailable extends Data.TaggedError("BrokerUnavailable") {}
const signature = Schema.is(
  Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{86}$/)),
);
const decode = Schema.decodeUnknownOption(BuildContext, {
  onExcessProperty: "error",
});

// Mount only on the private management listener, with a dedicated request
// verifier. Never install this handler on the workload node or customer API.
export function releaseBrokerRouter(
  verificationKey: string,
  prepare: Prepare | null,
  identity?: KeyObject,
) {
  const router = Router({ strict: true, caseSensitive: true });
  const authenticate = nodeAuth(
    verificationKey,
    identity && { identity, ready: prepare !== null },
  );
  const path = "/releases/context";
  router.head(path, ...authenticate);
  router.post(path, ...authenticate, async (req, res) => {
    if (!prepare) {
      res.status(503).end();
      return;
    }
    const input = decode(req.body);
    if (Option.isNone(input)) {
      res.status(400).end();
      return;
    }
    const result = await runHostRequest(
      res,
      joinedRequest({
        try: (signal) => prepare(input.value, signal),
        catch: () => new BrokerUnavailable(),
      }).pipe(Effect.timeout("12 seconds"), Effect.result),
    );
    if (!result) return;
    if (result._tag === "Failure") {
      res.status(503).end();
      return;
    }
    const proof = result.success;
    if (!proof || !signature(proof.signature)) {
      res.status(403).end();
      return;
    }
    res.json({ signature: proof.signature });
  });
  return router;
}

// This listener has its own challenge store and no workload or console routes.
// Drain all in-flight staging operations before releasing their context scope.
export function releaseBrokerServer(
  verificationKey: string,
  prepare: Prepare | null,
  identity?: KeyObject,
) {
  const requests = hostRequests();
  const app = express();
  app.disable("x-powered-by");
  app.use(requests.register);
  app.use(releaseBrokerRouter(verificationKey, prepare, identity));
  app.use((_request, response) => {
    response.status(404).end();
  });
  const deny: express.ErrorRequestHandler = (
    _error,
    _request,
    response,
    next,
  ) => {
    if (response.headersSent) {
      next(new Error("Private request failed"));
      return;
    }
    response.status(400).end();
  };
  app.use(deny);
  const server = createServer(
    { headersTimeout: 5000, requestTimeout: 15000 },
    app,
  );
  return { server, drain: requests.drain };
}
