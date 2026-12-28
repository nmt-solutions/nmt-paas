import { expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "release",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(120_000);

test("an owner builds a selected production commit and serves only its published image", async ({
  page,
  consoleApp: { db, host, origin, custody },
}) => {
  await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Hardware for Store").click();
  await button("Save hardware").click();
  await button("Secrets for Store").click();
  const privateInputs: string[] = [];
  for (const [name, consumer] of [
    ["INSTALL_TOKEN", "build"],
    ["SERVER_KEY", "runtime"],
  ] as const) {
    await dialog.getByLabel("Secret name").fill(name);
    await dialog.getByLabel("Used by").selectOption(consumer);
    privateInputs.push(
      await dialog
        .getByLabel("Secret value")
        .evaluate((field: HTMLInputElement) => {
          field.value = crypto.randomUUID();
          return field.value;
        }),
    );
    await button("Save secret").click();
    await expect(button("Check " + name)).toBeVisible();
  }
  await button("Close dialog").click();
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Deployments paused")).toHaveCount(0);
  await button("Release Store").click({ timeout: 7000 });
  await expect(dialog).toContainText("a".repeat(40));
  await expect(dialog.getByText("Deployments paused")).toHaveCount(0);
  await expect(dialog.getByText(/Pending platform checks/)).toHaveCount(0);
  host.releases.verifyRuntime = createHash("sha256")
    .update(privateInputs[1]!)
    .digest("hex");
  await button("Build and run").click();
  await expect
    .poll(() => host.releases.alteredDenied, { timeout: 15000 })
    .toBe(true);
  expect(host.releases.replayed).toBe(true);
  expect(host.releases.sentManifest).toBe(true);
  await expect(dialog.getByRole("status")).toHaveText("Building", {
    timeout: 15000,
  });
  const [builder] = host.workload.vms.values();
  expect(host.releases.mounted).toEqual(["INSTALL_TOKEN", "NMT_CANARY"]);
  expect(host.releases.removed).toBe(true);
  expect(
    host.releases.inputMatches(
      createHash("sha256").update(privateInputs[0]!).digest("hex"),
    ),
  ).toBe(true);
  expect(
    privateInputs.some((value) => JSON.stringify(builder).includes(value)),
  ).toBe(false);
  expect(builder).toMatchObject({
    workload: "build",
    storageBytes: 2000000000,
    cpuMillicores: 1000,
    release: {
      commit: "a".repeat(40),
      repoId: 4567,
      archiveLimit: 1000000000,
      unpackedLimit: 2000000000,
    },
  });
  expect(builder!.expiresAt - builder!.issuedAt).toBe(600000);
  expect(builder!.release).not.toHaveProperty("port");
  await page.reload();
  await button("Release Store").click();
  await dialog.getByText("Build log").click();
  await expect(dialog).toContainText("Rootless BuildKit");
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 25000,
  });
  const [service] = host.workload.vms.values();
  expect(host.workload.vms.size).toBe(1);
  expect(service!.executionId).not.toBe(builder!.executionId);
  expect(service!.workload).toBe("frontend");
  expect(host.releases.runtimeVerified).toBe(true);
  expect(
    privateInputs.some((value) => JSON.stringify(service).includes(value)),
  ).toBe(false);
  expect(service!.release).toHaveProperty("port", 3000);
  expect(service!.release!.image).toBe(host.releases.digest);
  await expect(dialog).toContainText(host.releases.digest);
  await dialog.getByText("Provenance").click();
  await expect(dialog).toContainText("Release " + builder!.requestId);
  await expect(dialog).toContainText("Applied without warnings");
  await expect(dialog).toContainText("studio/storefront · main");
  await expect(dialog).toContainText("Dependencies, image and cache checked");
  await expect(dialog).toContainText("Source archive");
  await dialog.getByText("Provenance").click();
  const result = await page.request.get(host.releases.url);
  expect(await result.text()).toBe("Store at aaaaaaaa");

  // A long-running service retains its log independently of the build
  // that supplied its image. Only that finished execution has aged out.
  await db.exec(`
    UPDATE "ResourceStarts" SET "createdAt"=now()-interval '8 days'
      WHERE workload='frontend' AND "ownerId"='user_capacity';
    UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{confirmedAt}',
      to_jsonb((extract(epoch from now()-interval '8 days')*1000)::bigint))
      WHERE workload='build' AND "ownerId"='user_capacity' AND state='released'
  `);
  await page.reload();
  await button("Release Store").click();
  await expect(dialog.getByText("Service log", { exact: true })).toBeVisible();
  await expect(dialog).toContainText("Build log expired.");
  await expect(dialog).not.toContainText("Rootless BuildKit");

  await button("Close dialog").click();
  await button("Source for Store").click();
  await dialog.getByLabel("Use default branch").uncheck();
  await dialog.getByLabel("Deployed branch").fill("release/api");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await page.setViewportSize({ width: 375, height: 812 });
  await button("Release Store").click();
  await expect(dialog).toContainText("b".repeat(40));
  host.releases.failBuild = true;
  await expect(dialog).toContainText("The running version stays in place.", {
    timeout: 3000,
  });
  await expect(dialog).toContainText("The last published commit was aaaaaaaa.");
  const acknowledge = dialog.getByRole("checkbox", {
    name: "I reviewed this change",
  });
  const applyChange = async (action: string) => {
    await expect(button(action)).toBeDisabled();
    await acknowledge.check();
    await button(action).click();
  };
  await applyChange("Build only");
  await expect(dialog.getByRole("status")).toHaveText("Build failed", {
    timeout: 15000,
  });
  await page.reload();
  await button("Release Store").click();
  await expect(dialog.getByRole("status")).toHaveText("Build failed");
  await expect(dialog).toContainText("Serving aaaaaaaa");
  await dialog.getByText("Provenance").click();
  await expect(dialog).toContainText("Change acknowledged");
  await dialog.getByText("Provenance").click();
  await dialog.getByText("Build log").click();
  await expect(dialog).toContainText("Build failed");
  await expect(dialog.locator("pre")).toContainText("Build failed");
  await expect(dialog).toContainText("Build VM removed");
  await expect(dialog).toContainText(service!.release!.image!);
  expect(await (await page.request.get(host.releases.url)).text()).toBe(
    "Store at aaaaaaaa",
  );
  expect(Array.from(host.workload.vms.keys())).toEqual([service!.executionId]);
  host.releases.failBuild = false;
  host.releases.failPublication = true;
  await applyChange("Build only");
  await expect(dialog.getByRole("status")).toHaveText("Publication failed", {
    timeout: 20000,
  });
  await page.reload();
  await button("Release Store").click();
  await expect(dialog.getByRole("status")).toHaveText("Publication failed");
  await expect(
    dialog.getByText(/Could not confirm the published digest/),
  ).toBeVisible();
  await dialog.getByText("Provenance").click();
  await expect(dialog).toContainText("studio/storefront · release/api");
  await expect(dialog).toContainText("Could not confirm the published digest");
  expect(host.releases.isolated).toBe(true);
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  expect(await (await page.request.get(host.releases.url)).text()).toBe(
    "Store at aaaaaaaa",
  );
  host.releases.failPublication = false;
  host.releases.retainInput = true;
  await applyChange("Build only");
  await expect(dialog).toContainText(
    "Private data found in the image or cache",
    { timeout: 15000 },
  );
  await expect(dialog.getByRole("status")).toHaveText("Publication failed");
  expect(host.releases.removed).toBe(true);
  const html = await page.content();
  expect(privateInputs.some((value) => html.includes(value))).toBe(false);
  expect(await (await page.request.get(host.releases.url)).text()).toBe(
    "Store at aaaaaaaa",
  );
  host.releases.retainInput = false;
  host.releases.scanFailure = "dependencies";
  await applyChange("Build only");
  await expect(dialog).toContainText("Couldn’t verify dependencies", {
    timeout: 15000,
  });
  await expect(dialog.getByRole("status")).toHaveText("Build failed");
  host.releases.scanFailure = "image";
  await applyChange("Build only");
  await expect(dialog).toContainText("Image scan failed", { timeout: 15000 });
  await expect(dialog.getByRole("status")).toHaveText("Publication failed");
  host.releases.scanFailure = null;
  expect(Array.from(host.workload.vms.keys())).toEqual([service!.executionId]);
  await button("Stop service").click();
  await expect(dialog).toContainText("Service stopped");
  expect((await page.request.get(host.releases.url)).status()).toBe(503);

  // Losing the start response must not allow a retry to create a new guest.
  host.releases.failBuild = false;
  host.workload.failure = "lost-start";
  const submission = page.waitForRequest((request) =>
    request.url().includes("project.requestRelease"),
  );
  await applyChange("Build and run");
  await expect(dialog.getByRole("status")).toHaveText("Recovery required", {
    timeout: 15000,
  });
  const [uncertain] = host.workload.vms.values();
  expect(uncertain!.release!.commit).toBe("b".repeat(40));
  await page.reload();
  await button("Release Store").click();
  await expect(dialog.getByRole("status")).toHaveText("Recovery required");
  await expect(button("Build and run")).toHaveCount(0);
  await expect(button("Check service")).toHaveCount(0);
  const input = (await submission).postDataJSON()["0"].json;
  expect(input).toMatchObject({
    projectId: 501,
    serviceId: uncertain!.serviceId,
    requestId: uncertain!.requestId,
    selection: uncertain!.release!.sourceDigest,
    decision: "acknowledge",
  });
  const request = (data: object) =>
    page.request.post(origin + "/api/trpc/project.requestRelease", {
      headers: { Origin: origin },
      data: { json: data },
    });
  const replay = await Promise.all([request(input), request(input)]);
  expect(replay.map((reply) => reply.status())).toEqual([200, 200]);
  expect((await request({ ...input, decision: "apply" })).status()).toBe(404);
  expect((await request({ ...input, buildOnly: true })).status()).toBe(404);
  expect((await request({ ...input, projectId: 2 })).status()).toBe(404);
  expect(
    (await request({ ...input, requestId: crypto.randomUUID() })).status(),
  ).toBe(409);
  expect(
    (await request({ ...input, image: service!.release!.image })).status(),
  ).toBe(400);
  expect(Array.from(host.workload.vms.keys())).toEqual([
    uncertain!.executionId,
  ]);
  await button("Check build").click({ timeout: 5000 });
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 15000,
  });
  expect(await (await page.request.get(host.releases.url)).text()).toBe(
    "Store at bbbbbbbb",
  );
  await button("Stop service").click();
  await expect(dialog).toContainText("Service stopped");
  expect(host.workload.vms.size).toBe(0);

  // Revoke in independent custody after the registry starts processing blobs.
  // The application snapshot still advertises the selected version.
  let revokedDuringUpload = false;
  host.releases.afterBlobCheck = async () => {
    await custody!.exec(
      `UPDATE "SecretAuthority" SET "revokedAt"=now(),ciphertext=NULL WHERE consumer='build'`,
    );
    revokedDuringUpload = true;
  };
  await button("Build and run").click();
  await expect.poll(() => revokedDuringUpload, { timeout: 15000 }).toBe(true);
  await expect(dialog.getByText(/Build access changed/)).toBeVisible({
    timeout: 15000,
  });
  await expect(dialog.getByRole("status")).toHaveText("Build failed");
  expect(host.releases.sentManifest).toBe(false);
  expect(host.releases.removed).toBe(true);
  expect(host.workload.vms.size).toBe(0);
  expect((await page.request.get(host.releases.url)).status()).toBe(503);

  // The service was saved while the installation could still read this
  // repository. The release must check access independently.
  await db.exec(
    `UPDATE "GithubAppInstallations" SET "installationId"=458 WHERE "userId"='user_capacity'`,
  );
  // Fetch the current selection so this reaches the independent broker check.
  await page.reload();
  await button("Release Store").click();
  await button("Build and run").click();
  await expect(
    dialog
      .getByText(/Source access could not be verified/)
      .filter({ visible: true }),
  ).toBeVisible({ timeout: 15000 });
  await expect(dialog.getByRole("status")).toHaveText("Build failed", {
    timeout: 15000,
  });
  await dialog.getByText("Build log").click();
  await expect(dialog.locator("pre")).toContainText(
    "Source access could not be verified",
  );
  expect(host.workload.vms.size).toBe(0);
  await db.exec(`UPDATE "Projects" SET "userId"='user_other' WHERE id=501`);
  await expect(dialog).toContainText("Release status unavailable");
  await expect(dialog.getByText("Build log")).toHaveCount(0);
  await expect(dialog.getByText("Provenance")).toHaveCount(0);
});
