import { expect } from "@playwright/test";
import { openConsole, test, verifyAdmin } from "./fixture";

test.use({ integrations: "import" });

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
