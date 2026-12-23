import { Router } from "express";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { BuildContext } from "@repo/api-sdk/node-execution";
import { nodeAuth } from "../../controllers/v1/authentication/node-auth.js";

type Prepare = (
  request: typeof BuildContext.Type,
) => Promise<{ signature: string } | null>;
const decode = Schema.decodeUnknownOption(BuildContext, {
  onExcessProperty: "error",
});

// Mount only on the private management listener, with a dedicated request
// verifier. Never install this handler on the workload node or customer API.
export function releaseBrokerRouter(verificationKey: string, prepare: Prepare) {
  const router = Router({ strict: true, caseSensitive: true });
  const authenticate = nodeAuth(verificationKey);
  const path = "/releases/context";
  router.head(path, ...authenticate);
  router.post(path, ...authenticate, async (req, res) => {
    const input = decode(req.body);
    if (Option.isNone(input)) {
      res.status(400).end();
      return;
    }
    try {
      const proof = await prepare(input.value);
      if (!proof || !/^[a-zA-Z0-9_-]{86}$/.test(proof.signature)) {
        res.status(403).end();
        return;
      }
      res.json({ signature: proof.signature });
    } catch {
      res.status(503).end();
    }
  });
  return router;
}
