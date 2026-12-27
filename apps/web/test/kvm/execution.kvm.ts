import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { requestPreflight } from "@repo/api-sdk/node-preflight";
import { expect } from "@playwright/test";
import { openConsole, test } from "../console/fixture";

// Explicit isolated runner suite. Never discovered by the fixture console run.
test.use({
  integrations: "kvm",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(180000);

const pin = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const Runner = Schema.fromJsonString(
  Schema.Struct({
    purpose: Schema.Literal("disposable-two-guest-check"),
    nodeId: Schema.String.check(Schema.isUUID()),
    ownerId: Schema.NonEmptyString,
    hostId: pin,
    publicKey: pin,
    bundleDigest: pin,
  }),
);

test("two real bounded checks keep distinct guests and release only their own resources", async ({
  page,
  consoleApp: { db, host, origin },
}, info) => {
  const runner = Schema.decodeUnknownSync(Runner)(
    await readFile("/etc/nmt/check-runner.json", "utf8"),
    { onExcessProperty: "error" },
  );
  const scope = {
    nodeId: runner.nodeId,
    ownerId: runner.ownerId,
    hostId: runner.hostId,
    action: "enroll" as const,
    challenge: randomUUID(),
  };
  const started = new Date();
  const receipt = await Effect.runPromise(
    requestPreflight(scope, runner.publicKey),
  );
  if (!receipt) throw new Error("Private preflight unavailable");
  await db.query(
    `INSERT INTO "WorkloadNodes"
  (id, "hostId", "ownerId", name, "publicKey", "bundleDigest", revision, action,challenge, "startedAt", "finishedAt", "enrolledAt", receipt)
  VALUES ($1,$2,$3,'Disposable runner',$4,$5,1,'enroll',$6,$7,now(),now(),$8)`,
    [
      scope.nodeId,
      scope.hostId,
      scope.ownerId,
      runner.publicKey,
      runner.bundleDigest,
      scope.challenge,
      started,
      JSON.stringify(receipt),
    ],
  );
  host.identity.id = "user_isolated_check";
  await db.exec(`INSERT INTO "Projects" (id,name,"userId","createdBy")
    VALUES (501,'First','user_isolated_check','user_isolated_check'),(502,'Second','user_isolated_check','user_isolated_check');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'One','frontend','user_isolated_check'),(502,'Two','frontend','user_isolated_check');`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const action = (name: string) =>
    dialog.getByRole("button", { name, exact: true }).click({ timeout: 15000 });
  const open = (name: string) =>
    page
      .getByRole("button", { name: "Hardware for " + name })
      .click({ timeout: 15000 });
  const state = dialog.getByRole("status");
  const active = new Set<string>();
  const seen = new Set<string>();
  try {
    for (const name of ["One", "Two"]) {
      await open(name);
      await dialog.getByLabel("CPU and memory").selectOption("free-256");
      await action("Save hardware");
      await open(name);
      await action("Request start");
      await expect(state).toContainText("Hardware reserved");
      active.add(name);
      await action("Start VM check");
      await expect(state).toContainText("VM running", { timeout: 20000 });
      await page.reload();
      await open(name);
      await dialog.getByText("Execution details").click();
      const ids = await dialog.locator("dd.font-mono").allTextContents();
      expect(ids).toHaveLength(3);
      for (const id of ids) {
        expect(seen.has(id)).toBe(false);
        seen.add(id);
      }
      await info.attach(name, {
        body: JSON.stringify({
          execution: ids[0],
          boot: ids[1],
          volume: ids[2],
        }),
        contentType: "application/json",
      });
      await action("Close dialog");
    }
    for (const name of ["One", "Two"]) {
      await open(name);
      await action("Inspect");
      await expect(dialog.getByRole("button", { name: "Inspect" })).toBeEnabled(
        { timeout: 20000 },
      );
      await expect(state).toContainText("VM running");
      await action("Stop VM");
      await expect(state).toContainText("VM stopped", { timeout: 20000 });
      active.delete(name);
      await action("Close dialog");
    }
  } finally {
    for (const name of active) {
      try {
        await page.reload();
        await open(name);
        await action("Stop VM");
        await expect(state).toContainText("VM stopped", { timeout: 20000 });
      } catch {
        await info.attach("Cleanup unconfirmed for " + name, {
          body: "Retain the runner for reconciliation.",
        });
      }
    }
  }
});
