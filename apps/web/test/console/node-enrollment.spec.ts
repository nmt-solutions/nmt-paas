import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.setTimeout(120_000);
test.use({ trace: "off", video: "off", screenshot: "off" });

test.afterEach(({ consoleApp: { host } }) => {
  host.permissions.clear();
  host.tunnel.misdirected = false;
  host.workload.evidence.kvm = true;
});

test("Admin enrolls only the operator's approved host and reloads verified capacity", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  await db.exec(`
    INSERT INTO "WorkloadNodes" ("ownerId", name, "hostId", "publicKey", "bundleDigest")
    VALUES ('user_owner', 'North', repeat('1',64), '${host.workload.publicKey}', repeat('3',64)),
           ('user_other', 'South', repeat('4',64), repeat('5',64), repeat('6',64))
  `);
  host.permissions.add("admin");
  await openConsole(page, origin);
  await page.getByRole("link", { name: "Admin" }).click();
  const nodes = page.getByRole("region", { name: "Workload nodes" });
  await expect(nodes).toContainText("North");
  await expect(nodes).not.toContainText("South");
  await expect(nodes).toContainText("Not enrolled");
  host.tunnel.misdirected = true;
  await nodes.getByRole("button", { name: "Enroll" }).click();
  await page.getByLabel("Authenticator code").fill("235711");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(nodes).toContainText("Enrollment unconfirmed");
  await page.reload();
  await expect(nodes).toContainText("Enrollment unconfirmed");
  await expect(nodes).not.toContainText("vCPU");
  host.tunnel.misdirected = false;
  await nodes.getByRole("button", { name: "Enroll" }).click();
  await expect(nodes).toContainText("Preflight passed");
  await page.reload();
  await expect(nodes).toContainText("6.4 vCPU");
  await expect(nodes).toContainText("16 GB memory");
  await expect(nodes).toContainText("65 GB storage");
  await expect(nodes).not.toContainText(host.workload.publicKey);

  // A stalled status request must not leave old capacity on screen forever.
  let resume!: () => void;
  const stalled = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route(
    // Incident polling may share a tRPC batch with the node inventory.
    (url) =>
      url.pathname
        .replace(/^\/api\/trpc\//, "")
        .split(",")
        .includes("admin.nodes"),
    async (route) => {
      await stalled;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await expect(nodes).toContainText("Node status is unavailable.", {
      timeout: 15_000,
    });
    await expect(nodes).not.toContainText("vCPU");
    await expect(nodes).not.toContainText("Preflight passed");
    const health = page.getByRole("region", { name: "Operational health" });
    await expect(health).toContainText("Some checks are unavailable");
    await expect(health).not.toContainText("No current incidents");
  } finally {
    resume();
  }
  await expect(nodes).toContainText("6.4 vCPU");

  host.workload.evidence.kvm = false;
  await nodes.getByRole("button", { name: "Check again" }).click();
  await expect(nodes).toContainText("KVM unavailable");
  await page.reload();
  await expect(nodes).toContainText("KVM unavailable");
  await expect(nodes).not.toContainText("vCPU");
  host.workload.evidence.kvm = true;
  await nodes.getByRole("button", { name: "Check again" }).click();
  await expect(nodes).toContainText("6.4 vCPU");
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(nodes.getByRole("button", { name: "Revoke" })).toBeVisible();
  await nodes.getByRole("button", { name: "Revoke" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Revoke node" })
    .click();
  await expect(nodes).toContainText("Revoked");
  await page.reload();
  await expect(nodes).toContainText("Revoked");
  await expect(nodes).not.toContainText("vCPU");
  await expect(nodes.getByRole("button")).toHaveCount(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
});
