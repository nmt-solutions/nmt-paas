import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { TestContext } from "node:test";
import { json } from "node:stream/consumers";
import type { ExecutionCommand } from "@repo/api-sdk/node-execution";
import {
  signingKey,
  fixtureChallenge,
} from "../../../tests/node-credentials.mjs";
import { testNode } from "../../../tests/preflight-fixture";
import evidence from "../src/config/hardware-evidence.json";
import { fixtureEvidence } from "../test/hardware-evidence";
import { db } from "./task-submission-fixture";

export async function machine(t: TestContext) {
  const node = Object.assign(testNode(), {
    output: undefined as string | undefined,
    beforeStartReply: undefined as (() => Promise<void>) | undefined,
    beforeStopReply: undefined as (() => Promise<void>) | undefined,
    loseAssignment: false,
    dropReply: undefined as "start" | "heartbeat" | undefined,
    loseStop: false,
    replayStop: false,
    lastStop: null as ReturnType<ReturnType<typeof testNode>["execute"]>,
    tickets: [] as {
      token: string;
      hook?: string;
      runId?: string;
      payload: unknown;
      checkpoint?: unknown;
      maxCheckpointBytes: number;
    }[],
  });
  const scope = {
    nodeId: crypto.randomUUID(),
    hostId: randomBytes(32).toString("hex"),
    ownerId: "operator",
    action: "enroll",
    challenge: crypto.randomUUID(),
  };
  const review = fixtureEvidence();
  review.profiles.push({
    ...review.profiles.find((item) => item.workload === "task-attempt")!,
    workload: "customer-hook-attempt",
  });
  for (const profile of review.profiles)
    profile.measurements.hostId = scope.hostId;
  Object.assign(evidence, review);
  await db.query(
    `INSERT INTO "WorkloadNodes"
    (id,"hostId","ownerId",name,"publicKey","bundleDigest",revision,action,challenge,"startedAt","finishedAt","enrolledAt",receipt)
    VALUES ($1,$2,$3,'Private',$4,repeat('3',64),1,'enroll',$5,now(),now(),now(),$6)`,
    [
      scope.nodeId,
      scope.hostId,
      scope.ownerId,
      node.publicKey,
      scope.challenge,
      node.sign(scope),
    ],
  );
  const server = createServer(async (req, res) => {
    if (fixtureChallenge(req, res)) return;
    if (req.url?.endsWith("/node/tasks")) {
      const { assignment } = (await json(req)) as { assignment?: string };
      if (assignment)
        node.tickets.push(
          JSON.parse(Buffer.from(assignment, "base64").toString("utf8")),
        );
      if (node.loseAssignment && assignment) return res.destroy();
      if (node.output !== undefined && !assignment) {
        res.writeHead(200).end(node.tickets[0]!.token + "\n" + node.output);
        return;
      }
      res.writeHead(204).end();
      return;
    }
    const command = (await json(req)) as ExecutionCommand;
    if (node.replayStop && command.action === "stop") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(node.lastStop));
      return;
    }
    const response = node.execute(command);
    if (node.dropReply === command.action) return res.destroy();
    if (command.action === "stop") node.lastStop = response;
    if (node.loseStop && command.action === "stop") return res.destroy();
    const guest = node.vms.get(command.executionId);
    const receipt = guest
      ? node.attest(command, {
          state: "running",
          runningMs: node.runningMs(command),
          stage: "ready",
          image: command.release?.image,
          bootId: guest.bootId,
          credentialId: guest.credentialId,
        })
      : response;
    if (command.action === "start") await node.beforeStartReply?.();
    if (command.action === "stop") await node.beforeStopReply?.();
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(receipt));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: "http://127.0.0.1:" + address.port + "/api/v1",
  });
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await db.query(
      'UPDATE "WorkloadNodes" SET "revokedAt"=now() WHERE id=$1 AND "revokedAt" IS NULL',
      [scope.nodeId],
    );
  });
  return Object.assign(node, { hostId: scope.hostId });
}
