import { expect } from "@playwright/test";
import { openConsole, signIn, test, verifyAdmin } from "./fixture";

test.use({ integrations: "import" });

test("a contradictory publication reply leaves the started deployment and failed image available for retry", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  test.setTimeout(120_000);
  await db.exec(`INSERT INTO "DeploymentPublications" ("deploymentId", "imageId", "imageName", status)
    VALUES (11, 'saved-image', 'catalog', 'failed')`);
  try {
    host.queue.publicationStatus = 503;
    await signIn(page, origin);
    const panel = page.getByRole("region", {
      name: "Image publication for deployment 11",
    });
    const retry = panel.getByRole("button", { name: "Retry publication" });
    await retry.click({ timeout: 30_000 });
    await expect(panel.getByRole("alert")).toContainText("not acknowledged");
    await page.reload();
    await expect(panel).toContainText("Publication failed");
    await expect(
      page.getByText("Container started", { exact: true }).first(),
    ).toBeVisible();
    host.queue.publicationStatus = 201;
    await retry.click();
    await expect(panel).toContainText("Publication recovery queued");
    await expect(panel).toContainText("Publication failed");
  } finally {
    host.queue.publicationStatus = 201;
    await db.exec(
      'DELETE FROM "DeploymentPublications" WHERE "deploymentId" = 11',
    );
  }
});

test("only verified administrators can request publication recovery for another owner", async ({
  page,
  consoleApp: { origin, host },
}) => {
  test.setTimeout(120_000);
  host.permissions.add("admin");
  try {
    await openConsole(page, origin);
    const retry = (deploymentId: number) =>
      page.request.post(`${origin}/api/trpc/deployment.retryPublication`, {
        headers: { Origin: origin },
        data: { json: { deploymentId } },
      });
    // Neither deployment has a publication. Only an authorized caller may
    // reach that precondition check.
    expect((await retry(21)).status()).toBe(428);
    expect((await retry(11)).status()).toBe(412);
    await verifyAdmin(page, origin);
    expect((await retry(21)).status()).toBe(412);
    // A verified administrator can act for another owner only when the
    // deployment, app and project agree on who that owner is.
    expect((await retry(12)).status()).toBe(404);
  } finally {
    host.permissions.clear();
  }
});
