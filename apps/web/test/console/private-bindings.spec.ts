import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { isolatedNetwork } from "./private-network-fixture";

test.setTimeout(120_000);
test.use({ integrations: "bindings" });

test("a production service grants and revokes a private connection across reloads", async ({
  page,
  consoleApp: { db, host, origin, databaseURL, activation },
}) => {
  host.identity.id = "user_shop";
  const environment = randomUUID();
  const source = randomUUID();
  const target = randomUUID();
  const foreign = randomUUID();
  const otherEnvironment = randomUUID();
  await db.exec(`
    INSERT INTO "Projects" (id,name,"userId","createdBy","productionEnvironmentId")
    VALUES (601,'Shop','user_shop','user_shop','${environment}'),
           (602,'Notes','user_shop','user_shop','${otherEnvironment}');
    INSERT INTO "ProjectServices" (id,"projectId",kind,name,"createdBy")
    VALUES ('${source}',601,'frontend','Store','user_shop'),
           ('${target}',601,'backend','Inventory','user_shop'),
           ('${foreign}',602,'backend','Other API','user_shop');
  `);
  await using network = await isolatedNetwork(
    databaseURL,
    activation,
    {
      ownerId: host.identity.id,
      projectId: 601,
      environmentId: environment,
      serviceId: source,
    },
    { id: target, name: "Inventory", port: 8080 },
    { projectId: 602, environmentId: otherEnvironment, serviceId: foreign },
  );
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const open = page.getByRole("button", { name: "Connections for Store" });
  const dialog = page.getByRole("dialog");
  const state = dialog.getByRole("status");
  const grant = dialog.getByRole("button", { name: "Allow Inventory" });
  const revoke = dialog.getByRole("button", { name: "Revoke Inventory" });
  await expect(open).toBeVisible({ timeout: 15000 });
  await open.click();
  await expect(dialog.getByText("Other API")).toHaveCount(0);
  await expect(dialog.getByText("Backend · Port 8080")).toBeVisible();
  await expect(state).toHaveText("Blocked");
  expect((await network.send("10.231.0.7")).result).toBe("denied");
  // Forge an otherwise valid selection from another project of the same owner.
  await page.route(
    "**/api/trpc/project.changeBinding**",
    async (route) => {
      const body = route.request().postDataJSON();
      body[0].json.targetId = foreign;
      await route.continue({ postData: JSON.stringify(body) });
    },
    { times: 1 },
  );
  await grant.click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "This connection is unavailable in this project.",
  );
  await expect(state).toHaveText("Blocked");
  expect((await network.send("fd4e:4d54:1::7")).result).toBe("denied");
  await grant.click();
  await expect(state).toHaveText("Saved · Not verified");
  await page.reload();
  await open.click();
  await expect(state).toHaveText("Saved · Not verified");
  await page.setViewportSize({ width: 375, height: 812 });
  const ipv4 = await network.send("10.231.0.7");
  const ipv6 = await network.send("fd4e:4d54:1::7");
  expect(ipv4.result).toBe("Inventory");
  expect(ipv6.result).toBe("Inventory");
  await network.checkForeignPeers();
  for (const [label, v4, v6, port] of [
    ["host", "127.0.0.1", "::1", 22],
    ["management", "10.231.0.1", "fd4e:4d54:1::1", 443],
    ["metadata", "169.254.169.254", "fd00:ec2::254", 80],
    ["internal PostgreSQL", "10.231.0.2", "fd4e:4d54:1::2", 5432],
    ["internal Redis", "10.231.0.3", "fd4e:4d54:1::3", 6379],
    ["MAAS", "10.231.0.4", "fd4e:4d54:1::4", 5240],
    ["BMC", "10.231.0.5", "fd4e:4d54:1::5", 443],
    ["other project", "10.231.0.8", "fd4e:4d54:1::8", 8080],
    ["undeclared port", "10.231.0.7", "fd4e:4d54:1::7", 5432],
  ] as const) {
    expect((await network.send(v4, port)).result, label).toBe("denied");
    expect((await network.send(v6, port)).result, label).toBe("denied");
  }
  expect((await network.send("::ffff:10.231.0.7")).result).toBe("denied");
  expect((await network.send("10.231.0.7", 8080, true)).result).toBe("denied");
  expect(network.foreignTraffic).toEqual(["ready", "ready"]);
  expect(network.accepted).toEqual(["stock", "stock"]);
  await expect(state).toHaveText("Connection verified", { timeout: 10000 });
  await page.reload();
  await open.click();
  await expect(state).toHaveText("Connection verified");
  const details = dialog.getByText("TCP · IPv4 and IPv6 verified");
  await expect(details).toBeHidden();
  await dialog.getByText("Last check").click();
  await expect(details).toBeInViewport();
  await expect(dialog.locator("time")).toHaveCount(1);
  await expect(revoke).toBeInViewport();
  expect(ipv4.client.destroyed || ipv6.client.destroyed).toBe(false);
  await revoke.click();
  await expect(state).toHaveText("Revoked");
  await expect
    .poll(() => ipv4.client.destroyed && ipv6.client.destroyed)
    .toBe(true);
  expect((await network.send("10.231.0.7")).result).toBe("denied");
  expect((await network.send("fd4e:4d54:1::7")).result).toBe("denied");
  expect(network.accepted).toEqual(["stock", "stock"]);
  await page.reload();
  await open.click();
  await expect(state).toHaveText("Revoked");
  await expect(grant).toBeInViewport();
});
