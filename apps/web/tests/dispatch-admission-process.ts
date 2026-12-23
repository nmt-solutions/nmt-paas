import { admitDeployment } from "@repo/database/access-layer/deployment-dispatch.dal";

// The test kills this process at the real commit boundary, before any HTTP
// request or startup hook. A different Node process owns recovery.
const [, , appId, submissionId] = process.argv;
if (!appId || !submissionId) throw new Error("Missing fixture identity");
const userId = "commit-owner";
await admitDeployment(
  {
    appId: Number(appId),
    repoId: 12345,
    commit: "b".repeat(40),
    branch: "main",
    env: "production",
    userId,
    createdBy: userId,
  },
  { userId, submissionId, requestHash: "saved-request" },
);
process.send?.("committed");
setInterval(() => {}, 60_000);
