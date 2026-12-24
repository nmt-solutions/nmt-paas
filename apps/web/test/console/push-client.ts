import type { APIRequestContext } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";

export function pushClient(
  request: APIRequestContext,
  app: { origin: string; webhookSecret: string },
) {
  return (
    commit: string,
    changes = {},
    delivery = randomUUID(),
    tamper = false,
  ) => {
    const data = JSON.stringify({
      installation: { id: 456 },
      repository: { id: 4567, full_name: "studio/storefront" },
      ref: "refs/heads/main",
      after: commit,
      deleted: false,
      ...changes,
    });
    const signature = createHmac("sha256", app.webhookSecret)
      .update(data)
      .digest("hex");
    return request.post(app.origin + "/api/github/push", {
      data: tamper ? data + " " : data,
      headers: {
        "content-type": "application/json",
        "x-github-event": "push",
        "x-github-delivery": delivery,
        "x-hub-signature-256": "sha256=" + signature,
      },
    });
  };
}
