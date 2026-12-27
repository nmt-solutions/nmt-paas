import assert from "node:assert/strict";
import process from "node:process";
import { database } from "@repo/database";
import { adminRouter } from "../../src/trpc/routers/admin.trpc.ts";

// A new process has neither the first request nor its in-memory state.
try {
  const admin = adminRouter.createCaller({
    userInfo: { user: { id: "node-owner" }, permissions: ["admin"] },
    verified: true,
  });
  const [node] = await admin.nodes();
  assert.equal(node.id, process.argv[2]);
  assert.equal(node.capacity?.cpuMillicores, 6400);
  for (const revision of [0, node.revision]) {
    await assert.rejects(
      admin.manageNode({
        id: node.id,
        revision,
        action: "enroll",
      }),
      { code: "PRECONDITION_FAILED" },
    );
  }
} finally {
  await database.$client.end();
}
process.exit(0);
