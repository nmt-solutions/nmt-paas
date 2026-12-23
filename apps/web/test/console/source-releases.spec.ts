import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({ integrations: "release" });
test.setTimeout(120_000);

test("an owner builds a selected production commit and serves only its published image", async ({
  page,
  consoleApp: { db, host, origin },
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
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Store").click({ timeout: 7000 });
  await expect(dialog).toContainText("a".repeat(40));
  await button("Build and run").click();
  await expect(dialog.getByRole("status")).toHaveText("Building", {
    timeout: 15000,
  });
  const [builder] = host.workload.vms.values();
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
  expect(service!.release).toHaveProperty("port", 3000);
  expect(service!.release!.image).toBe(host.releases.digest);
  await expect(dialog).toContainText(host.releases.digest);
  const result = await page.request.get(host.releases.url);
  expect(await result.text()).toBe("Store at aaaaaaaa");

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
  await button("Build only").click();
  await expect(dialog.getByRole("status")).toHaveText("Build failed", {
    timeout: 15000,
  });
  await page.reload();
  await button("Release Store").click();
  await expect(dialog.getByRole("status")).toHaveText("Build failed");
  await expect(dialog).toContainText("Serving aaaaaaaa");
  await dialog.getByText("Build log").click();
  await expect(dialog).toContainText("Build failed");
  await expect(dialog.locator("pre")).toContainText("Build failed");
  await expect(dialog).toContainText("Build VM removed");
  await expect(dialog).toContainText(service!.release!.image!);
  expect(await (await page.request.get(host.releases.url)).text()).toBe(
    "Store at aaaaaaaa",
  );
  expect(Array.from(host.workload.vms.keys())).toEqual([service!.executionId]);
  await button("Stop service").click();
  await expect(dialog).toContainText("Service stopped");
  expect((await page.request.get(host.releases.url)).status()).toBe(503);

  // Losing the start response must not allow a retry to create a new guest.
  host.releases.failBuild = false;
  host.workload.failure = "lost-start";
  await button("Build and run").click();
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
  const input = {
    projectId: 501,
    serviceId: uncertain!.serviceId,
    requestId: uncertain!.requestId,
    selection: uncertain!.release!.sourceDigest,
  };
  const request = (data: object) =>
    page.request.post(origin + "/api/trpc/project.requestRelease", {
      headers: { Origin: origin },
      data: { json: data },
    });
  const replay = await Promise.all([request(input), request(input)]);
  expect(replay.map((reply) => reply.status())).toEqual([200, 200]);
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

  // The service was saved while the installation could still read this
  // repository. The release must check access independently.
  await db.exec(
    `UPDATE "GithubAppInstallations" SET "installationId"=458 WHERE "userId"='user_capacity'`,
  );
  await button("Build and run").click();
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
});
